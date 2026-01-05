/// <reference types="https://esm.sh/@supabase/functions-js/src/edge-runtime.d.ts" />
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.3";
import { validateProjectId, validateClipId, validationErrorResponse } from "../_shared/validation.ts";
import { isKillSwitchActive, checkRequireCredits, createKillSwitchResponse } from "../_shared/killSwitch.ts";
import { emitPipelineEvent, emitLifecycleEvent, emitTerminalEvent } from "../_shared/telemetry.ts";

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

/**
 * PHASE 1: DURABLE WORKER PATTERN
 * 
 * This function ONLY handles queueing. It does NOT orchestrate or retry.
 * 
 * Responsibilities:
 * 1. Validate user auth and project ownership
 * 2. Validate clip state before queueing
 * 3. Set clip status to 'queued' with timestamp
 * 4. Trigger Cloud Run (fire-and-forget with timeout) OR via Cloud Tasks dispatcher
 * 5. Return immediately - DB is source of truth
 * 
 * The REAPER handles recovery of stuck clips.
 * Cloud Run WORKER handles actual processing.
 * 
 * CANARY ROUTING:
 * - ANALYSIS_DISPATCH_MODE = 'tasks' → 100% Cloud Tasks
 * - ANALYSIS_DISPATCH_MODE = 'direct' + ANALYSIS_CANARY_PERCENT > 0 → deterministic canary
 * - Default: direct fire-and-forget
 */

const MAX_ATTEMPTS = 3;
const CLOUD_RUN_TRIGGER_TIMEOUT_MS = 20_000; // 20 seconds - generous for cold starts
const MAX_CONCURRENT_TRIGGERS = 20; // Allow more parallel triggers since Cloud Run scales to 20+
const DISPATCHER_TIMEOUT_MS = 10_000; // 10 seconds for dispatcher calls

// =============================================
// DETERMINISTIC CANARY HASH (bitshift)
// Same algorithm as queue-processor for consistency
// =============================================
function hashClipId(clipId: string): number {
  let hash = 0;
  for (let i = 0; i < clipId.length; i++) {
    const char = clipId.charCodeAt(i);
    hash = ((hash << 5) - hash) + char;
    hash = hash & hash; // Convert to 32-bit integer
  }
  return Math.abs(hash) % 100;
}

/**
 * Determine if this clip should use Cloud Tasks based on canary settings
 * Returns true if should use Cloud Tasks, false for direct
 */
function shouldUseCloudTasks(clipId: string): boolean {
  const dispatchMode = Deno.env.get('ANALYSIS_DISPATCH_MODE') || 'direct';
  const canaryPercent = parseInt(Deno.env.get('ANALYSIS_CANARY_PERCENT') || '0', 10);
  
  // Mode 'tasks' = 100% Cloud Tasks
  if (dispatchMode === 'tasks') {
    return true;
  }
  
  // Mode 'direct' with canary > 0 = deterministic routing
  if (dispatchMode === 'direct' && canaryPercent > 0) {
    const clipHash = hashClipId(clipId);
    return clipHash < canaryPercent;
  }
  
  // Default: direct
  return false;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
    const supabaseServiceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
    const cloudRunUrl = Deno.env.get('CLOUD_RUN_ANALYZER_URL');
    const analyzerToken = Deno.env.get('ANALYZER_SECRET_TOKEN');
    
    // Cloud Tasks dispatcher config
    const dispatcherUrl = Deno.env.get('ANALYSIS_DISPATCHER_URL');
    const dispatcherSecret = Deno.env.get('ANALYSIS_DISPATCHER_SECRET');
    
    if (!cloudRunUrl || !analyzerToken) {
      console.error('[analyze-clips] Missing CLOUD_RUN_ANALYZER_URL or ANALYZER_SECRET_TOKEN');
      return new Response(
        JSON.stringify({ error: 'Server configuration error: Cloud Run not configured' }),
        { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }
    
    // Log feature flags on startup
    const dispatchMode = Deno.env.get('ANALYSIS_DISPATCH_MODE') || 'direct';
    const canaryPercent = Deno.env.get('ANALYSIS_CANARY_PERCENT') || '0';
    console.log(`[analyze-clips] Feature Flags: DISPATCH_MODE=${dispatchMode}, CANARY_PERCENT=${canaryPercent}%`);
    console.log(`[analyze-clips] Dispatcher: URL=${dispatcherUrl ? 'configured' : 'not-set'}, Secret=${dispatcherSecret ? 'set' : 'not-set'}`);
    
    // Get user from auth header
    const authHeader = req.headers.get('authorization');
    if (!authHeader) {
      console.error('[analyze-clips] Missing authorization header');
      return new Response(
        JSON.stringify({ error: 'Missing authorization header' }),
        { status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const token = authHeader.replace('Bearer ', '');
    const supabaseAdmin = createClient(supabaseUrl, supabaseServiceKey);
    const { data: { user }, error: userError } = await supabaseAdmin.auth.getUser(token);
    
    if (userError || !user) {
      console.error('[analyze-clips] Auth failed:', userError?.message || 'No user');
      return new Response(
        JSON.stringify({ error: 'Unauthorized', details: userError?.message }),
        { status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const { projectId, clipId, forceReanalyze } = await req.json();
    
    // Validate projectId with proper UUID format
    const projectIdValidation = validateProjectId(projectId);
    if (!projectIdValidation.valid) {
      return validationErrorResponse(projectIdValidation.error!, corsHeaders);
    }
    
    // Validate clipId if provided (optional for bulk mode)
    if (clipId) {
      const clipIdValidation = validateClipId(clipId);
      if (!clipIdValidation.valid) {
        return validationErrorResponse(clipIdValidation.error!, corsHeaders);
      }
    }

    // =============================================
    // KILL SWITCH ENFORCEMENT (after parsing, before work)
    // =============================================
    const killSwitch = await isKillSwitchActive(supabaseAdmin, 'kill_new_analysis');
    if (killSwitch.isActive) {
      console.log('[analyze-clips] kill_new_analysis is ON - blocking request');
      
      // Emit terminal 'killed' event for any clip being requested
      if (clipId) {
        emitTerminalEvent(supabaseAdmin, 'clip.killed', {
          correlation_id: clipId,
          correlation_type: 'clip',
          project_id: projectId,
          user_id: user.id,
          clip_id: clipId,
          terminal_reason: 'killed',
          kill_switch_key: 'kill_new_analysis',
        });
      }
      
      return createKillSwitchResponse('Analysis temporarily disabled by administrator', corsHeaders);
    }
    
    // require_credits check (no-op until credits system exists)
    await checkRequireCredits(supabaseAdmin);

    console.log(`[analyze-clips] User ${user.id} for project ${projectId}${clipId ? ` clip ${clipId}` : ''}`);

    // Verify user owns the project
    const { data: project, error: projectError } = await supabaseAdmin
      .from('projects')
      .select('id, user_id')
      .eq('id', projectId)
      .eq('user_id', user.id)
      .maybeSingle();

    if (projectError || !project) {
      console.error('[analyze-clips] Project not found or access denied:', projectError);
      return new Response(
        JSON.stringify({ error: 'Project not found or access denied' }),
        { status: 404, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    // =============================================
    // SINGLE CLIP MODE: Queue and trigger one clip
    // =============================================
    if (clipId) {
      return await queueSingleClip(
        supabaseAdmin, projectId, clipId, forceReanalyze,
        cloudRunUrl, analyzerToken, dispatcherUrl, dispatcherSecret,
        user.id
      );
    }

    // =============================================
    // BULK MODE: Queue all eligible clips and create job
    // =============================================
    return await queueBulkClips(
      supabaseAdmin, projectId, forceReanalyze,
      cloudRunUrl, analyzerToken, dispatcherUrl, dispatcherSecret
    );

  } catch (error) {
    console.error('[analyze-clips] Error:', error);
    return new Response(
      JSON.stringify({ error: error instanceof Error ? error.message : 'Internal server error' }),
      { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }
});

/**
 * Queue a single clip for analysis
 */
async function queueSingleClip(
  supabaseAdmin: any,
  projectId: string,
  clipId: string,
  forceReanalyze: boolean,
  cloudRunUrl: string,
  analyzerToken: string,
  dispatcherUrl: string | undefined,
  dispatcherSecret: string | undefined,
  userId: string
) {
  console.log(`[analyze-clips] Single clip mode: ${clipId}`);
  
  // Get the specific clip with all fields including next_retry_at
  const { data: clip, error: clipError } = await supabaseAdmin
    .from('clips')
    .select('id, gcs_uri, original_filename, status, project_id, processing_attempt, cancelled_at, next_retry_at')
    .eq('id', clipId)
    .eq('project_id', projectId)
    .maybeSingle();

  if (clipError || !clip) {
    console.error(`[analyze-clips] Clip ${clipId} not found:`, clipError);
    return new Response(
      JSON.stringify({ error: 'Clip not found', clipId }),
      { status: 404, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }

  // =============================================
  // STATE VALIDATION
  // =============================================
  const currentStatus = clip.status;
  const currentAttempt = clip.processing_attempt || 0;

  // Skip if cancelled
  if (clip.cancelled_at) {
    console.log(`[analyze-clips] Clip ${clipId} is cancelled, skipping`);
    return new Response(
      JSON.stringify({ status: 'cancelled', message: 'Clip was cancelled', clipId }),
      { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }

  // Check cooldown (next_retry_at) - if in cooldown and not force, return in_cooldown
  if (clip.next_retry_at && new Date(clip.next_retry_at) > new Date() && !forceReanalyze) {
    console.log(`[analyze-clips] Clip ${clipId} in cooldown until ${clip.next_retry_at}`);
    return new Response(
      JSON.stringify({ 
        status: 'in_cooldown',
        message: `Clip rate-limited, retry scheduled for ${clip.next_retry_at}`,
        clipId,
        next_retry_at: clip.next_retry_at
      }),
      { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }

  // IDEMPOTENT: If already queued or analyzing, return in_progress
  if (currentStatus === 'queued' || currentStatus === 'analyzing') {
    console.log(`[analyze-clips] Clip ${clipId} already ${currentStatus}, returning in_progress`);
    return new Response(
      JSON.stringify({ 
        status: 'in_progress',
        message: `Clip is already ${currentStatus}`,
        clipId,
        currentStatus
      }),
      { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }

  // If already analyzed, require forceReanalyze
  if (currentStatus === 'analyzed' && !forceReanalyze) {
    console.log(`[analyze-clips] Clip ${clipId} already analyzed, skipping (no forceReanalyze)`);
    return new Response(
      JSON.stringify({ 
        status: 'already_analyzed',
        message: 'Clip already analyzed. Use forceReanalyze=true to re-analyze.',
        clipId
      }),
      { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }

  // If terminal error (max attempts reached), require forceReanalyze to retry
  if (currentStatus === 'error' && currentAttempt >= MAX_ATTEMPTS && !forceReanalyze) {
    console.log(`[analyze-clips] Clip ${clipId} terminal error after ${currentAttempt} attempts`);
    return new Response(
      JSON.stringify({ 
        status: 'terminal_error',
        message: `Clip failed after ${currentAttempt} attempts. Use forceReanalyze=true to retry.`,
        clipId,
        attempts: currentAttempt
      }),
      { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }

  // Validate GCS URI
  if (!clip.gcs_uri) {
    console.error(`[analyze-clips] Clip ${clipId} has no GCS URI`);
    await supabaseAdmin
      .from('clips')
      .update({ status: 'error', error_message: 'No GCS URI' })
      .eq('id', clipId);
    
    return new Response(
      JSON.stringify({ error: 'Clip has no GCS URI', clipId }),
      { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }

  // If forceReanalyze, reset attempt counter
  const resetAttempt = forceReanalyze ? 0 : currentAttempt;

  // =============================================
  // SET STATUS TO QUEUED (worker will claim it)
  // =============================================
  const now = new Date().toISOString();
  await supabaseAdmin
    .from('clips')
    .update({ 
      status: 'queued',
      queued_at: now,
      error_message: null,
      processing_attempt: resetAttempt,
      processing_started_at: null,
      processing_heartbeat_at: null,
      processing_worker_id: null,
      next_retry_at: null  // Clear cooldown on manual trigger / force reanalyze
    })
    .eq('id', clipId);

  console.log(`[analyze-clips] Set clip ${clipId} to queued`);

  // =============================================
  // CANARY ROUTING: Cloud Tasks or direct?
  // =============================================
  const useCloudTasks = shouldUseCloudTasks(clipId);
  
  if (useCloudTasks && dispatcherUrl && dispatcherSecret) {
    console.log(`[analyze-clips] [CANARY] Routing clip ${clipId} via Cloud Tasks`);
    triggerViaDispatcher(dispatcherUrl, dispatcherSecret, {
      clipId: clip.id,
      projectId: projectId,
      gcsUri: clip.gcs_uri,
      forceReanalyze: !!forceReanalyze,
    });
  } else {
    console.log(`[analyze-clips] [DIRECT] Triggering Cloud Run for clip ${clipId}`);
    triggerCloudRun(cloudRunUrl, analyzerToken, {
      clipId: clip.id,
      gcsUri: clip.gcs_uri,
      projectId: projectId,
      forceReanalyze: !!forceReanalyze,
    });
  }

  // Emit telemetry event (fire-and-forget)
  emitPipelineEvent(supabaseAdmin, 'clip.queued', {
    clip_id: clipId,
    project_id: projectId,
    user_id: userId,
    dispatch_mode: useCloudTasks ? 'tasks' : 'direct',
  });

  return new Response(
    JSON.stringify({ 
      status: 'queued',
      message: 'Clip queued for analysis',
      clipId,
      dispatchMode: useCloudTasks ? 'tasks' : 'direct'
    }),
    { status: 202, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
  );
}

/**
 * Queue all eligible clips for analysis (bulk mode)
 */
async function queueBulkClips(
  supabaseAdmin: any,
  projectId: string,
  forceReanalyze: boolean,
  cloudRunUrl: string,
  analyzerToken: string,
  dispatcherUrl: string | undefined,
  dispatcherSecret: string | undefined
) {
  console.log('[analyze-clips] Bulk mode: Queueing all eligible clips');

  // Get or create job
  let jobId: string;
  const { data: existingJob } = await supabaseAdmin
    .from('jobs')
    .select('id, status, updated_at')
    .eq('project_id', projectId)
    .eq('type', 'stage1')
    .in('status', ['pending', 'running'])
    .maybeSingle();

  if (existingJob) {
    const timeSinceUpdate = Date.now() - new Date(existingJob.updated_at).getTime();
    if (timeSinceUpdate > 10 * 60 * 1000) {
      // Job is stale, mark it failed and create new one
      await supabaseAdmin
        .from('jobs')
        .update({ status: 'failed', error: 'Job timed out', updated_at: new Date().toISOString() })
        .eq('id', existingJob.id);
      
      const { data: newJob } = await supabaseAdmin
        .from('jobs')
        .insert({ project_id: projectId, type: 'stage1', status: 'running' })
        .select('id')
        .single();
      jobId = newJob!.id;
    } else {
      jobId = existingJob.id;
      await supabaseAdmin
        .from('jobs')
        .update({ status: 'running', updated_at: new Date().toISOString() })
        .eq('id', jobId);
    }
  } else {
    const { data: newJob } = await supabaseAdmin
      .from('jobs')
      .insert({ project_id: projectId, type: 'stage1', status: 'running' })
      .select('id')
      .single();
    jobId = newJob!.id;
  }

  // Get all eligible clips (uploaded, or error with retriable attempts)
  // Also include analyzed if forceReanalyze
  const eligibleStatuses = forceReanalyze 
    ? ['uploaded', 'error', 'analyzed']
    : ['uploaded', 'error'];

  const { data: clips } = await supabaseAdmin
    .from('clips')
    .select('id, gcs_uri, original_filename, status, processing_attempt, cancelled_at')
    .eq('project_id', projectId)
    .is('cancelled_at', null)  // Exclude cancelled
    .in('status', eligibleStatuses)
    .order('created_at', { ascending: true });

  // Filter to only retriable clips
  const clipsToQueue = (clips || []).filter((clip: any) => {
    if (!clip.gcs_uri) return false;
    if (clip.cancelled_at) return false;
    if (clip.status === 'error' && (clip.processing_attempt || 0) >= MAX_ATTEMPTS && !forceReanalyze) {
      return false;
    }
    return true;
  });

  if (clipsToQueue.length === 0) {
    // Check if all clips are already analyzed
    const { count: analyzedCount } = await supabaseAdmin
      .from('clips')
      .select('id', { count: 'exact', head: true })
      .eq('project_id', projectId)
      .is('cancelled_at', null)
      .eq('status', 'analyzed');

    await supabaseAdmin
      .from('jobs')
      .update({ status: 'complete', updated_at: new Date().toISOString() })
      .eq('id', jobId);

    return new Response(
      JSON.stringify({ 
        message: 'All clips analyzed',
        jobId,
        status: 'complete',
        analyzedCount
      }),
      { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }

  // Queue all clips
  const now = new Date().toISOString();
  const queuedClipIds: string[] = [];

  for (const clip of clipsToQueue) {
    const resetAttempt = forceReanalyze ? 0 : (clip.processing_attempt || 0);
    
    await supabaseAdmin
      .from('clips')
      .update({ 
        status: 'queued',
        queued_at: now,
        error_message: null,
        processing_attempt: resetAttempt,
        processing_started_at: null,
        processing_heartbeat_at: null,
        processing_worker_id: null,
        next_retry_at: null  // Clear cooldown on bulk queue
      })
      .eq('id', clip.id);

    queuedClipIds.push(clip.id);
  }

  console.log(`[analyze-clips] Queued ${queuedClipIds.length} clips`);

  // Trigger Cloud Run for each clip (fire-and-forget, with concurrency limit)
  // Use batched triggers to avoid overwhelming Cloud Run with spikes
  const triggerBatches = [];
  for (let i = 0; i < clipsToQueue.length; i += MAX_CONCURRENT_TRIGGERS) {
    triggerBatches.push(clipsToQueue.slice(i, i + MAX_CONCURRENT_TRIGGERS));
  }
  
  console.log(`[analyze-clips] Triggering ${clipsToQueue.length} clips in ${triggerBatches.length} batches (max ${MAX_CONCURRENT_TRIGGERS} concurrent)`);
  
  let tasksCount = 0;
  let directCount = 0;
  
  for (const batch of triggerBatches) {
    // Fire all triggers in this batch concurrently
    batch.forEach((clip: any) => {
      const useCloudTasks = shouldUseCloudTasks(clip.id);
      
      if (useCloudTasks && dispatcherUrl && dispatcherSecret) {
        tasksCount++;
        triggerViaDispatcher(dispatcherUrl, dispatcherSecret, {
          clipId: clip.id,
          projectId: projectId,
          gcsUri: clip.gcs_uri!,
          forceReanalyze: !!forceReanalyze,
        });
      } else {
        directCount++;
        triggerCloudRun(cloudRunUrl, analyzerToken, {
          clipId: clip.id,
          gcsUri: clip.gcs_uri!,
          projectId: projectId,
          forceReanalyze: !!forceReanalyze,
        });
      }
    });
    
    // Small delay between batches to avoid thundering herd
    if (triggerBatches.indexOf(batch) < triggerBatches.length - 1) {
      await new Promise(resolve => setTimeout(resolve, 100));
    }
  }

  console.log(`[analyze-clips] Dispatch summary: ${tasksCount} via Cloud Tasks, ${directCount} direct`);

  return new Response(
    JSON.stringify({ 
      message: `Queued ${queuedClipIds.length} clips for analysis`,
      jobId,
      status: 'running',
      queuedCount: queuedClipIds.length,
      dispatchSummary: { cloudTasks: tasksCount, direct: directCount }
    }),
    { status: 202, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
  );
}

/**
 * Fire-and-forget Cloud Run trigger with short timeout (DIRECT path)
 * 
 * IMPORTANT: This is just a trigger - we don't wait for processing to complete.
 * The durability guarantee comes from:
 * 1. Clip is already set to 'queued' in DB before this is called
 * 2. Cloud Run worker will claim the clip (queued → analyzing) with heartbeat
 * 3. Reaper detects stale clips and re-triggers if needed
 * 
 * If this fetch times out or fails, it does NOT mean the worker is running.
 * The clip simply remains 'queued' and the reaper will re-trigger it.
 */
function triggerCloudRun(
  cloudRunUrl: string,
  analyzerToken: string,
  payload: { clipId: string; gcsUri: string; projectId: string; forceReanalyze: boolean }
) {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), CLOUD_RUN_TRIGGER_TIMEOUT_MS);
  
  console.log(`[analyze-clips] [DIRECT] Triggering Cloud Run for clip ${payload.clipId}`);
  
  fetch(cloudRunUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${analyzerToken}`,
    },
    body: JSON.stringify(payload),
    signal: controller.signal
  })
    .then(response => {
      clearTimeout(timeoutId);
      if (response.ok) {
        console.log(`[analyze-clips] [DIRECT] Cloud Run accepted clip ${payload.clipId}`);
      } else {
        // Non-2xx response - clip stays 'queued', reaper will retry
        console.warn(`[analyze-clips] [DIRECT] Cloud Run returned ${response.status} for ${payload.clipId} - clip stays queued for reaper`);
      }
    })
    .catch(error => {
      clearTimeout(timeoutId);
      // Timeout or network error - clip stays 'queued', reaper will retry
      const reason = error.name === 'AbortError' ? 'timeout' : error.message;
      console.warn(`[analyze-clips] [DIRECT] Cloud Run trigger failed for ${payload.clipId} (${reason}) - clip stays queued for reaper`);
    });
}

/**
 * Fire-and-forget trigger via Cloud Tasks dispatcher
 * 
 * This creates a Cloud Task that will call video-analyzer's /analyzeTask endpoint.
 * Cloud Tasks handles retries automatically on 5xx responses.
 */
function triggerViaDispatcher(
  dispatcherUrl: string,
  dispatcherSecret: string,
  payload: { clipId: string; projectId: string; gcsUri: string; forceReanalyze: boolean }
) {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), DISPATCHER_TIMEOUT_MS);
  
  console.log(`[analyze-clips] [TASKS] Dispatching clip ${payload.clipId} via Cloud Tasks`);
  
  fetch(`${dispatcherUrl}/dispatch`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-analysis-dispatcher-secret': dispatcherSecret,
    },
    body: JSON.stringify(payload),
    signal: controller.signal
  })
    .then(async response => {
      clearTimeout(timeoutId);
      if (response.ok) {
        const result = await response.json();
        console.log(`[analyze-clips] [TASKS] Dispatcher accepted clip ${payload.clipId}: ${result.message || 'success'}`);
      } else {
        // Dispatcher failed - clip stays 'queued', reaper will retry (or it can fallback to direct)
        console.warn(`[analyze-clips] [TASKS] Dispatcher returned ${response.status} for ${payload.clipId} - clip stays queued for reaper`);
      }
    })
    .catch(error => {
      clearTimeout(timeoutId);
      const reason = error.name === 'AbortError' ? 'timeout' : error.message;
      console.warn(`[analyze-clips] [TASKS] Dispatcher trigger failed for ${payload.clipId} (${reason}) - clip stays queued for reaper`);
    });
}
