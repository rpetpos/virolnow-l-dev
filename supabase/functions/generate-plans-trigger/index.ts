/// <reference types="https://esm.sh/@supabase/functions-js/src/edge-runtime.d.ts" />
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient, SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2.39.3";
import { buildGoldenBriefFromExpertMode } from "../_shared/goldenBrief.ts";

/**
 * GENERATE-PLANS-TRIGGER - Event-Driven Stage 2 Trigger
 * 
 * Lightweight function called by video-analyzer when all clips complete analysis.
 * Provides idempotency guard and project readiness checks before triggering Stage 2.
 * 
 * Key guarantees:
 * - IDEMPOTENT: Will NOT trigger Stage 2 if one already exists or recently completed
 * - READINESS CHECK: Verifies all clips analyzed, stage1 complete, smart_mode requirements
 * - MINIMAL: Does not generate plans itself, delegates to generate-plans
 */

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

const DEPLOY_VERSION = Deno.env.get('DENO_DEPLOYMENT_ID') || 'local-dev';

// Cooldown: Don't retrigger Stage 2 if one completed within this window
const STAGE2_COOLDOWN_MS = 60 * 1000; // 60 seconds

// Job status values from prod DB (verified via query):
// stage2: 'pending', 'running', 'complete', 'failed'
const STAGE2_ACTIVE_STATUSES = ['pending', 'running'];
const STAGE2_TERMINAL_STATUSES = ['complete', 'failed'];

interface TriggerResult {
  triggered: boolean;
  reason: string;
  jobId?: string;
}

interface ProjectData {
  id: string;
  user_id: string;
  brief_mode: string | null;
  requires_brief_review: boolean | null;
  golden_brief: Record<string, unknown> | null;
  call_to_action: string | null;
  video_type: string | null;
  target_platform: string | null;
  target_duration_seconds: number | null;
  tone: string | null;
  num_variants: number | null;
}

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  const startTime = Date.now();
  
  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
    const supabaseServiceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
    const internalServiceToken = Deno.env.get('INTERNAL_SERVICE_TOKEN');
    
    // =========================================================
    // SECURITY: Auth validation
    // ONLY accept INTERNAL_SERVICE_TOKEN, EXPLICITLY REJECT service role key
    // This prevents accidental use of service role key as bearer token
    // =========================================================
    const authHeader = req.headers.get('authorization');
    const token = authHeader?.replace('Bearer ', '').trim();
    
    // SECURITY: Explicitly reject service role key - it should never be used as a bearer token for internal triggers
    if (token === supabaseServiceKey.trim()) {
      console.error(`[generate-plans-trigger] Rejected: service role key not allowed as bearer token`);
      return new Response(
        JSON.stringify({ error: 'Forbidden: use INTERNAL_SERVICE_TOKEN' }),
        { status: 403, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }
    
    // Only accept INTERNAL_SERVICE_TOKEN
    if (!internalServiceToken) {
      console.error(`[generate-plans-trigger] INTERNAL_SERVICE_TOKEN not configured`);
      return new Response(
        JSON.stringify({ error: 'Server misconfiguration' }),
        { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }
    
    if (token !== internalServiceToken.trim()) {
      // SECURITY: Never log the actual token value
      console.error(`[generate-plans-trigger] Unauthorized: invalid token (length: ${token?.length || 0})`);
      return new Response(
        JSON.stringify({ error: 'Unauthorized' }),
        { status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }
    
    const { projectId } = await req.json();
    
    if (!projectId || typeof projectId !== 'string') {
      return new Response(
        JSON.stringify({ error: 'projectId required' }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }
    
    console.log(`[generate-plans-trigger] [Deploy:${DEPLOY_VERSION}] Checking project ${projectId}`);
    
    const supabaseAdmin = createClient(supabaseUrl, supabaseServiceKey);
    
    // =========================================================
    // STEP 1: IDEMPOTENCY GUARD
    // Check if Stage 2 already exists or recently completed
    // =========================================================
    const idempotencyResult = await checkIdempotency(supabaseAdmin, projectId);
    if (!idempotencyResult.shouldTrigger) {
      console.log(`[generate-plans-trigger] Idempotency guard: ${idempotencyResult.reason}`);
      return new Response(
        JSON.stringify({ triggered: false, reason: idempotencyResult.reason }),
        { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }
    
    // =========================================================
    // STEP 2: PROJECT READINESS CHECK
    // Verify clips analyzed, stage1 complete, brief_mode requirements
    // =========================================================
    const readinessResult = await checkProjectReadiness(supabaseAdmin, projectId);
    if (!readinessResult.ready) {
      console.log(`[generate-plans-trigger] Not ready: ${readinessResult.reason}`);
      return new Response(
        JSON.stringify({ triggered: false, reason: readinessResult.reason }),
        { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }
    
    // =========================================================
    // STEP 3: TRIGGER GENERATE-PLANS
    // Build GoldenBrief and call generate-plans
    // Note: Uses service role key for internal edge function call (this is server-to-server within Supabase)
    // The security boundary is at THIS function's entry point (validated above)
    // =========================================================
    const triggerResult = await triggerGeneratePlans(
      projectId, 
      readinessResult.project!,
      supabaseServiceKey  // Use service role for calling generate-plans (internal edge-to-edge call)
    );
    
    const durationMs = Date.now() - startTime;
    console.log(`[generate-plans-trigger] Complete in ${durationMs}ms: triggered=${triggerResult.triggered}, reason=${triggerResult.reason}`);
    
    return new Response(
      JSON.stringify(triggerResult),
      { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
    
  } catch (error) {
    const err = error as Error;
    console.error(`[generate-plans-trigger] Error:`, err);
    return new Response(
      JSON.stringify({ error: err.message }),
      { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }
});

/**
 * IDEMPOTENCY GUARD
 * Prevents double-triggering from video-analyzer + reaper
 * 
 * Conditions to SKIP triggering:
 * 1. Active stage2 job exists (pending or running)
 * 2. Stage2 job completed within cooldown window (60s)
 * 3. Edit plans created recently (within 10 minutes)
 */
async function checkIdempotency(
  supabase: SupabaseClient,
  projectId: string
): Promise<{ shouldTrigger: boolean; reason: string }> {
  
  // Check for active Stage 2 jobs (pending or running)
  const { data: activeJobs } = await supabase
    .from('jobs')
    .select('id, status, created_at')
    .eq('project_id', projectId)
    .eq('type', 'stage2')
    .in('status', STAGE2_ACTIVE_STATUSES)
    .limit(1);
  
  if (activeJobs && activeJobs.length > 0) {
    const job = activeJobs[0] as { id: string; status: string };
    return {
      shouldTrigger: false,
      reason: `Active stage2 job exists: ${job.id} (${job.status})`
    };
  }
  
  // Check for recently completed Stage 2 jobs (within cooldown)
  const cooldownThreshold = new Date(Date.now() - STAGE2_COOLDOWN_MS).toISOString();
  const { data: recentJobs } = await supabase
    .from('jobs')
    .select('id, status, updated_at')
    .eq('project_id', projectId)
    .eq('type', 'stage2')
    .in('status', STAGE2_TERMINAL_STATUSES)
    .gte('updated_at', cooldownThreshold)
    .order('updated_at', { ascending: false })
    .limit(1);
  
  if (recentJobs && recentJobs.length > 0) {
    const job = recentJobs[0] as { id: string; status: string };
    return {
      shouldTrigger: false,
      reason: `Stage2 job ${job.status} recently: ${job.id}`
    };
  }
  
  // Check for recently created edit plans (within 10 minutes)
  const editPlanThreshold = new Date(Date.now() - 10 * 60 * 1000).toISOString();
  const { count } = await supabase
    .from('edit_plans')
    .select('id', { count: 'exact', head: true })
    .eq('project_id', projectId)
    .gte('created_at', editPlanThreshold);
  
  if (count && count > 0) {
    return {
      shouldTrigger: false,
      reason: `${count} edit plans created in last 10 minutes`
    };
  }
  
  return { shouldTrigger: true, reason: 'No active or recent stage2 jobs' };
}

/**
 * PROJECT READINESS CHECK
 * Verifies all preconditions for Stage 2:
 * 1. All clips are analyzed (none in queued/analyzing/uploaded)
 * 2. Stage1 job is complete
 * 3. If smart_mode: requires_brief_review=false AND golden_brief exists
 */
async function checkProjectReadiness(
  supabase: SupabaseClient,
  projectId: string
): Promise<{ ready: boolean; reason: string; project?: ProjectData }> {
  
  // Fetch project with all needed fields
  const { data: project, error: projectError } = await supabase
    .from('projects')
    .select('id, user_id, brief_mode, requires_brief_review, golden_brief, call_to_action, video_type, target_platform, target_duration_seconds, tone, num_variants')
    .eq('id', projectId)
    .maybeSingle();
  
  if (projectError || !project) {
    return { ready: false, reason: `Project not found: ${projectError?.message || 'null'}` };
  }
  
  const projectData = project as ProjectData;
  
  // Check clips status
  const { data: clips } = await supabase
    .from('clips')
    .select('id, status')
    .eq('project_id', projectId)
    .is('cancelled_at', null);
  
  if (!clips || clips.length === 0) {
    return { ready: false, reason: 'No clips in project' };
  }
  
  const clipList = clips as Array<{ id: string; status: string }>;
  const inProgressClips = clipList.filter(c => 
    ['queued', 'analyzing', 'uploaded'].includes(c.status)
  );
  
  if (inProgressClips.length > 0) {
    return { 
      ready: false, 
      reason: `${inProgressClips.length} clips still in progress` 
    };
  }
  
  const analyzedClips = clipList.filter(c => c.status === 'analyzed');
  if (analyzedClips.length === 0) {
    return { ready: false, reason: 'No clips analyzed successfully' };
  }
  
  // Check stage1 job is complete
  const { data: stage1Jobs } = await supabase
    .from('jobs')
    .select('id, status')
    .eq('project_id', projectId)
    .eq('type', 'stage1')
    .order('created_at', { ascending: false })
    .limit(1);
  
  if (!stage1Jobs || stage1Jobs.length === 0) {
    // No stage1 job - might be manual trigger, allow it
    console.log(`[generate-plans-trigger] No stage1 job found, proceeding anyway`);
  } else {
    const stage1Job = stage1Jobs[0] as { id: string; status: string };
    if (stage1Job.status !== 'complete') {
      return { 
        ready: false, 
        reason: `Stage1 job not complete: ${stage1Job.status}` 
      };
    }
  }
  
  // Smart mode requirements (future-proofing, currently only 'expert' mode exists)
  if (projectData.brief_mode === 'smart') {
    if (projectData.requires_brief_review === true) {
      return { 
        ready: false, 
        reason: 'Smart mode: requires_brief_review=true, waiting for user review' 
      };
    }
    if (!projectData.golden_brief) {
      return { 
        ready: false, 
        reason: 'Smart mode: golden_brief not set' 
      };
    }
  }
  
  return { 
    ready: true, 
    reason: `Ready: ${analyzedClips.length} clips analyzed`,
    project: projectData 
  };
}

/**
 * TRIGGER GENERATE-PLANS
 * Build GoldenBrief and call generate-plans edge function
 */
async function triggerGeneratePlans(
  projectId: string,
  project: ProjectData,
  authToken: string
): Promise<TriggerResult> {
  
  // Build GoldenBrief using shared builder (same as Reaper)
  const goldenBrief = buildGoldenBriefFromExpertMode({
    call_to_action: project.call_to_action,
    video_type: project.video_type,
    target_platform: project.target_platform,
    target_duration_seconds: project.target_duration_seconds,
    tone: project.tone
  });
  
  // Map to brief format generate-plans expects
  const brief = {
    video_type: goldenBrief.video_type,
    platform: goldenBrief.platform,
    target_duration: goldenBrief.target_duration_seconds,
    tone: goldenBrief.tone,
    call_to_action: goldenBrief.cta_text,
    num_variants: project.num_variants || 1
  };
  
  console.log(`[generate-plans-trigger] Calling generate-plans with brief:`, JSON.stringify(brief));
  
  // Call generate-plans edge function directly
  const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
  const response = await fetch(`${supabaseUrl}/functions/v1/generate-plans`, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${authToken}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ projectId, brief })
  });
  
  if (!response.ok) {
    const errorText = await response.text();
    console.error(`[generate-plans-trigger] generate-plans failed: ${response.status} ${errorText}`);
    return {
      triggered: false,
      reason: `generate-plans error: ${response.status}`
    };
  }
  
  const result = await response.json();
  console.log(`[generate-plans-trigger] generate-plans response:`, JSON.stringify(result));
  
  return {
    triggered: true,
    reason: 'Stage 2 triggered successfully',
    jobId: result.jobId
  };
}
