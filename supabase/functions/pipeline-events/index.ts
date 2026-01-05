/**
 * Pipeline Events Edge Function - Event-Driven Orchestration
 * 
 * Lightweight function triggered by database webhooks (pg_net) for immediate
 * pipeline stage transitions. Replaces frequent polling with instant reactions.
 * 
 * EVENTS HANDLED:
 * 1. clip_analyzed - Check if all clips analyzed → trigger Stage 2
 * 2. output_completed - Check if all outputs done → finalize job
 * 3. render_queued - NEW: Immediately dispatch render job to Cloud Tasks
 * 4. job_check - Manual check trigger (used by reaper optimization)
 * 
 * ARCHITECTURE:
 * - Triggered by DB triggers via pg_net HTTP calls (sub-second latency)
 * - Stateless, idempotent - safe to call multiple times
 * - Fast execution (<5s typical) - no long polling loops
 * - Queue-processor runs as fallback only (every 5 min)
 * - Reaper runs as safety net (every 30 min)
 * 
 * SECURITY:
 * - Uses INTERNAL_SERVICE_TOKEN for authentication
 * - Only accepts requests from database triggers or internal services
 */

import { createClient, SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2.39.3';
import { isKillSwitchActive } from "../_shared/killSwitch.ts";
import { buildGoldenBriefFromExpertMode } from "../_shared/goldenBrief.ts";
import { emitPipelineEvent, emitFailureEvent, emitTerminalEvent } from "../_shared/telemetry.ts";

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-internal-token, x-webhook-secret',
};

// Event types this function handles
type PipelineEvent = 
  | { type: 'clip_analyzed'; clip_id: string; project_id: string }
  | { type: 'output_completed'; output_id: string; status: 'ready' | 'failed' }
  | { type: 'render_queued'; queue_id: string; output_id: string; project_id: string }
  | { type: 'job_check'; job_id: string };

// Configuration
const TASKS_DISPATCHER_URL = Deno.env.get('TASKS_DISPATCHER_URL');
const DISPATCHER_SECRET = Deno.env.get('DISPATCHER_SECRET');
const DISPATCHER_TIMEOUT_MS = 10000; // 10 seconds

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  const startTime = Date.now();
  const INTERNAL_SERVICE_TOKEN = Deno.env.get('INTERNAL_SERVICE_TOKEN');
  const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
  const supabaseServiceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;

  // Authenticate - accept multiple methods:
  // 1. x-webhook-secret header (from database triggers via vault)
  // 2. x-internal-token header (from other services)
  // 3. Service role key in authorization header
  const authHeader = req.headers.get('authorization');
  const internalToken = req.headers.get('x-internal-token');
  const webhookSecret = req.headers.get('x-webhook-secret');
  
  // Get the pipeline webhook secret from environment (must match vault secret)
  const PIPELINE_WEBHOOK_SECRET = Deno.env.get('PIPELINE_WEBHOOK_SECRET');
  
  const isAuthorized = 
    // Webhook secret from database triggers (primary path for event-driven dispatch)
    (webhookSecret && PIPELINE_WEBHOOK_SECRET && webhookSecret === PIPELINE_WEBHOOK_SECRET) ||
    // Internal token from other services (reaper, etc.)
    (internalToken && INTERNAL_SERVICE_TOKEN && internalToken === INTERNAL_SERVICE_TOKEN) ||
    // Service role key for direct API calls
    (authHeader && authHeader.includes(supabaseServiceKey));
  
  if (!isAuthorized) {
    console.warn('[Pipeline Events] Unauthorized request - no valid auth method provided');
    return new Response(JSON.stringify({ error: 'Unauthorized' }), {
      status: 401,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });
  }

  // Use 'any' to avoid strict type issues
  const supabase: SupabaseClient<any> = createClient(supabaseUrl, supabaseServiceKey);

  try {
    const event: PipelineEvent = await req.json();
    console.log(`[Pipeline Events] Received event: ${event.type}`, JSON.stringify(event));

    let result: Record<string, unknown> = { event: event.type };

    switch (event.type) {
      case 'clip_analyzed':
        result = await handleClipAnalyzed(supabase, event.clip_id, event.project_id);
        break;
      
      case 'output_completed':
        result = await handleOutputCompleted(supabase, event.output_id, event.status);
        break;
      
      case 'render_queued':
        result = await handleRenderQueued(supabase, event.queue_id, event.output_id, event.project_id);
        break;
      
      case 'job_check':
        result = await handleJobCheck(supabase, event.job_id);
        break;
      
      default:
        console.warn(`[Pipeline Events] Unknown event type: ${(event as { type: string }).type}`);
        result = { error: 'Unknown event type' };
    }

    const duration = Date.now() - startTime;
    console.log(`[Pipeline Events] Completed in ${duration}ms:`, JSON.stringify(result));

    return new Response(JSON.stringify({ ...result, duration_ms: duration }), {
      status: 200,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });

  } catch (error) {
    console.error('[Pipeline Events] Error:', error);
    return new Response(JSON.stringify({ 
      error: error instanceof Error ? error.message : 'Unknown error' 
    }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });
  }
});

// ============================================================================
// RENDER_QUEUED HANDLER - Immediate dispatch to Cloud Tasks
// ============================================================================

interface ClipData {
  id: string;
  gcs_uri: string;
  gcs_uri_noaudio: string | null;
  noaudio_status: string | null;
  file_size_bytes: number | null;
}

/**
 * Handle render_queued event - Dispatch job to Cloud Tasks immediately
 * Called by DB trigger when render_queue record is inserted
 * 
 * This is the PRIMARY dispatch path - queue-processor is fallback only
 */
async function handleRenderQueued(
  supabase: SupabaseClient<any>,
  queueId: string,
  outputId: string,
  projectId: string
): Promise<Record<string, unknown>> {
  console.log(`[Pipeline Events] Dispatching render ${outputId} immediately`);
  
  // Check kill switch before dispatching
  const killSwitch = await isKillSwitchActive(supabase, 'kill_all_renders');
  if (killSwitch.isActive) {
    console.log(`[Pipeline Events] kill_all_renders is ON - skipping dispatch for ${outputId}`);
    return { action: 'blocked', reason: 'kill_switch_active' };
  }

  // Verify dispatcher is configured
  if (!TASKS_DISPATCHER_URL || !DISPATCHER_SECRET) {
    console.warn(`[Pipeline Events] Dispatcher not configured, falling back to queue-processor for ${outputId}`);
    return { action: 'fallback', reason: 'dispatcher_not_configured' };
  }

  // Get queue entry details
  const { data: queueEntry, error: queueError } = await supabase
    .from('render_queue')
    .select('id, output_id, edit_plan_id, project_id, user_id, status')
    .eq('id', queueId)
    .single();

  if (queueError || !queueEntry) {
    console.error(`[Pipeline Events] Queue entry ${queueId} not found:`, queueError);
    return { action: 'error', error: 'Queue entry not found' };
  }

  // Skip if already claimed/processing (idempotency)
  if (queueEntry.status !== 'pending') {
    console.log(`[Pipeline Events] Queue entry ${queueId} already ${queueEntry.status}, skipping`);
    return { action: 'skipped', reason: `already_${queueEntry.status}` };
  }

  // Check output status - skip if already rendering/ready/cancelled
  const { data: output } = await supabase
    .from('outputs')
    .select('status, rendered_url')
    .eq('id', outputId)
    .single();

  if (output?.status === 'ready' && output?.rendered_url) {
    console.log(`[Pipeline Events] Output ${outputId} already ready, marking queue complete`);
    await supabase
      .from('render_queue')
      .update({ status: 'complete', completed_at: new Date().toISOString() })
      .eq('id', queueId);
    return { action: 'skipped', reason: 'already_ready' };
  }

  if (output?.status === 'cancelled') {
    console.log(`[Pipeline Events] Output ${outputId} cancelled, marking queue failed`);
    await supabase
      .from('render_queue')
      .update({ status: 'failed', completed_at: new Date().toISOString(), last_error: 'Cancelled by user' })
      .eq('id', queueId);
    return { action: 'skipped', reason: 'cancelled' };
  }

  // Load job data in parallel
  const [clipsResult, editPlanResult, projectResult, userSettingsResult] = await Promise.all([
    supabase
      .from('clips')
      .select('id, gcs_uri, gcs_uri_noaudio, noaudio_status, file_size_bytes')
      .eq('project_id', projectId),
    supabase
      .from('edit_plans')
      .select('edit_plan_json')
      .eq('id', queueEntry.edit_plan_id)
      .single(),
    supabase
      .from('projects')
      .select('subtitle_settings')
      .eq('id', projectId)
      .single(),
    supabase
      .from('user_settings')
      .select('subtitle_settings, allow_project_subtitle_overrides')
      .eq('user_id', queueEntry.user_id)
      .maybeSingle(),
  ]);

  // Validate required data
  if (clipsResult.error || !clipsResult.data || clipsResult.data.length === 0) {
    const error = 'No clips found for project';
    console.error(`[Pipeline Events] ${error} for ${outputId}`);
    await markQueueFailed(supabase, queueId, outputId, error);
    return { action: 'error', error };
  }

  if (editPlanResult.error || !editPlanResult.data) {
    const error = 'Edit plan not found';
    console.error(`[Pipeline Events] ${error} for ${outputId}`);
    await markQueueFailed(supabase, queueId, outputId, error);
    return { action: 'error', error };
  }

  const clips = clipsResult.data as ClipData[];
  const editPlanJson = editPlanResult.data.edit_plan_json as Record<string, unknown>;
  const timelineSegments = (editPlanJson as { timeline_segments?: unknown[] })?.timeline_segments || [];

  if (!timelineSegments || timelineSegments.length === 0) {
    const error = 'No timeline segments in edit plan';
    console.error(`[Pipeline Events] ${error} for ${outputId}`);
    await markQueueFailed(supabase, queueId, outputId, error);
    return { action: 'error', error };
  }

  // Determine subtitle settings
  let subtitleSettings: Record<string, unknown> | null = null;
  if (userSettingsResult.data?.allow_project_subtitle_overrides && projectResult.data?.subtitle_settings) {
    subtitleSettings = projectResult.data.subtitle_settings as Record<string, unknown>;
  } else if (userSettingsResult.data?.subtitle_settings) {
    subtitleSettings = userSettingsResult.data.subtitle_settings as Record<string, unknown>;
  }

  // Mark as claimed BEFORE dispatching (atomic claim)
  const { error: claimError } = await supabase
    .from('render_queue')
    .update({ 
      status: 'claimed', 
      claimed_at: new Date().toISOString() 
    })
    .eq('id', queueId)
    .eq('status', 'pending'); // Only claim if still pending

  if (claimError) {
    console.log(`[Pipeline Events] Failed to claim ${queueId} - may have been claimed by another process`);
    return { action: 'skipped', reason: 'claim_failed' };
  }

  // Dispatch to Cloud Tasks
  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), DISPATCHER_TIMEOUT_MS);

    const response = await fetch(`${TASKS_DISPATCHER_URL}/dispatch`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-dispatcher-secret': DISPATCHER_SECRET,
      },
      body: JSON.stringify({
        outputId: outputId,
        userId: queueEntry.user_id,
        projectId: projectId,
        editPlanId: queueEntry.edit_plan_id,
        clips: clips.map(c => ({
          id: c.id,
          gcs_uri: c.gcs_uri,
          gcs_uri_noaudio: c.gcs_uri_noaudio,
          noaudio_status: c.noaudio_status,
          file_size_bytes: c.file_size_bytes,
        })),
        timelineSegments,
        subtitleSettings,
        targetWidth: 1080,
        targetHeight: 1920,
        targetFps: 30,
      }),
      signal: controller.signal,
    });

    clearTimeout(timeoutId);

    if (!response.ok) {
      const errorText = await response.text().catch(() => 'Unknown error');
      console.error(`[Pipeline Events] Dispatcher failed for ${outputId}: ${response.status} ${errorText}`);
      
      // Release claim back to pending for queue-processor fallback
      await supabase
        .from('render_queue')
        .update({ 
          status: 'pending', 
          claimed_at: null,
          last_error: `Event dispatch failed: ${response.status}`
        })
        .eq('id', queueId);

      return { action: 'fallback', reason: 'dispatcher_error', status: response.status };
    }

    // Success! Task is now in Cloud Tasks queue
    const dispatchResult = await response.json().catch(() => ({}));
    
    // Emit telemetry
    emitPipelineEvent(supabase, 'render.dispatched_by_event', {
      output_id: outputId,
      project_id: projectId,
      queue_id: queueId,
      already_exists: dispatchResult.alreadyExists || false,
    });

    console.log(`[Pipeline Events] ✓ Dispatched ${outputId} to Cloud Tasks in ${Date.now() - Date.now()}ms`);
    
    return { 
      action: 'dispatched', 
      output_id: outputId,
      task_created: !dispatchResult.alreadyExists,
      already_exists: dispatchResult.alreadyExists || false,
    };

  } catch (error) {
    const isTimeout = error instanceof Error && error.name === 'AbortError';
    const errorMsg = isTimeout ? 'Dispatcher timeout' : (error instanceof Error ? error.message : 'Unknown error');
    
    console.error(`[Pipeline Events] Dispatch error for ${outputId}: ${errorMsg}`);
    
    // Release claim back to pending for queue-processor fallback
    await supabase
      .from('render_queue')
      .update({ 
        status: 'pending', 
        claimed_at: null,
        last_error: `Event dispatch failed: ${errorMsg}`
      })
      .eq('id', queueId);

    return { action: 'fallback', reason: 'dispatcher_exception', error: errorMsg };
  }
}

/**
 * Helper to mark queue entry and output as failed
 */
async function markQueueFailed(
  supabase: SupabaseClient<any>,
  queueId: string,
  outputId: string,
  error: string
): Promise<void> {
  await Promise.all([
    supabase
      .from('render_queue')
      .update({ status: 'failed', completed_at: new Date().toISOString(), last_error: error })
      .eq('id', queueId),
    supabase
      .from('outputs')
      .update({ status: 'failed', error_message: error })
      .eq('id', outputId),
  ]);
}

// ============================================================================
// CLIP_ANALYZED HANDLER - Check Stage 2 eligibility
// ============================================================================

/**
 * Handle clip_analyzed event - Check if all clips are analyzed → trigger Stage 2
 * Called by DB trigger when clip_analysis record is inserted
 */
async function handleClipAnalyzed(
  supabase: SupabaseClient<any>,
  clipId: string,
  projectId: string
): Promise<Record<string, unknown>> {
  console.log(`[Pipeline Events] Checking Stage 2 eligibility for project ${projectId} after clip ${clipId} analyzed`);

  // Get all clips for this project
  const { data: clips, error: clipsError } = await supabase
    .from('clips')
    .select('id, status')
    .eq('project_id', projectId)
    .is('cancelled_at', null);

  if (clipsError || !clips) {
    console.error('[Pipeline Events] Failed to fetch clips:', clipsError);
    return { action: 'error', error: 'Failed to fetch clips' };
  }

  const totalClips = clips.length;
  const analyzedClips = clips.filter((c: { status: string }) => c.status === 'analyzed');
  const inProgressClips = clips.filter((c: { status: string }) => 
    c.status === 'queued' || c.status === 'analyzing' || c.status === 'uploaded'
  );

  console.log(`[Pipeline Events] Project ${projectId}: ${analyzedClips.length}/${totalClips} analyzed, ${inProgressClips.length} in-progress`);

  // Not all clips analyzed yet
  if (inProgressClips.length > 0 || analyzedClips.length < totalClips) {
    return { 
      action: 'waiting', 
      analyzed: analyzedClips.length, 
      total: totalClips, 
      in_progress: inProgressClips.length 
    };
  }

  // All clips analyzed! Check if Stage 2 should be triggered
  
  // Find the auto_process job for this project
  const { data: apJobs } = await supabase
    .from('jobs')
    .select('id, status, error, created_at')
    .eq('project_id', projectId)
    .eq('type', 'auto_process')
    .order('created_at', { ascending: false })
    .limit(1);

  const apJob = apJobs?.[0];
  
  if (!apJob) {
    // No auto_process job - clips were analyzed manually
    return { action: 'no_job', message: 'No auto_process job found - manual analysis' };
  }

  // Skip if user cancelled
  if (apJob.error?.toLowerCase().includes('cancelled')) {
    return { action: 'skipped', reason: 'job_cancelled' };
  }

  // Check if edit_plans already exist from this job run
  const { data: existingPlans } = await supabase
    .from('edit_plans')
    .select('id')
    .eq('project_id', projectId)
    .gte('created_at', apJob.created_at);

  if (existingPlans && existingPlans.length > 0) {
    return { action: 'skipped', reason: 'plans_exist', plan_count: existingPlans.length };
  }

  // Check if Stage 2 already running
  const { data: runningStage2 } = await supabase
    .from('jobs')
    .select('id')
    .eq('project_id', projectId)
    .eq('type', 'stage2')
    .in('status', ['pending', 'running']);

  if (runningStage2 && runningStage2.length > 0) {
    return { action: 'skipped', reason: 'stage2_already_running' };
  }

  // KILL SWITCH CHECK
  const killSwitch = await isKillSwitchActive(supabase, 'kill_new_analysis');
  if (killSwitch.isActive) {
    return { action: 'blocked', reason: 'kill_switch_active' };
  }

  // All checks passed - trigger Stage 2!
  console.log(`[Pipeline Events] Triggering Stage 2 for project ${projectId}`);

  // Get project data for brief
  const { data: project } = await supabase
    .from('projects')
    .select('*')
    .eq('id', projectId)
    .single();

  if (!project) {
    return { action: 'error', error: 'Project not found' };
  }

  // Build brief using shared builder (same as reaper)
  const goldenBrief = buildGoldenBriefFromExpertMode({
    call_to_action: project.call_to_action,
    video_type: project.video_type,
    target_platform: project.target_platform,
    target_duration_seconds: project.target_duration_seconds,
    tone: project.tone
  });

  const brief = {
    video_type: goldenBrief.video_type,
    platform: goldenBrief.platform,
    target_duration: goldenBrief.target_duration_seconds,
    tone: goldenBrief.tone,
    call_to_action: goldenBrief.cta_text,
    num_variants: project.num_variants || 1
  };

  // Call generate-plans
  const INTERNAL_TOKEN = Deno.env.get('INTERNAL_SERVICE_TOKEN')!;
  const response = await fetch(`${supabaseUrl}/functions/v1/generate-plans`, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${INTERNAL_TOKEN}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ projectId, brief }),
  });

  if (response.ok) {
    // Update auto_process job to show continuation
    await supabase
      .from('jobs')
      .update({ 
        status: 'running',
        error: null,
        updated_at: new Date().toISOString()
      })
      .eq('id', apJob.id);

    // Emit telemetry
    emitPipelineEvent(supabase, 'stage2.triggered_by_event', {
      project_id: projectId,
      job_id: apJob.id,
      clip_count: totalClips,
    });

    return { action: 'stage2_triggered', job_id: apJob.id };
  } else {
    const errorText = await response.text();
    console.error(`[Pipeline Events] Failed to trigger Stage 2: ${response.status} ${errorText}`);
    return { action: 'error', error: `Stage 2 trigger failed: ${response.status}` };
  }
}

// ============================================================================
// OUTPUT_COMPLETED HANDLER - Check job finalization
// ============================================================================

/**
 * Handle output_completed event - Check if all outputs done → finalize job
 * Called by DB trigger when output status changes to 'ready' or 'failed'
 */
async function handleOutputCompleted(
  supabase: SupabaseClient<any>,
  outputId: string,
  status: 'ready' | 'failed'
): Promise<Record<string, unknown>> {
  console.log(`[Pipeline Events] Output ${outputId} completed with status: ${status}`);

  // Get the output and its associated project
  const { data: output } = await supabase
    .from('outputs')
    .select(`
      id,
      edit_plan_id,
      edit_plans!inner(project_id)
    `)
    .eq('id', outputId)
    .single();

  if (!output) {
    return { action: 'error', error: 'Output not found' };
  }

  const projectId = (output.edit_plans as any).project_id;

  // Find the auto_process job
  const { data: apJobs } = await supabase
    .from('jobs')
    .select('id, status, created_at')
    .eq('project_id', projectId)
    .eq('type', 'auto_process')
    .in('status', ['running', 'pending'])
    .order('created_at', { ascending: false })
    .limit(1);

  const apJob = apJobs?.[0];
  
  if (!apJob) {
    // No running job - output was rendered manually or job already complete
    return { action: 'no_job', message: 'No running auto_process job' };
  }

  // Get all outputs for edit plans created after this job started
  const { data: editPlans } = await supabase
    .from('edit_plans')
    .select('id')
    .eq('project_id', projectId)
    .gte('created_at', apJob.created_at);

  if (!editPlans || editPlans.length === 0) {
    return { action: 'skipped', reason: 'no_edit_plans' };
  }

  const planIds = editPlans.map((p: { id: string }) => p.id);

  const { data: allOutputs } = await supabase
    .from('outputs')
    .select('id, status')
    .in('edit_plan_id', planIds);

  if (!allOutputs) {
    return { action: 'error', error: 'Failed to fetch outputs' };
  }

  const totalOutputs = allOutputs.length;
  const readyOutputs = allOutputs.filter((o: { status: string }) => o.status === 'ready');
  const failedOutputs = allOutputs.filter((o: { status: string }) => o.status === 'failed');
  const pendingOutputs = allOutputs.filter((o: { status: string }) => 
    o.status === 'pending' || o.status === 'rendering' || o.status === 'queued'
  );

  console.log(`[Pipeline Events] Job ${apJob.id}: ${readyOutputs.length} ready, ${failedOutputs.length} failed, ${pendingOutputs.length} pending of ${totalOutputs} total`);

  // Still have pending outputs
  if (pendingOutputs.length > 0) {
    return { 
      action: 'waiting', 
      ready: readyOutputs.length, 
      failed: failedOutputs.length, 
      pending: pendingOutputs.length 
    };
  }

  // All outputs in terminal state - finalize job
  const allSucceeded = failedOutputs.length === 0;
  const finalStatus = allSucceeded ? 'complete' : 'failed';
  const finalError = allSucceeded ? null : `${failedOutputs.length}/${totalOutputs} renders failed`;

  console.log(`[Pipeline Events] Finalizing job ${apJob.id} as ${finalStatus}`);

  await supabase
    .from('jobs')
    .update({ 
      status: finalStatus,
      error: finalError,
      updated_at: new Date().toISOString()
    })
    .eq('id', apJob.id);

  // Emit telemetry
  emitPipelineEvent(supabase, 'job.finalized_by_event', {
    project_id: projectId,
    job_id: apJob.id,
    success: allSucceeded,
    ready_count: readyOutputs.length,
    failed_count: failedOutputs.length,
  });

  // Emit terminal job.complete event for end-to-end timing
  emitTerminalEvent(supabase, 'job.complete', {
    correlation_id: apJob.id,
    correlation_type: 'job',
    project_id: projectId,
    job_id: apJob.id,
    terminal_reason: allSucceeded ? 'complete' : 'failed',
    success: allSucceeded,
    ready_count: readyOutputs.length,
    failed_count: failedOutputs.length,
    total_outputs: totalOutputs,
  });

  return { 
    action: 'job_finalized', 
    job_id: apJob.id, 
    status: finalStatus,
    ready: readyOutputs.length,
    failed: failedOutputs.length
  };
}

// ============================================================================
// JOB_CHECK HANDLER - Manual check trigger
// ============================================================================

/**
 * Handle job_check event - Manual check trigger (used by reaper optimization)
 */
async function handleJobCheck(
  supabase: SupabaseClient<any>,
  jobId: string
): Promise<Record<string, unknown>> {
  console.log(`[Pipeline Events] Manual job check for ${jobId}`);

  const { data: job } = await supabase
    .from('jobs')
    .select('id, project_id, type, status, created_at')
    .eq('id', jobId)
    .single();

  if (!job) {
    return { action: 'error', error: 'Job not found' };
  }

  if (job.type !== 'auto_process') {
    return { action: 'skipped', reason: 'not_auto_process' };
  }

  // Get clips to check Stage 2 eligibility
  const { data: clips } = await supabase
    .from('clips')
    .select('id, status')
    .eq('project_id', job.project_id)
    .is('cancelled_at', null);

  if (!clips || clips.length === 0) {
    return { action: 'error', error: 'No clips found' };
  }

  const analyzedClips = clips.filter((c: { status: string }) => c.status === 'analyzed');
  const inProgressClips = clips.filter((c: { status: string }) => 
    c.status === 'queued' || c.status === 'analyzing' || c.status === 'uploaded'
  );

  // Delegate to clip_analyzed handler if all clips done
  if (inProgressClips.length === 0 && analyzedClips.length === clips.length) {
    return handleClipAnalyzed(supabase, analyzedClips[0].id, job.project_id);
  }

  return { 
    action: 'waiting',
    analyzed: analyzedClips.length,
    total: clips.length,
    in_progress: inProgressClips.length
  };
}
