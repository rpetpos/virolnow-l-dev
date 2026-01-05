/// <reference types="https://esm.sh/@supabase/functions-js/src/edge-runtime.d.ts" />
/**
 * QUEUE PROCESSOR - FALLBACK RENDER QUEUE MANAGEMENT
 * 
 * ============================================================================
 * HYBRID EVENT-DRIVEN ARCHITECTURE - THIS IS NOW A FALLBACK
 * ============================================================================
 * 
 * Primary dispatch path: pipeline-events edge function (triggered by DB trigger)
 * - When render_queue INSERT happens, notify_render_queued() fires
 * - pipeline-events dispatches to Cloud Tasks within milliseconds
 * - This eliminates the 60-second polling delay
 * 
 * This queue-processor runs as FALLBACK (every 5 minutes via Cloud Scheduler → direct edge function call):
 * - Catches jobs where pg_net notification failed
 * - Handles edge cases and retries
 * - Processes any jobs that slipped through event-driven path
 * 
 * COST SAVINGS:
 * - Previous: ~$15/month (runs every 60 seconds)
 * - Current:  ~$3/month (runs every 5 minutes as fallback)
 * 
 * CRITICAL DESIGN PRINCIPLES (unchanged):
 * - Atomic claiming: Uses FOR UPDATE SKIP LOCKED via RPC (no race conditions)
 * - Parallel submission: All jobs hit Cloud Run simultaneously for max parallelism
 * - Heartbeat validation: Stale renders (no heartbeat >90s) don't block capacity
 * - Jittered retry: Prevents thundering herd on 503 errors during cold starts
 * - Feature flags: Gradual Cloud Tasks rollout with canary and fallback
 */

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.3";
import { isKillSwitchActive } from "../_shared/killSwitch.ts";

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-processor-secret',
};

// Deploy version for logging - helps trace which version is running in production
const DEPLOY_VERSION = Deno.env.get('DENO_DEPLOYMENT_ID') || 'local-dev';

// Match Cloud Run max-instances setting (video-compositor --max-instances=10)
const MAX_PARALLEL_RENDERS = 10;

// Timeout for compositor submission
const COMPOSITOR_TIMEOUT_MS = 30000; // 30 seconds

// Timeout for dispatcher submission
const DISPATCHER_TIMEOUT_MS = 10000; // 10 seconds

// Transient error retry configuration - jittered to prevent thundering herd
const RETRY_TRANSIENT_BASE_SECONDS = 5;
const RETRY_TRANSIENT_JITTER_SECONDS = 10; // Will retry between 5-15 seconds

// Maximum time to retry transient infrastructure errors (503s and Cloud Run 500s)
// After this window, jobs fail permanently to notify users of persistent issues
const MAX_TRANSIENT_RETRY_MINUTES = 30;

// ============================================================
// FEATURE FLAGS - Cloud Tasks Dispatch Mode
// ============================================================
// DISPATCH_MODE: 'direct' (default) | 'tasks'
// - direct: Submit directly to compositor's /compose endpoint
// - tasks: Submit via tasks-dispatcher -> Cloud Tasks -> /composeTask
const DISPATCH_MODE = Deno.env.get('DISPATCH_MODE') || 'direct';

// TASKS_CANARY_PERCENT: 0-100 (default: 0)
// - Percentage of jobs to route through Cloud Tasks when DISPATCH_MODE is not 'tasks'
// - Deterministic by output_id hash for consistent routing
const TASKS_CANARY_PERCENT = parseInt(Deno.env.get('TASKS_CANARY_PERCENT') || '0', 10);

// Dispatcher configuration
const TASKS_DISPATCHER_URL = Deno.env.get('TASKS_DISPATCHER_URL');
const DISPATCHER_SECRET = Deno.env.get('DISPATCHER_SECRET');

interface QueueEntry {
  id: string;
  output_id: string;
  edit_plan_id: string;
  project_id: string;
  user_id: string;
  job_id: string | null;
  status: string;
  priority: number;
  attempts: number;
  max_attempts: number;
  last_error: string | null;
  created_at: string;
}

interface ClipData {
  id: string;
  gcs_uri: string;
  gcs_uri_noaudio: string | null;
  noaudio_status: string | null;
  file_size_bytes: number | null;
}

interface PreparedJob {
  entry: QueueEntry;
  skip: boolean;
  reason?: string;
  error?: string;
  clips?: ClipData[];
  editPlanJson?: Record<string, unknown>;
  subtitleSettings?: Record<string, unknown> | null;
}

/**
 * Get GCP Identity Token for Cloud Run authentication
 */
async function getGCPIdentityToken(serviceAccountJson: string, targetAudience: string): Promise<string> {
  const sa = JSON.parse(serviceAccountJson);
  
  const header = { alg: 'RS256', typ: 'JWT' };
  const now = Math.floor(Date.now() / 1000);
  const claims = {
    iss: sa.client_email,
    sub: sa.client_email,
    aud: 'https://oauth2.googleapis.com/token',
    iat: now,
    exp: now + 3600,
    target_audience: targetAudience,
  };
  
  const base64UrlEncode = (obj: object) => {
    const json = JSON.stringify(obj);
    const base64 = btoa(json);
    return base64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '');
  };
  
  const headerB64 = base64UrlEncode(header);
  const claimsB64 = base64UrlEncode(claims);
  const signatureInput = `${headerB64}.${claimsB64}`;
  
  const privateKey = sa.private_key;
  const pemHeader = '-----BEGIN PRIVATE KEY-----';
  const pemFooter = '-----END PRIVATE KEY-----';
  const pemContents = privateKey.replace(pemHeader, '').replace(pemFooter, '').replace(/\s/g, '');
  const binaryKey = Uint8Array.from(atob(pemContents), c => c.charCodeAt(0));
  
  const cryptoKey = await crypto.subtle.importKey(
    'pkcs8',
    binaryKey,
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign']
  );
  
  const signatureBuffer = await crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',
    cryptoKey,
    new TextEncoder().encode(signatureInput)
  );
  
  const signatureB64 = btoa(String.fromCharCode(...new Uint8Array(signatureBuffer)))
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '');
  
  const jwt = `${signatureInput}.${signatureB64}`;
  
  const tokenResponse = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: `grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer&assertion=${jwt}`,
  });
  
  if (!tokenResponse.ok) {
    const errorText = await tokenResponse.text();
    throw new Error(`Failed to get identity token: ${tokenResponse.status} - ${errorText}`);
  }
  
  const tokenData = await tokenResponse.json();
  return tokenData.id_token;
}

/**
 * Submit a single render to the compositor (direct path)
 */
async function submitToCompositor(
  entry: QueueEntry,
  clips: ClipData[],
  editPlanJson: Record<string, unknown>,
  subtitleSettings: Record<string, unknown> | null,
  compositorUrl: string,
  identityToken: string
): Promise<{ success: boolean; error?: string }> {
  try {
    const timelineSegments = (editPlanJson as { timeline_segments?: unknown[] })?.timeline_segments || [];
    
    if (!timelineSegments || timelineSegments.length === 0) {
      return { success: false, error: 'No timeline segments in edit plan' };
    }
    
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), COMPOSITOR_TIMEOUT_MS);
    
    const response = await fetch(`${compositorUrl}/compose`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${identityToken}`,
      },
      body: JSON.stringify({
        outputId: entry.output_id,
        userId: entry.user_id,
        projectId: entry.project_id,
        editPlanId: entry.edit_plan_id,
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
    
    if (response.status === 503) {
      const data = await response.json().catch(() => ({}));
      return { 
        success: false, 
        error: `503 Instance busy${data.retryAfter ? ` (retry after ${data.retryAfter}s)` : ''}` 
      };
    }
    
    if (!response.ok) {
      const errorText = await response.text().catch(() => 'Unknown error');
      return { success: false, error: `Compositor error ${response.status}: ${errorText.substring(0, 200)}` };
    }
    
    return { success: true };
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') {
      return { success: false, error: 'Compositor submission timed out' };
    }
    return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
  }
}

/**
 * Submit a render job to the Cloud Tasks dispatcher
 */
async function submitToDispatcher(
  entry: QueueEntry,
  clips: ClipData[],
  editPlanJson: Record<string, unknown>,
  subtitleSettings: Record<string, unknown> | null,
  dispatcherUrl: string,
  dispatcherSecret: string
): Promise<{ success: boolean; error?: string; usedDispatcher: boolean }> {
  try {
    const timelineSegments = (editPlanJson as { timeline_segments?: unknown[] })?.timeline_segments || [];
    
    if (!timelineSegments || timelineSegments.length === 0) {
      return { success: false, error: 'No timeline segments in edit plan', usedDispatcher: false };
    }
    
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), DISPATCHER_TIMEOUT_MS);
    
    const response = await fetch(`${dispatcherUrl}/dispatch`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-dispatcher-secret': dispatcherSecret,
      },
      body: JSON.stringify({
        outputId: entry.output_id,
        userId: entry.user_id,
        projectId: entry.project_id,
        editPlanId: entry.edit_plan_id,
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
      return { success: false, error: `Dispatcher error ${response.status}: ${errorText.substring(0, 200)}`, usedDispatcher: true };
    }
    
    const data = await response.json().catch(() => ({}));
    return { success: true, usedDispatcher: true };
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') {
      return { success: false, error: 'Dispatcher submission timed out', usedDispatcher: true };
    }
    return { success: false, error: error instanceof Error ? error.message : 'Unknown error', usedDispatcher: true };
  }
}

/**
 * Deterministic hash function for canary routing
 * Returns a number between 0-99 based on outputId
 */
function hashOutputId(outputId: string): number {
  let hash = 0;
  for (let i = 0; i < outputId.length; i++) {
    const char = outputId.charCodeAt(i);
    hash = ((hash << 5) - hash) + char;
    hash = hash & hash; // Convert to 32bit integer
  }
  return Math.abs(hash) % 100;
}

/**
 * Determine if a job should use Cloud Tasks based on feature flags
 */
function shouldUseCloudTasks(outputId: string): boolean {
  // If DISPATCH_MODE is 'tasks', always use Cloud Tasks
  if (DISPATCH_MODE === 'tasks') {
    return true;
  }
  
  // If DISPATCH_MODE is 'direct' and canary is 0, never use Cloud Tasks
  if (DISPATCH_MODE === 'direct' && TASKS_CANARY_PERCENT <= 0) {
    return false;
  }
  
  // Canary mode: deterministic routing by outputId hash
  const hash = hashOutputId(outputId);
  return hash < TASKS_CANARY_PERCENT;
}

/**
 * Prepare a single job with all its data
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function prepareJob(
  entry: QueueEntry,
  supabaseAdmin: any
): Promise<PreparedJob> {
  try {
    // Check if output already completed or cancelled
    const { data: existingOutput } = await supabaseAdmin
      .from('outputs')
      .select('status, rendered_url')
      .eq('id', entry.output_id)
      .single();
    
    if (existingOutput?.status === 'ready' && existingOutput?.rendered_url) {
      return { entry, skip: true, reason: 'already_ready' };
    }
    
    // CRITICAL: Skip cancelled outputs - user clicked stop
    if (existingOutput?.status === 'cancelled') {
      return { entry, skip: true, reason: 'cancelled', error: 'Cancelled by user' };
    }
    
    // Load clips, edit plan, and settings in parallel
    const [clipsResult, editPlanResult, projectResult, userSettingsResult] = await Promise.all([
      supabaseAdmin
        .from('clips')
        .select('id, gcs_uri, gcs_uri_noaudio, noaudio_status, file_size_bytes')
        .eq('project_id', entry.project_id),
      supabaseAdmin
        .from('edit_plans')
        .select('edit_plan_json')
        .eq('id', entry.edit_plan_id)
        .single(),
      supabaseAdmin
        .from('projects')
        .select('subtitle_settings')
        .eq('id', entry.project_id)
        .single(),
      supabaseAdmin
        .from('user_settings')
        .select('subtitle_settings, allow_project_subtitle_overrides')
        .eq('user_id', entry.user_id)
        .maybeSingle(),
    ]);
    
    if (clipsResult.error || !clipsResult.data || clipsResult.data.length === 0) {
      return { entry, skip: true, reason: 'no_clips', error: 'No clips found for project' };
    }
    
    if (editPlanResult.error || !editPlanResult.data) {
      return { entry, skip: true, reason: 'no_plan', error: 'Edit plan not found' };
    }
    
    let subtitleSettings: Record<string, unknown> | null = null;
    if (userSettingsResult.data?.allow_project_subtitle_overrides && projectResult.data?.subtitle_settings) {
      subtitleSettings = projectResult.data.subtitle_settings as Record<string, unknown>;
    } else if (userSettingsResult.data?.subtitle_settings) {
      subtitleSettings = userSettingsResult.data.subtitle_settings as Record<string, unknown>;
    }
    
    return {
      entry,
      skip: false,
      clips: clipsResult.data as ClipData[],
      editPlanJson: editPlanResult.data.edit_plan_json as Record<string, unknown>,
      subtitleSettings,
    };
  } catch (error) {
    return { entry, skip: true, reason: 'prep_error', error: error instanceof Error ? error.message : 'Unknown error' };
  }
}

/**
 * Calculate jittered retry delay for transient errors (503s and infrastructure 500s)
 * Returns delay in seconds between RETRY_TRANSIENT_BASE_SECONDS and RETRY_TRANSIENT_BASE_SECONDS + RETRY_TRANSIENT_JITTER_SECONDS
 */
function getJitteredTransientRetryDelay(): number {
  return RETRY_TRANSIENT_BASE_SECONDS + Math.random() * RETRY_TRANSIENT_JITTER_SECONDS;
}

/**
 * Detect if an error is a Cloud Run infrastructure 500 (not an application error)
 * Infrastructure 500s return HTML error pages during cold start/initialization
 */
function isInfrastructure500Error(errorMessage: string | undefined): boolean {
  if (!errorMessage) return false;
  const has500 = errorMessage.includes('500');
  const isHtmlError = errorMessage.includes('<html>') || 
                      errorMessage.includes('<!DOCTYPE') ||
                      errorMessage.includes('Server Error') ||
                      errorMessage.includes('temporarily unavailable');
  return has500 && isHtmlError;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  const startTime = Date.now();
  
  // Environment variables
  const PROCESSOR_SECRET = Deno.env.get('REAPER_SECRET');
  const CLOUD_RUN_COMPOSITOR_URL = Deno.env.get('CLOUD_RUN_COMPOSITOR_URL');
  const GCP_SERVICE_ACCOUNT_JSON = Deno.env.get('GCP_SERVICE_ACCOUNT_JSON');
  const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
  const supabaseServiceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;

  // Verify authentication
  const processorSecret = req.headers.get('x-reaper-secret') || req.headers.get('x-processor-secret');
  if (!PROCESSOR_SECRET || processorSecret !== PROCESSOR_SECRET) {
    console.warn('[Queue Processor] Unauthorized invocation attempt');
    return new Response(JSON.stringify({ error: 'Unauthorized' }), {
      status: 401,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });
  }

  if (!CLOUD_RUN_COMPOSITOR_URL || !GCP_SERVICE_ACCOUNT_JSON) {
    console.error('[Queue Processor] Missing compositor configuration');
    return new Response(JSON.stringify({ error: 'Compositor not configured' }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });
  }

  // Log feature flag status
  console.log(`[Queue Processor] [Deploy:${DEPLOY_VERSION}] Running as FALLBACK - primary dispatch via pipeline-events...`);
  console.log(`[Queue Processor] Feature Flags: DISPATCH_MODE=${DISPATCH_MODE}, TASKS_CANARY_PERCENT=${TASKS_CANARY_PERCENT}%`);
  if (DISPATCH_MODE === 'tasks' || TASKS_CANARY_PERCENT > 0) {
    console.log(`[Queue Processor] Dispatcher: URL=${TASKS_DISPATCHER_URL ? 'configured' : 'NOT CONFIGURED'}, Secret=${DISPATCHER_SECRET ? 'set' : 'NOT SET'}`);
  }
  
  const supabaseAdmin = createClient(supabaseUrl, supabaseServiceKey);
  
  const results = {
    processingCount: 0,
    availableSlots: 0,
    claimed: 0,
    submitted: 0,
    submittedViaDispatcher: 0,
    submittedViaDirect: 0,
    failed: 0,
    retried: 0,
    skipped: 0,
    dispatcherFallbacks: 0,
  };

  try {
    // =============================================
    // KILL SWITCH ENFORCEMENT (before any work)
    // =============================================
    const killSwitch = await isKillSwitchActive(supabaseAdmin, 'kill_all_renders');
    if (killSwitch.isActive) {
      console.log('[Queue Processor] kill_all_renders is ON - skipping queue processing');
      return new Response(
        JSON.stringify({ 
          skipped: true, 
          reason: 'kill_all_renders is active',
          processingTime: Date.now() - startTime
        }),
        { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    // =========================================================================
    // STEP 1: CAPACITY-AWARE CHECK (with heartbeat validation)
    // Count currently active renders, but EXCLUDE those with stale heartbeats
    // A stale heartbeat means the compositor is dead even if queue says "processing"
    // =========================================================================
    const HEARTBEAT_STALE_MS = 90 * 1000; // 90 seconds - 3 missed heartbeats
    const heartbeatCutoff = new Date(Date.now() - HEARTBEAT_STALE_MS).toISOString();
    
    // Get processing queue entries with their output heartbeat status
    const { data: processingEntries, error: procError } = await supabaseAdmin
      .from('render_queue')
      .select('id, output_id, started_at')
      .in('status', ['claimed', 'processing']);
    
    if (procError) {
      throw new Error(`Failed to fetch processing: ${procError.message}`);
    }
    
    let activeCount = 0;
    if (processingEntries && processingEntries.length > 0) {
      // Check heartbeat for each processing entry
      const outputIds = processingEntries.map(e => e.output_id);
      const { data: outputs } = await supabaseAdmin
        .from('outputs')
        .select('id, compositor_heartbeat_at, updated_at')
        .in('id', outputIds);
      
      const outputMap = new Map((outputs || []).map(o => [o.id, o]));
      
      for (const entry of processingEntries) {
        const output = outputMap.get(entry.output_id);
        if (!output) {
          activeCount++; // No output found, assume active to be safe
          continue;
        }
        
        // Check if heartbeat is fresh OR if updated recently (compositor just started)
        const heartbeatFresh = output.compositor_heartbeat_at && 
          new Date(output.compositor_heartbeat_at) > new Date(heartbeatCutoff);
        const updatedRecently = output.updated_at && 
          new Date(output.updated_at) > new Date(heartbeatCutoff);
        
        if (heartbeatFresh || updatedRecently) {
          activeCount++;
        } else {
          // Stale - don't count as active (reaper will recover it)
          console.log(`[Queue Processor] Ignoring stale render ${entry.output_id} (no recent heartbeat)`);
        }
      }
    }
    
    results.processingCount = activeCount;
    results.availableSlots = Math.max(0, MAX_PARALLEL_RENDERS - results.processingCount);
    
    const effectiveSlots = results.availableSlots;
    
    console.log(`[Queue Processor] Active: ${results.processingCount} (${processingEntries?.length || 0} processing, ${(processingEntries?.length || 0) - activeCount} stale), Available: ${results.availableSlots}, Claiming: ${effectiveSlots}`);
    
    if (effectiveSlots <= 0) {
      console.log('[Queue Processor] At capacity, no slots available');
      return new Response(JSON.stringify({ 
        success: true, 
        message: 'At capacity',
        ...results,
        duration_ms: Date.now() - startTime
      }), {
        status: 200,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    // =========================================================================
    // STEP 2: ATOMIC JOB CLAIMING via RPC (race-condition-free)
    // Uses FOR UPDATE SKIP LOCKED to prevent duplicate claims
    // =========================================================================
    const { data: claimedJobs, error: claimError } = await supabaseAdmin
      .rpc('claim_render_jobs', {
        max_jobs: effectiveSlots,
        processor_id: DEPLOY_VERSION
      });
    
    if (claimError) {
      throw new Error(`Failed to claim jobs: ${claimError.message}`);
    }
    
    const eligibleJobs = (claimedJobs || []) as QueueEntry[];
    
    if (eligibleJobs.length === 0) {
      console.log('[Queue Processor] No pending jobs in queue');
      return new Response(JSON.stringify({ 
        success: true, 
        message: 'No pending jobs',
        ...results,
        duration_ms: Date.now() - startTime
      }), {
        status: 200,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }
    
    results.claimed = eligibleJobs.length;
    console.log(`[Queue Processor] Atomically claimed ${results.claimed} jobs via RPC`);

    // =========================================================================
    // STEP 3: PREPARE ALL JOBS IN PARALLEL (DB reads are fast)
    // =========================================================================
    const preparedJobs = await Promise.all(
      eligibleJobs.map(entry => prepareJob(entry, supabaseAdmin))
    );
    
    const jobsToSubmit = preparedJobs.filter(j => !j.skip && j.clips && j.editPlanJson);
    const skippedJobs = preparedJobs.filter(j => j.skip);
    
    console.log(`[Queue Processor] ${jobsToSubmit.length} ready, ${skippedJobs.length} skipped`);
    
    // Handle skipped jobs
    for (const job of skippedJobs) {
      if (job.reason === 'already_ready') {
        await supabaseAdmin
          .from('render_queue')
          .update({ status: 'complete', completed_at: new Date().toISOString() })
          .eq('id', job.entry.id);
        results.skipped++;
        console.log(`[Queue Processor] Skipped ${job.entry.output_id} - already ready`);
      } else if (job.reason === 'cancelled') {
        // User clicked stop - mark queue entry as failed but don't touch output
        await supabaseAdmin
          .from('render_queue')
          .update({ status: 'failed', completed_at: new Date().toISOString(), last_error: 'Cancelled by user' })
          .eq('id', job.entry.id);
        results.skipped++;
        console.log(`[Queue Processor] Skipped ${job.entry.output_id} - cancelled by user`);
      } else if (job.error) {
        await supabaseAdmin
          .from('render_queue')
          .update({ status: 'failed', completed_at: new Date().toISOString(), last_error: job.error })
          .eq('id', job.entry.id);
        await supabaseAdmin
          .from('outputs')
          .update({ status: 'failed', error_message: job.error })
          .eq('id', job.entry.output_id);
        results.failed++;
        console.error(`[Queue Processor] Failed prep ${job.entry.output_id}: ${job.error}`);
      }
    }
    
    if (jobsToSubmit.length === 0) {
      console.log('[Queue Processor] No jobs ready after preparation');
      return new Response(JSON.stringify({ 
        success: true, 
        message: 'No jobs ready',
        ...results,
        duration_ms: Date.now() - startTime
      }), {
        status: 200,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    // =========================================================================
    // STEP 4: GET AUTH TOKEN ONCE (reuse for all submissions)
    // =========================================================================
    const identityToken = await getGCPIdentityToken(GCP_SERVICE_ACCOUNT_JSON, CLOUD_RUN_COMPOSITOR_URL);

    // =========================================================================
    // STEP 5: PARALLEL SUBMISSION WITH DISPATCH MODE ROUTING
    // 
    // Route jobs based on feature flags:
    // - DISPATCH_MODE='tasks': All jobs go via dispatcher -> Cloud Tasks
    // - DISPATCH_MODE='direct': All jobs go directly to compositor
    // - Canary mode: Percentage of jobs via dispatcher based on hash
    // 
    // Dispatcher failures fall back to direct compositor submission
    // =========================================================================
    console.log(`[Queue Processor] Parallel submission of ${jobsToSubmit.length} jobs...`);
    
    // Submit ALL jobs in parallel
    const submissionPromises = jobsToSubmit.map(async (job, i) => {
      const { entry, clips, editPlanJson, subtitleSettings } = job;
      
      const useCloudTasks = shouldUseCloudTasks(entry.output_id);
      const routingPath = useCloudTasks ? 'dispatcher' : 'direct';
      
      console.log(`[Queue Processor] Submitting ${entry.output_id} (${i + 1}/${jobsToSubmit.length}) via ${routingPath}`);
      
      let result: { success: boolean; error?: string; usedDispatcher?: boolean };
      
      if (useCloudTasks && TASKS_DISPATCHER_URL && DISPATCHER_SECRET) {
        // Try dispatcher first
        result = await submitToDispatcher(
          entry,
          clips!,
          editPlanJson!,
          subtitleSettings || null,
          TASKS_DISPATCHER_URL,
          DISPATCHER_SECRET
        );
        
        // Fallback to direct on dispatcher failure
        if (!result.success) {
          console.log(`[Queue Processor] Dispatcher failed for ${entry.output_id}, falling back to direct: ${result.error}`);
          results.dispatcherFallbacks++;
          result = await submitToCompositor(
            entry,
            clips!,
            editPlanJson!,
            subtitleSettings || null,
            CLOUD_RUN_COMPOSITOR_URL,
            identityToken
          );
          result.usedDispatcher = false;
        }
      } else {
        // Direct submission
        result = await submitToCompositor(
          entry,
          clips!,
          editPlanJson!,
          subtitleSettings || null,
          CLOUD_RUN_COMPOSITOR_URL,
          identityToken
        );
        result.usedDispatcher = false;
      }
      
      return { job, result, index: i };
    });
    
    // Wait for all submissions to complete (success or failure)
    const submissionResults = await Promise.allSettled(submissionPromises);
    
    // Process results
    for (const settledResult of submissionResults) {
      if (settledResult.status === 'rejected') {
        // Promise itself rejected (network error, etc.)
        console.error(`[Queue Processor] Submission promise rejected:`, settledResult.reason);
        results.failed++;
        continue;
      }
      
      const { job, result } = settledResult.value;
      const { entry } = job;
      
      if (result.success) {
        results.submitted++;
        
        if (result.usedDispatcher) {
          // =====================================================================
          // CLOUD TASKS PATH: Do NOT set outputs.status='rendering' or started_at
          // /composeTask will claim the work and set these atomically with heartbeat
          // This prevents stale-heartbeat 503s on first Cloud Tasks delivery
          // =====================================================================
          // render_queue.status stays 'claimed' (set by claim_render_jobs RPC)
          // Compositor's /composeTask will:
          //   1. See outputs.status='pending' (not 'rendering')
          //   2. Atomically set outputs.status='rendering' + compositor_heartbeat_at
          //   3. Set render_queue.status='processing' + started_at
          results.submittedViaDispatcher++;
          console.log(`[Queue Processor] ✓ Dispatched ${entry.output_id} via Cloud Tasks (output stays pending, compositor will claim)`);
          
        } else {
          // =====================================================================
          // DIRECT PATH: Compositor starts synchronously, safe to mark rendering
          // Heartbeat will exist immediately when compositor begins processing
          // =====================================================================
          await supabaseAdmin
            .from('outputs')
            .update({ status: 'rendering' })
            .eq('id', entry.output_id);
          
          await supabaseAdmin
            .from('render_queue')
            .update({ status: 'processing', started_at: new Date().toISOString() })
            .eq('id', entry.id);
          
          results.submittedViaDirect++;
          console.log(`[Queue Processor] ✓ Submitted ${entry.output_id} via direct`);
        }
      } else {
        // =====================================================================
        // ERROR CLASSIFICATION: Distinguish transient infrastructure errors
        // from permanent application errors
        // =====================================================================
        const is503 = result.error?.includes('503');
        const isInfra500 = isInfrastructure500Error(result.error);
        const isTransientError = is503 || isInfra500;
        
        // Calculate job age for retry window enforcement
        const jobAgeMinutes = (Date.now() - new Date(entry.created_at).getTime()) / (1000 * 60);
        
        // Log error classification for debugging
        console.log(`[Queue Processor] Error analysis for ${entry.output_id}:`);
        console.log(`  - Error preview: ${result.error?.substring(0, 150)}`);
        console.log(`  - Is 503: ${is503}, Is Infrastructure 500: ${isInfra500}`);
        console.log(`  - Job age: ${jobAgeMinutes.toFixed(1)} min (max: ${MAX_TRANSIENT_RETRY_MINUTES} min)`);
        console.log(`  - Action: ${isTransientError ? (jobAgeMinutes < MAX_TRANSIENT_RETRY_MINUTES ? 'RETRY' : 'FAIL (timeout)') : 'FAIL (app error)'}`);
        
        if (isTransientError && jobAgeMinutes < MAX_TRANSIENT_RETRY_MINUTES) {
          // =====================================================================
          // TRANSIENT ERROR HANDLING: 503 or Infrastructure 500
          // Cloud Run scaling/cold-start - release back to pending with retry delay
          // =====================================================================
          const backoffSeconds = getJitteredTransientRetryDelay();
          const nextRetryAt = new Date(Date.now() + backoffSeconds * 1000).toISOString();
          
          await supabaseAdmin
            .from('render_queue')
            .update({ 
              status: 'pending',
              claimed_at: null,
              // DO NOT increment attempts - transient errors are not job failures
              last_error: result.error?.substring(0, 500), // Truncate HTML errors
              next_retry_at: nextRetryAt
            })
            .eq('id', entry.id);
          
          results.retried++;
          const errorType = is503 ? '503 Busy' : 'Infrastructure 500';
          console.log(`[Queue Processor] ⟳ ${errorType} - retry ${entry.output_id} in ${backoffSeconds.toFixed(1)}s (job age: ${jobAgeMinutes.toFixed(1)} min)`);
          
        } else if (isTransientError) {
          // =====================================================================
          // TRANSIENT ERROR TIMEOUT: Exceeded 30-minute retry window
          // Mark as failed with clear error message about persistence
          // =====================================================================
          const errorMessage = `Infrastructure error persisted for ${jobAgeMinutes.toFixed(0)} minutes - exceeded ${MAX_TRANSIENT_RETRY_MINUTES} min retry window. Original: ${result.error?.substring(0, 200)}`;
          
          await supabaseAdmin
            .from('render_queue')
            .update({ 
              status: 'failed',
              completed_at: new Date().toISOString(),
              last_error: errorMessage
            })
            .eq('id', entry.id);
          
          await supabaseAdmin
            .from('outputs')
            .update({ status: 'failed', error_message: errorMessage })
            .eq('id', entry.output_id);
          
          results.failed++;
          console.error(`[Queue Processor] ✗ ${entry.output_id} failed - infrastructure errors exceeded ${MAX_TRANSIENT_RETRY_MINUTES} min retry window`);
          
        } else {
          // =====================================================================
          // APPLICATION ERROR: Genuine job failure (not transient)
          // Mark as failed immediately
          // =====================================================================
          const newAttemptCount = entry.attempts + 1;
          
          await supabaseAdmin
            .from('render_queue')
            .update({ 
              status: 'failed',
              completed_at: new Date().toISOString(),
              attempts: newAttemptCount,
              last_error: result.error
            })
            .eq('id', entry.id);
          
          await supabaseAdmin
            .from('outputs')
            .update({ status: 'failed', error_message: result.error })
            .eq('id', entry.output_id);
          
          results.failed++;
          console.error(`[Queue Processor] ✗ Application error ${entry.output_id}: ${result.error}`);
        }
      }
    }

    const duration = Date.now() - startTime;
    console.log(`[Queue Processor] Complete: ${results.submitted} submitted (${results.submittedViaDispatcher} dispatcher, ${results.submittedViaDirect} direct, ${results.dispatcherFallbacks} fallbacks), ${results.failed} failed, ${results.retried} retried, ${results.skipped} skipped (${duration}ms)`);

    return new Response(JSON.stringify({ 
      success: true,
      ...results,
      duration_ms: duration
    }), {
      status: 200,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });

  } catch (error) {
    const errorMsg = error instanceof Error ? error.message : 'Unknown error';
    console.error('[Queue Processor] Fatal error:', errorMsg);
    
    return new Response(JSON.stringify({ 
      error: errorMsg,
      ...results,
      duration_ms: Date.now() - startTime
    }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });
  }
});
