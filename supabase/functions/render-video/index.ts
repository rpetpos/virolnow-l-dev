/// <reference types="https://esm.sh/@supabase/functions-js/src/edge-runtime.d.ts" />
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.3";
import { submitEdit, buildShotstackEditFromPlan } from "../_shared/shotstackClient.ts";
import { validateEditPlanId, validateProjectId, validateJobId, validatePriority, validationErrorResponse } from "../_shared/validation.ts";
import { isKillSwitchActive, checkRequireCredits, createKillSwitchResponse } from "../_shared/killSwitch.ts";
import { emitPipelineEvent, emitTerminalEvent } from "../_shared/telemetry.ts";

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

// Maximum render attempts for queue-based rendering (increased for better 503 recovery during Cloud Run scaling)
const MAX_RENDER_ATTEMPTS = 12;

// Event-driven dispatch: DB trigger notify_render_queued → pipeline-events → tasks-dispatcher
// No immediate trigger needed - the event-driven path handles real-time dispatch

// Type definitions
type ClipAnalysis = { 
  segments?: Array<{ 
    segment_id: number | string; 
    visual_quality?: { 
      average_brightness?: number; 
      contrast_level?: number 
    } 
  }>;
  corrected_gcs_uri?: string;
};

// deno-lint-ignore no-explicit-any
type SupabaseClient = any;

interface RenderContext {
  supabaseAdmin: SupabaseClient;
  userId: string;
  projectId: string;
  editPlanId: string;
  jobId?: string; // Optional: links to auto_process job
  priority?: number; // Optional: higher = process first
  project: {
    id: string;
    user_id: string;
    target_duration_seconds: number | null;
    auto_balance_brightness: boolean;
    subtitle_settings: unknown;
  };
  editPlan: {
    id: string;
    project_id: string;
    // deno-lint-ignore no-explicit-any
    edit_plan_json: any;
  };
  clips: Array<{ id: string; gcs_uri: string; gcs_uri_noaudio?: string | null; noaudio_status?: string | null; file_size_bytes?: number | null }>;
  subtitleSettings: unknown;
  clipAnalyses?: Map<string, ClipAnalysis>;
}

/**
 * Determine which render engine to use based on environment variable.
 * Defaults to 'shotstack' for backward compatibility.
 */
function getRenderEngine(): 'shotstack' | 'custom' {
  const engine = Deno.env.get('RENDER_ENGINE')?.toLowerCase();
  if (engine === 'custom') {
    return 'custom';
  }
  return 'shotstack';
}

/**
 * Execute render using the configured render engine.
 * Returns outputId and initial status.
 */
async function executeRender(context: RenderContext): Promise<{ outputId: string; renderId: string | null; status: string; renderEngine: string }> {
  const renderEngine = getRenderEngine();
  console.log(`[render-video] Using render engine: ${renderEngine}`);

  if (renderEngine === 'custom') {
    return await executeCustomRender(context);
  } else {
    return await executeShotstackRender(context);
  }
}

/**
 * Execute render using QUEUE-BASED custom video-compositor.
 * 
 * CRITICAL CHANGE: Instead of calling compositor directly, we:
 * 1. Create output record with 'queued' status
 * 2. Insert into render_queue table
 * 3. Return immediately with 202 Accepted
 * 
 * The queue-processor edge function handles actual submission to compositor.
 */
async function executeCustomRender(context: RenderContext): Promise<{ outputId: string; renderId: string | null; status: string; renderEngine: string }> {
  const { supabaseAdmin, userId, projectId, editPlanId, jobId, priority } = context;

  // IDEMPOTENCY CHECK: Don't create duplicate outputs
  const { data: existingOutput } = await supabaseAdmin
    .from('outputs')
    .select('id, status')
    .eq('edit_plan_id', editPlanId)
    .in('status', ['queued', 'rendering', 'pending'])
    .maybeSingle();

  if (existingOutput) {
    console.log(`[render-video] Output already exists for edit_plan ${editPlanId}: ${existingOutput.id} (${existingOutput.status})`);
    return {
      outputId: existingOutput.id,
      renderId: null,
      status: existingOutput.status,
      renderEngine: 'custom',
    };
  }

  // Create output record with 'queued' status
  const { data: newOutput, error: outputError } = await supabaseAdmin
    .from('outputs')
    .insert({
      edit_plan_id: editPlanId,
      status: 'queued',
      render_engine: 'custom',
    })
    .select()
    .single();

  if (outputError || !newOutput) {
    console.error('[render-video] Failed to create output record:', outputError);
    throw new Error('Failed to create output record');
  }

  console.log(`[render-video] Created output ${newOutput.id} for queue-based render`);

  // Insert into render_queue (idempotent via UNIQUE constraint on output_id)
  const { error: queueError } = await supabaseAdmin
    .from('render_queue')
    .upsert({
      output_id: newOutput.id,
      edit_plan_id: editPlanId,
      project_id: projectId,
      user_id: userId,
      job_id: jobId || null,
      status: 'pending',
      priority: priority || 0,
      attempts: 0,
      max_attempts: MAX_RENDER_ATTEMPTS,
    }, {
      onConflict: 'output_id',
      ignoreDuplicates: true 
    });

  if (queueError) {
    console.error('[render-video] Failed to insert into queue:', queueError);
    // Don't fail - output is created, queue-processor will handle
  } else {
    console.log(`[render-video] Queued render for output ${newOutput.id} (job_id: ${jobId || 'none'}, priority: ${priority || 0})`);
    // Event-driven dispatch: notify_render_queued trigger → pipeline-events handles immediate pickup
  }

  // Emit telemetry event (fire-and-forget)
  emitPipelineEvent(supabaseAdmin, 'render.queued', {
    output_id: newOutput.id,
    project_id: projectId,
    edit_plan_id: editPlanId,
    user_id: userId,
    render_engine: 'custom',
  });

  // Return immediately - queue-processor handles actual submission
  return {
    outputId: newOutput.id,
    renderId: null,
    status: 'queued',
    renderEngine: 'custom',
  };
}

/**
 * Execute render using Shotstack API (unchanged - direct submission).
 */
async function executeShotstackRender(context: RenderContext): Promise<{ outputId: string; renderId: string | null; status: string; renderEngine: string }> {
  const { supabaseAdmin, editPlanId, editPlan, clips, subtitleSettings, project, clipAnalyses } = context;

  // Build Shotstack edit JSON
  let shotstackEdit;
  try {
    shotstackEdit = await buildShotstackEditFromPlan(
      editPlan.edit_plan_json, 
      clips, 
      editPlanId, 
      // deno-lint-ignore no-explicit-any
      subtitleSettings as any,
      project.target_duration_seconds || undefined,
      project.auto_balance_brightness ?? true,
      clipAnalyses
    );
  } catch (buildError) {
    const errorMessage = buildError instanceof Error ? buildError.message : 'Unknown error';
    console.error('[render-video] Failed to build Shotstack edit:', buildError);
    
    // Create a failed output record
    await supabaseAdmin
      .from('outputs')
      .insert({
        edit_plan_id: editPlanId,
        status: 'failed',
        render_engine: 'shotstack',
        error_message: `Failed to build render: ${errorMessage}`,
      });
    
    throw new Error(`Failed to build render: ${errorMessage}`);
  }

  console.log('[render-video] Built Shotstack edit JSON');

  // Submit to Shotstack
  let renderId: string;
  try {
    const result = await submitEdit(shotstackEdit);
    renderId = result.renderId;
  } catch (submitError) {
    const errorMessage = submitError instanceof Error ? submitError.message : 'Unknown error';
    console.error('[render-video] Shotstack submission failed:', submitError);
    
    await supabaseAdmin
      .from('outputs')
      .insert({
        edit_plan_id: editPlanId,
        status: 'failed',
        render_engine: 'shotstack',
        error_message: `Shotstack error: ${errorMessage}`,
      });
    
    throw new Error(`Shotstack error: ${errorMessage}`);
  }

  console.log(`[render-video] Shotstack render submitted, ID: ${renderId}`);

  // Create output record
  const { data: output, error: outputError } = await supabaseAdmin
    .from('outputs')
    .insert({
      edit_plan_id: editPlanId,
      status: 'rendering',
      render_id: renderId,
      render_engine: 'shotstack',
    })
    .select('id, status')
    .single();

  if (outputError || !output) {
    console.error('[render-video] Failed to create output record:', outputError);
    throw new Error('Failed to create output record');
  }

  return {
    outputId: output.id,
    renderId,
    status: 'rendering',
    renderEngine: 'shotstack',
  };
}

/**
 * Load clip analyses for brightness balancing if enabled.
 */
async function loadClipAnalyses(
  supabaseAdmin: SupabaseClient,
  projectId: string,
  autoBrightness: boolean
): Promise<Map<string, ClipAnalysis> | undefined> {
  if (!autoBrightness) return undefined;

  const { data: clips } = await supabaseAdmin
    .from('clips')
    .select('id')
    .eq('project_id', projectId);

  if (!clips || clips.length === 0) return undefined;

  const { data: analyses } = await supabaseAdmin
    .from('clip_analysis')
    .select('clip_id, analysis_json, corrected_gcs_uri')
    .in('clip_id', clips.map((c: { id: string }) => c.id));
  
  if (!analyses || analyses.length === 0) return undefined;

  const clipAnalyses = new Map<string, ClipAnalysis>(
    // deno-lint-ignore no-explicit-any
    analyses.map((a: any) => {
      const analysis = a.analysis_json as ClipAnalysis;
      return [a.clip_id, { ...analysis, corrected_gcs_uri: a.corrected_gcs_uri }];
    })
  );
  
  // deno-lint-ignore no-explicit-any
  const withCorrected = analyses.filter((a: any) => a.corrected_gcs_uri).length;
  console.log(`[render-video] Loaded ${clipAnalyses.size} clip analyses (${withCorrected} with corrected videos)`);
  
  return clipAnalyses;
}

/**
 * Resolve subtitle settings with project-level override support.
 */
async function resolveSubtitleSettings(
  supabaseAdmin: SupabaseClient,
  userId: string,
  projectSubtitleSettings: unknown
): Promise<unknown> {
  const { data: userSettings } = await supabaseAdmin
    .from('user_settings')
    .select('subtitle_settings, allow_project_subtitle_overrides')
    .eq('user_id', userId)
    .maybeSingle();

  console.log('[render-video] Raw userSettings from DB:', JSON.stringify(userSettings, null, 2));
  console.log('[render-video] Raw project.subtitle_settings from DB:', JSON.stringify(projectSubtitleSettings, null, 2));

  let subtitleSettings = null;
  
  if (userSettings?.allow_project_subtitle_overrides && projectSubtitleSettings) {
    subtitleSettings = projectSubtitleSettings;
    console.log('[render-video] Using project-level subtitle settings');
  } else if (userSettings?.subtitle_settings) {
    subtitleSettings = userSettings.subtitle_settings;
    console.log('[render-video] Using global user subtitle settings');
  } else {
    console.log('[render-video] No subtitle settings found, will use defaults');
  }

  console.log('[render-video] RESOLVED SUBTITLE SETTINGS:', JSON.stringify(subtitleSettings, null, 2));
  return subtitleSettings;
}

// Track instance boot time for cold-start detection
const INSTANCE_BOOT_TIME = Date.now();
let requestCounter = 0;

serve(async (req) => {
  // Handle CORS preflight
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  // COLD-START DETECTION: Log instance age and request count
  requestCounter++;
  const instanceAgeMs = Date.now() - INSTANCE_BOOT_TIME;
  const instanceAgeSeconds = Math.round(instanceAgeMs / 1000);
  console.log(`[render-video] Instance age: ${instanceAgeSeconds}s, request #${requestCounter}, boot: ${new Date(INSTANCE_BOOT_TIME).toISOString()}`);

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
    const supabaseServiceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
    const internalServiceToken = Deno.env.get('INTERNAL_SERVICE_TOKEN');
    
    const supabaseAdmin = createClient(supabaseUrl, supabaseServiceKey);
    
    // Get authorization header
    const authHeader = req.headers.get('authorization');
    if (!authHeader) {
      console.error('[render-video] Missing authorization header');
      return new Response(
        JSON.stringify({ error: 'Missing authorization header' }),
        { status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const token = authHeader.replace('Bearer ', '');
    
    // Parse request body FIRST so we have editPlanId for telemetry
    const body = await req.json();
    const { projectId: requestProjectId, editPlanId, userId: requestUserId, jobId: requestJobId, priority: requestPriority } = body;

    // =============================================
    // KILL SWITCH ENFORCEMENT (after parsing for telemetry)
    // =============================================
    const killSwitch = await isKillSwitchActive(supabaseAdmin, 'kill_all_renders');
    if (killSwitch.isActive) {
      console.log('[render-video] kill_all_renders is ON - blocking request');
      
      // Emit terminal 'killed' event if we have an editPlanId
      if (editPlanId) {
        emitTerminalEvent(supabaseAdmin, 'render.killed', {
          correlation_id: editPlanId,
          correlation_type: 'render',
          edit_plan_id: editPlanId,
          project_id: requestProjectId,
          user_id: requestUserId,
          terminal_reason: 'killed',
          kill_switch_key: 'kill_all_renders',
        });
      }
      
      return createKillSwitchResponse('Rendering temporarily disabled by administrator', corsHeaders);
    }
    
    // require_credits check (no-op until credits system exists)
    await checkRequireCredits(supabaseAdmin);
    
    // Check call type
    const isServiceRoleCall = token === supabaseServiceKey;
    const isInternalTokenCall = internalServiceToken && token === internalServiceToken;

    // Validate editPlanId with proper UUID format
    const editPlanIdValidation = validateEditPlanId(editPlanId);
    if (!editPlanIdValidation.valid) {
      return validationErrorResponse(editPlanIdValidation.error!, corsHeaders);
    }
    
    // Validate optional jobId if provided
    const jobIdValidation = validateJobId(requestJobId);
    if (!jobIdValidation.valid) {
      return validationErrorResponse(jobIdValidation.error!, corsHeaders);
    }
    
    // Validate optional priority if provided
    const priorityValidation = validatePriority(requestPriority);
    if (!priorityValidation.valid) {
      return validationErrorResponse(priorityValidation.error!, corsHeaders);
    }

    let userId: string;
    let projectId: string;
    let jobId: string | undefined = requestJobId;
    let priority: number | undefined = requestPriority;

    // ============================================
    // SERVICE ROLE CALL (Reaper pipeline)
    // ============================================
    if (isServiceRoleCall) {
      console.log('[render-video] Service role call detected (Reaper pipeline)');
      
      // Get edit plan and its project
      const { data: editPlan, error: editPlanError } = await supabaseAdmin
        .from('edit_plans')
        .select('id, project_id, edit_plan_json')
        .eq('id', editPlanId)
        .maybeSingle();

      if (editPlanError || !editPlan) {
        console.error('[render-video] Edit plan not found:', editPlanError);
        return new Response(
          JSON.stringify({ error: 'Edit plan not found' }),
          { status: 404, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
        );
      }

      projectId = requestProjectId || editPlan.project_id;

      // Get project to find user_id
      const { data: project, error: projectError } = await supabaseAdmin
        .from('projects')
        .select('id, user_id, target_duration_seconds, auto_balance_brightness, subtitle_settings')
        .eq('id', projectId)
        .maybeSingle();

      if (projectError || !project) {
        return new Response(
          JSON.stringify({ error: 'Project not found' }),
          { status: 404, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
        );
      }

      userId = project.user_id;

      // Check for cancellation
      const { data: cancelledOutput } = await supabaseAdmin
        .from('outputs')
        .select('id, status')
        .eq('edit_plan_id', editPlanId)
        .eq('status', 'cancelled')
        .maybeSingle();

      if (cancelledOutput) {
        console.log('[render-video] Output already cancelled:', cancelledOutput.id);
        return new Response(
          JSON.stringify({ message: 'Render cancelled', outputId: cancelledOutput.id, status: 'cancelled' }),
          { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
        );
      }

      // Check for existing render (IDEMPOTENCY)
      const { data: existingOutput } = await supabaseAdmin
        .from('outputs')
        .select('id, status')
        .eq('edit_plan_id', editPlanId)
        .in('status', ['queued', 'rendering', 'pending'])
        .maybeSingle();

      if (existingOutput) {
        console.log('[render-video] Render already in progress:', existingOutput.id);
        return new Response(
          JSON.stringify({ message: 'Render already in progress', outputId: existingOutput.id, status: existingOutput.status }),
          { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
        );
      }

      // Load clips
      const { data: clips, error: clipsError } = await supabaseAdmin
        .from('clips')
        .select('id, gcs_uri, gcs_uri_noaudio, noaudio_status, file_size_bytes')
        .eq('project_id', projectId);

      if (clipsError || !clips || clips.length === 0) {
        return new Response(
          JSON.stringify({ error: 'No clips found' }),
          { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
        );
      }

      // Load clip analyses and subtitle settings
      const clipAnalyses = await loadClipAnalyses(supabaseAdmin, projectId, project.auto_balance_brightness);
      const subtitleSettings = await resolveSubtitleSettings(supabaseAdmin, userId, project.subtitle_settings);

      // Execute render (now queues instead of direct call)
      const result = await executeRender({
        supabaseAdmin,
        userId,
        projectId,
        editPlanId,
        jobId,
        priority,
        project,
        editPlan,
        clips,
        subtitleSettings,
        clipAnalyses,
      });

      return new Response(
        JSON.stringify({ 
          message: 'Render queued',
          outputId: result.outputId,
          status: result.status,
          renderId: result.renderId,
          renderEngine: result.renderEngine,
        }),
        { status: 202, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    // ============================================
    // INTERNAL SERVICE TOKEN CALL (auto-process)
    // ============================================
    if (isInternalTokenCall) {
      console.log('[render-video] Internal service call detected');
      
      if (!requestUserId || !requestProjectId) {
        return new Response(
          JSON.stringify({ error: 'Internal call missing userId or projectId' }),
          { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
        );
      }

      userId = requestUserId;
      projectId = requestProjectId;
    } else {
      // ============================================
      // STANDARD USER JWT AUTHENTICATION
      // ============================================
      const { data: { user }, error: userError } = await supabaseAdmin.auth.getUser(token);
      
      if (userError || !user) {
        console.error('[render-video] Auth failed:', userError?.message || 'No user');
        return new Response(
          JSON.stringify({ error: 'Unauthorized' }),
          { status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
        );
      }

      userId = user.id;
      projectId = requestProjectId;

      if (!projectId) {
        return new Response(
          JSON.stringify({ error: 'Missing projectId' }),
          { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
        );
      }
    }

    console.log(`[render-video] User ${userId} requesting render for edit plan ${editPlanId}`);

    // Verify user owns the project
    const { data: project, error: projectError } = await supabaseAdmin
      .from('projects')
      .select('id, user_id, target_duration_seconds, auto_balance_brightness, subtitle_settings')
      .eq('id', projectId)
      .eq('user_id', userId)
      .maybeSingle();

    if (projectError || !project) {
      console.error('[render-video] Project not found or access denied');
      return new Response(
        JSON.stringify({ error: 'Project not found or access denied' }),
        { status: 404, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    // Load the edit plan
    const { data: editPlan, error: editPlanError } = await supabaseAdmin
      .from('edit_plans')
      .select('id, project_id, edit_plan_json')
      .eq('id', editPlanId)
      .eq('project_id', projectId)
      .maybeSingle();

    if (editPlanError || !editPlan) {
      console.error('[render-video] Edit plan not found:', editPlanError);
      return new Response(
        JSON.stringify({ error: 'Edit plan not found' }),
        { status: 404, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    // Check for cancellation
    const { data: cancelledOutput } = await supabaseAdmin
      .from('outputs')
      .select('id, status')
      .eq('edit_plan_id', editPlanId)
      .eq('status', 'cancelled')
      .maybeSingle();

    if (cancelledOutput) {
      console.log('[render-video] Output already cancelled:', cancelledOutput.id);
      return new Response(
        JSON.stringify({ message: 'Render cancelled', outputId: cancelledOutput.id, status: 'cancelled' }),
        { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    // Check for existing render (IDEMPOTENCY)
    const { data: existingOutput } = await supabaseAdmin
      .from('outputs')
      .select('id, status')
      .eq('edit_plan_id', editPlanId)
      .in('status', ['pending', 'queued', 'rendering'])
      .maybeSingle();

    if (existingOutput) {
      console.log('[render-video] Render already in progress:', existingOutput.id);
      return new Response(
        JSON.stringify({ message: 'Render already in progress', outputId: existingOutput.id, status: existingOutput.status }),
        { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    // Load clips
    const { data: clips, error: clipsError } = await supabaseAdmin
      .from('clips')
      .select('id, gcs_uri, gcs_uri_noaudio, noaudio_status, file_size_bytes')
      .eq('project_id', projectId);

    if (clipsError || !clips || clips.length === 0) {
      console.error('[render-video] No clips found:', clipsError);
      return new Response(
        JSON.stringify({ error: 'No clips found for this project' }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    console.log(`[render-video] Found ${clips.length} clips for project`);

    // Load clip analyses and subtitle settings
    const clipAnalyses = await loadClipAnalyses(supabaseAdmin, projectId, project.auto_balance_brightness);
    const subtitleSettings = await resolveSubtitleSettings(supabaseAdmin, userId, project.subtitle_settings);

    // Execute render (now queues instead of direct call)
    const result = await executeRender({
      supabaseAdmin,
      userId,
      projectId,
      editPlanId,
      jobId,
      priority,
      project,
      editPlan,
      clips,
      subtitleSettings,
      clipAnalyses,
    });

    console.log(`[render-video] Render queued: ${result.outputId} (engine: ${result.renderEngine})`);

    return new Response(
      JSON.stringify({ 
        message: 'Render queued',
        outputId: result.outputId,
        status: result.status,
        renderId: result.renderId,
        renderEngine: result.renderEngine,
      }),
      { status: 202, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );

  } catch (error) {
    console.error('[render-video] Error:', error);
    return new Response(
      JSON.stringify({ error: error instanceof Error ? error.message : 'Internal server error' }),
      { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }
});
