/// <reference types="https://esm.sh/@supabase/functions-js/src/edge-runtime.d.ts" />
import { createClient, SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2.39.3";
import { checkRenderStatus } from "../_shared/shotstackClient.ts";
import { isKillSwitchActive } from "../_shared/killSwitch.ts";
import { buildGoldenBriefFromExpertMode } from "../_shared/goldenBrief.ts";

/**
 * REAPER EDGE FUNCTION - SAFETY NET RECOVERY
 * 
 * ============================================================================
 * HYBRID EVENT-DRIVEN ARCHITECTURE
 * ============================================================================
 * 
 * This reaper now runs as a SAFETY NET (every 30-60 minutes) rather than
 * the primary recovery mechanism. Most recovery is handled by:
 * 
 * 1. pipeline-events edge function (triggered by DB triggers via pg_net)
 *    - clip_analyzed → check Stage 2 immediately
 *    - output_completed → finalize job immediately
 * 
 * 2. This reaper catches edge cases that slip through:
 *    - pg_net failures (HTTP errors, timeouts)
 *    - Clips stuck before analysis completes
 *    - Legacy stuck states
 *    - Stuck renders (compositor died)
 *    - Orphaned clips (project deleted)
 * 
 * RECOVERY PATHS:
 * 1. Stale 'queued' clips (never claimed by worker)
 * 2. Cooldown-expired clips (rate-limited, ready for retry)
 * 3. Stale 'analyzing' clips with STALE heartbeat (worker died)
 * 4. Legacy stuck clips: 'analyzing' with NULL heartbeat
 * 5. Stuck renders (compositor heartbeat stale)
 * 6. Stage continuation (Stage 2/3 not triggered)
 * 
 * COST SAVINGS:
 * - Previous: ~$10-20/month (runs every 2-3 min)
 * - Current:  ~$3-5/month (runs every 30-60 min as safety net)
 * 
 * Security: Uses x-reaper-secret header for authentication (not JWT)
 */

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-reaper-secret',
};

// Deploy version for logging - helps trace which version is running in production
const DEPLOY_VERSION = Deno.env.get('DENO_DEPLOYMENT_ID') || 'local-dev';

// RELAXED THRESHOLDS - Event-driven handles fast recovery, reaper is safety net
// These can be longer since pipeline-events handles immediate transitions
const STALE_THRESHOLDS = {
  queued: 10 * 60 * 1000,      // 10 minutes queued without being claimed (safety net)
  analyzing: 5 * 60 * 1000,    // 5 minutes without heartbeat while analyzing
  legacyStuck: 10 * 60 * 1000, // 10 minutes for legacy stuck clips with NULL fields
};

const MAX_ATTEMPTS = 3;
const BATCH_SIZE = 100;

// Helper to trigger Cloud Run with exponential backoff retry
async function triggerCloudRun(
  cloudRunUrl: string, 
  analyzerToken: string, 
  clipId: string, 
  projectId: string, 
  gcsUri: string
): Promise<boolean> {
  const MAX_RETRIES = 2;
  const BASE_TIMEOUT_MS = 30000; // 30s base timeout (increased for cold starts)
  
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    try {
      const controller = new AbortController();
      const timeoutMs = BASE_TIMEOUT_MS * (attempt + 1); // 30s, 60s, 90s
      const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
      
      const response = await fetch(cloudRunUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${analyzerToken}`
        },
        body: JSON.stringify({ clipId, projectId, gcsUri }),
        signal: controller.signal
      });
      
      clearTimeout(timeoutId);
      
      if (response.ok) {
        if (attempt > 0) {
          console.log(`[Reaper] Successfully triggered ${clipId} on attempt ${attempt + 1}`);
        }
        return true;
      }
      
      // Non-retryable error
      const errorText = await response.text().catch(() => 'Unknown error');
      console.error(`[Reaper] Trigger ${clipId} failed with ${response.status}: ${errorText}`);
      return false;
    } catch (e) {
      const errorMsg = e instanceof Error ? e.message : String(e);
      const isTimeout = e instanceof Error && e.name === 'AbortError';
      
      if (attempt < MAX_RETRIES) {
        const backoffMs = Math.min(1000 * Math.pow(2, attempt), 5000); // 1s, 2s backoff
        console.log(`[Reaper] Trigger ${clipId} attempt ${attempt + 1} failed (${isTimeout ? 'timeout' : errorMsg}), retrying in ${backoffMs}ms...`);
        await new Promise(r => setTimeout(r, backoffMs));
      } else {
        console.error(`[Reaper] Failed to trigger ${clipId} after ${MAX_RETRIES + 1} attempts: ${errorMsg}`);
        return false;
      }
    }
  }
  
  return false;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  const REAPER_SECRET = Deno.env.get('REAPER_SECRET');
  const CLOUD_RUN_ANALYZER_URL = Deno.env.get('CLOUD_RUN_ANALYZER_URL');
  const ANALYZER_SECRET_TOKEN = Deno.env.get('ANALYZER_SECRET_TOKEN');
  const INTERNAL_SERVICE_TOKEN = Deno.env.get('INTERNAL_SERVICE_TOKEN');
  const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
  const supabaseServiceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;

  // SECURE INVOCATION: Verify secret header
  const reaperSecret = req.headers.get('x-reaper-secret');
  if (!REAPER_SECRET || reaperSecret !== REAPER_SECRET) {
    console.warn('[Reaper] Unauthorized invocation attempt');
    return new Response(JSON.stringify({ error: 'Unauthorized' }), { 
      status: 401, 
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });
  }

  console.log(`[Reaper] [Deploy:${DEPLOY_VERSION}] Starting aggressive reaper run...`);
  
  // Use 'any' to avoid strict type issues with Supabase client
  const supabaseAdmin: SupabaseClient<any> = createClient(supabaseUrl, supabaseServiceKey);
  
  const now = Date.now();
  const nowIso = new Date().toISOString();
  const results = { 
    queuedStale: 0, 
    analyzingStale: 0,
    analyzingNullHeartbeat: 0, // Track legacy stuck clips
    cooldownExpired: 0,
    requeued: 0, 
    terminalErrors: 0,
    retriggered: 0,
    skippedCancelled: 0,
    skippedOrphaned: 0,
    jobsUpdated: 0,
    stuckRendersChecked: 0,
    stuckRendersRecovered: 0,
    stage2Triggered: 0, // NEW: Track Stage 2 auto-continuations
    stage3Triggered: 0, // NEW: Track Stage 3 auto-continuations
    autoProcessFinalized: 0, // FIX B: Track finalized auto_process jobs
    analyzedReconciled: 0 // FIX 3: Clips with analysis data but stuck in analyzing status
  };

  // Track project IDs that had clips processed (for job updates)
  const affectedProjectIds = new Set<string>();

  // Helper: Check if project exists
  async function projectExists(projectId: string): Promise<boolean> {
    const { data } = await supabaseAdmin
      .from('projects')
      .select('id')
      .eq('id', projectId)
      .maybeSingle();
    return !!data;
  }

  // Helper: Mark clip as orphaned/cancelled
  async function markClipOrphaned(clipId: string): Promise<void> {
    await supabaseAdmin
      .from('clips')
      .update({ 
        status: 'cancelled',
        cancelled_at: nowIso,
        error_message: 'Project deleted',
        queued_at: null,
        processing_started_at: null,
        processing_heartbeat_at: null,
        processing_worker_id: null,
        next_retry_at: null
      })
      .eq('id', clipId);
  }

  // Helper: Reset clip and optionally re-trigger
  async function resetAndRetrigger(
    clip: { id: string; project_id: string; gcs_uri: string | null; processing_attempt: number | null },
    reason: string
  ): Promise<void> {
    const attempt = clip.processing_attempt || 0;
    
    if (attempt >= MAX_ATTEMPTS) {
      await supabaseAdmin
        .from('clips')
        .update({
          status: 'error',
          error_message: `Failed after ${attempt} attempts. ${reason}`,
          queued_at: null,
          processing_started_at: null,
          processing_heartbeat_at: null,
          processing_worker_id: null,
          next_retry_at: null
        })
        .eq('id', clip.id);
      results.terminalErrors++;
      console.log(`[Reaper] Clip ${clip.id} → terminal error (${attempt} attempts) - ${reason}`);
    } else {
      await supabaseAdmin
        .from('clips')
        .update({ 
          status: 'queued',
          queued_at: nowIso,
          processing_started_at: null,
          processing_heartbeat_at: null,
          processing_worker_id: null,
          next_retry_at: null,
          error_message: null
        })
        .eq('id', clip.id);
      results.requeued++;
      
      if (CLOUD_RUN_ANALYZER_URL && ANALYZER_SECRET_TOKEN && clip.gcs_uri) {
        // Check kill switch before re-triggering
        const killSwitch = await isKillSwitchActive(supabaseAdmin, 'kill_new_analysis');
        if (killSwitch.isActive) {
          console.log(`[Reaper] kill_new_analysis is ON - skipping re-trigger for clip ${clip.id}`);
        } else {
          const success = await triggerCloudRun(CLOUD_RUN_ANALYZER_URL, ANALYZER_SECRET_TOKEN, clip.id, clip.project_id, clip.gcs_uri);
          if (success) {
            results.retriggered++;
            console.log(`[Reaper] Re-triggered Cloud Run for clip ${clip.id}`);
          }
        }
      }
    }
  }

  try {
    // =========================================================================
    // PATH 1: Stale queued clips WITHOUT cooldown
    // =========================================================================
    const queuedThreshold = new Date(now - STALE_THRESHOLDS.queued).toISOString();
    console.log(`[Reaper] PATH 1: Looking for queued clips older than ${queuedThreshold}`);
    
    const { data: staleQueued, error: queuedError } = await supabaseAdmin
      .from('clips')
      .select('id, processing_attempt, queued_at, project_id, gcs_uri, cancelled_at, next_retry_at')
      .eq('status', 'queued')
      .is('cancelled_at', null)
      .is('next_retry_at', null)
      .lt('queued_at', queuedThreshold)
      .limit(BATCH_SIZE);

    if (queuedError) {
      console.error('[Reaper] Error querying stale queued clips:', queuedError);
    } else {
      console.log(`[Reaper] PATH 1: Found ${staleQueued?.length || 0} stale queued clips`);
    }

    for (const clip of staleQueued || []) {
      if (clip.cancelled_at) {
        results.skippedCancelled++;
        continue;
      }

      if (!await projectExists(clip.project_id)) {
        await markClipOrphaned(clip.id);
        results.skippedOrphaned++;
        continue;
      }

      results.queuedStale++;
      affectedProjectIds.add(clip.project_id);
      console.log(`[Reaper] PATH 1: Stale queued clip ${clip.id}, attempt=${clip.processing_attempt || 0}`);
      
      await resetAndRetrigger(clip, 'Never claimed by worker - Cloud Run may be overloaded');
    }

    // =========================================================================
    // PATH 2: Cooldown-expired clips
    // =========================================================================
    console.log(`[Reaper] PATH 2: Looking for cooldown-expired clips`);
    
    const { data: cooldownExpired, error: cooldownError } = await supabaseAdmin
      .from('clips')
      .select('id, processing_attempt, queued_at, project_id, gcs_uri, cancelled_at, next_retry_at')
      .eq('status', 'queued')
      .is('cancelled_at', null)
      .not('next_retry_at', 'is', null)
      .lte('next_retry_at', nowIso)
      .limit(BATCH_SIZE);

    if (cooldownError) {
      console.error('[Reaper] Error querying cooldown-expired clips:', cooldownError);
    } else {
      console.log(`[Reaper] PATH 2: Found ${cooldownExpired?.length || 0} cooldown-expired clips`);
    }

    for (const clip of cooldownExpired || []) {
      if (clip.cancelled_at) {
        results.skippedCancelled++;
        continue;
      }

      if (!await projectExists(clip.project_id)) {
        await markClipOrphaned(clip.id);
        results.skippedOrphaned++;
        continue;
      }

      results.cooldownExpired++;
      affectedProjectIds.add(clip.project_id);
      console.log(`[Reaper] PATH 2: Cooldown expired for clip ${clip.id}, attempt=${clip.processing_attempt || 0}`);
      
      await resetAndRetrigger(clip, 'Exhausted retries after rate limiting');
    }

    // =========================================================================
    // PATH 3: Clips stuck in 'analyzing' with STALE heartbeat (non-null but old)
    // =========================================================================
    const analyzingThreshold = new Date(now - STALE_THRESHOLDS.analyzing).toISOString();
    console.log(`[Reaper] PATH 3: Looking for analyzing clips with heartbeat older than ${analyzingThreshold}`);
    
    const { data: staleAnalyzing, error: analyzingError } = await supabaseAdmin
      .from('clips')
      .select('id, processing_attempt, processing_heartbeat_at, processing_started_at, project_id, gcs_uri, cancelled_at')
      .eq('status', 'analyzing')
      .is('cancelled_at', null)
      .not('processing_heartbeat_at', 'is', null) // Has a heartbeat (not null)
      .lt('processing_heartbeat_at', analyzingThreshold) // But it's stale
      .limit(BATCH_SIZE);

    if (analyzingError) {
      console.error('[Reaper] Error querying stale analyzing clips:', analyzingError);
    } else {
      console.log(`[Reaper] PATH 3: Found ${staleAnalyzing?.length || 0} analyzing clips with stale heartbeat`);
    }

    for (const clip of staleAnalyzing || []) {
      if (clip.cancelled_at) {
        results.skippedCancelled++;
        continue;
      }

      if (!await projectExists(clip.project_id)) {
        await markClipOrphaned(clip.id);
        results.skippedOrphaned++;
        continue;
      }

      results.analyzingStale++;
      affectedProjectIds.add(clip.project_id);
      console.log(`[Reaper] PATH 3: Stale heartbeat clip ${clip.id}, last heartbeat=${clip.processing_heartbeat_at}, attempt=${clip.processing_attempt || 0}`);
      
      await resetAndRetrigger(clip, 'Worker crashed or timed out - stale heartbeat');
    }

    // =========================================================================
    // PATH 4 (CRITICAL FIX): Clips stuck in 'analyzing' with NULL heartbeat
    // These are legacy stuck clips that never had processing fields properly set
    // =========================================================================
    const legacyThreshold = new Date(now - STALE_THRESHOLDS.legacyStuck).toISOString();
    console.log(`[Reaper] PATH 4: Looking for analyzing clips with NULL heartbeat`);
    
    const { data: nullHeartbeatClips, error: nullHeartbeatError } = await supabaseAdmin
      .from('clips')
      .select('id, processing_attempt, processing_heartbeat_at, processing_started_at, created_at, project_id, gcs_uri, cancelled_at')
      .eq('status', 'analyzing')
      .is('cancelled_at', null)
      .is('processing_heartbeat_at', null) // NULL heartbeat - never properly set
      .limit(BATCH_SIZE);

    if (nullHeartbeatError) {
      console.error('[Reaper] Error querying NULL heartbeat clips:', nullHeartbeatError);
    } else {
      console.log(`[Reaper] PATH 4: Found ${nullHeartbeatClips?.length || 0} analyzing clips with NULL heartbeat`);
    }

    for (const clip of nullHeartbeatClips || []) {
      if (clip.cancelled_at) {
        results.skippedCancelled++;
        continue;
      }

      // Check if clip has been in analyzing state long enough to be considered stuck
      // Use processing_started_at if available, otherwise use created_at
      const clipStartTime = clip.processing_started_at || clip.created_at;
      const clipAge = now - new Date(clipStartTime).getTime();
      
      if (clipAge < STALE_THRESHOLDS.legacyStuck) {
        // Clip is relatively new, might still be legitimately processing
        console.log(`[Reaper] PATH 4: Skipping clip ${clip.id} - only ${Math.round(clipAge/1000)}s old, waiting for ${STALE_THRESHOLDS.legacyStuck/1000}s threshold`);
        continue;
      }

      if (!await projectExists(clip.project_id)) {
        await markClipOrphaned(clip.id);
        results.skippedOrphaned++;
        continue;
      }

      results.analyzingNullHeartbeat++;
      affectedProjectIds.add(clip.project_id);
      console.log(`[Reaper] PATH 4: NULL heartbeat stuck clip ${clip.id}, processing_started=${clip.processing_started_at}, created=${clip.created_at}, age=${Math.round(clipAge/1000)}s, attempt=${clip.processing_attempt || 0}`);
      
      await resetAndRetrigger(clip, 'Legacy stuck clip - NULL heartbeat (worker never set processing fields)');
    }

    // =========================================================================
    // PATH 5 (NEW): Reconcile clips where analysis exists but status stuck in 'analyzing'
    // This catches cases where Cloud Run completed analysis but DB status update flaked
    // =========================================================================
    const RECONCILE_HEARTBEAT_THRESHOLD_MS = 3 * 60 * 1000; // 3 minutes
    const reconcileHeartbeatThreshold = new Date(now - RECONCILE_HEARTBEAT_THRESHOLD_MS).toISOString();
    console.log(`[Reaper] PATH 5: Looking for analyzing clips with existing analysis data`);

    // Find clips in 'analyzing' status that have clip_analysis records
    const { data: stuckWithAnalysis, error: reconcileError } = await supabaseAdmin
      .from('clips')
      .select(`
        id, 
        project_id, 
        processing_heartbeat_at,
        processing_started_at,
        processing_worker_id,
        clip_analysis!inner(id)
      `)
      .eq('status', 'analyzing')
      .is('cancelled_at', null)
      .or(`processing_heartbeat_at.is.null,processing_heartbeat_at.lt.${reconcileHeartbeatThreshold}`)
      .limit(BATCH_SIZE);

    if (reconcileError) {
      console.error('[Reaper] PATH 5: Error querying stuck-with-analysis clips:', reconcileError);
    } else {
      console.log(`[Reaper] PATH 5: Found ${stuckWithAnalysis?.length || 0} analyzing clips with existing analysis`);
    }

    for (const clip of stuckWithAnalysis || []) {
      // Set status to analyzed and clear processing fields
      const { error: updateError } = await supabaseAdmin
        .from('clips')
        .update({
          status: 'analyzed',
          error_message: null,
          queued_at: null,
          processing_started_at: null,
          processing_heartbeat_at: null,
          processing_worker_id: null
        })
        .eq('id', clip.id);

      if (updateError) {
        console.error(`[Reaper] PATH 5: Failed to reconcile clip ${clip.id}:`, updateError.message);
        continue;
      }

      results.analyzedReconciled++;
      affectedProjectIds.add(clip.project_id);
      console.log(`[Reaper] PATH 5: Reconciled analyzed clip ${clip.id} stuck in analyzing (had clip_analysis but status was wrong)`);
    }

    // =========================================================================
    // Update stale Stage 1 jobs
    // =========================================================================
    console.log(`[Reaper] Checking stage1 jobs...`);
    
    const { data: runningJobs } = await supabaseAdmin
      .from('jobs')
      .select('id, project_id, updated_at, created_at')
      .eq('type', 'stage1')
      .eq('status', 'running');

    console.log(`[Reaper] Found ${runningJobs?.length || 0} running stage1 jobs`);

    for (const job of runningJobs || []) {
      if (!await projectExists(job.project_id)) {
        await supabaseAdmin
          .from('jobs')
          .update({ 
            status: 'failed',
            error: 'Project deleted',
            updated_at: nowIso
          })
          .eq('id', job.id);
        results.jobsUpdated++;
        console.log(`[Reaper] Marked orphaned job ${job.id} as failed`);
        continue;
      }

      // Check for active clips (queued/analyzing) - includes those with cooldowns
      const { data: activeClips } = await supabaseAdmin
        .from('clips')
        .select('id, status, next_retry_at, processing_heartbeat_at')
        .eq('project_id', job.project_id)
        .is('cancelled_at', null)
        .in('status', ['queued', 'analyzing']);

      // Count clips in cooldown (still queued but waiting for retry)
      const { data: cooldownClips } = await supabaseAdmin
        .from('clips')
        .select('id')
        .eq('project_id', job.project_id)
        .is('cancelled_at', null)
        .eq('status', 'queued')
        .not('next_retry_at', 'is', null)
        .gt('next_retry_at', nowIso);

      const activeCount = activeClips?.length || 0;
      const cooldownCount = cooldownClips?.length || 0;

      console.log(`[Reaper] Job ${job.id}: activeClips=${activeCount}, cooldownClips=${cooldownCount}`);

      // Check if there are stuck analyzing clips with NULL heartbeat
      const stuckAnalyzingCount = activeClips?.filter((c: any) => 
        c.status === 'analyzing' && c.processing_heartbeat_at === null
      ).length || 0;

      if (stuckAnalyzingCount > 0) {
        console.log(`[Reaper] Job ${job.id} has ${stuckAnalyzingCount} stuck analyzing clips with NULL heartbeat`);
      }

      // Only complete job if NO active clips AND NO cooldown clips
      if (activeCount === 0 && cooldownCount === 0) {
        const jobAge = now - new Date(job.updated_at || job.created_at).getTime();
        console.log(`[Reaper] Job ${job.id} has no active clips, age=${Math.round(jobAge/1000)}s`);
        
        if (jobAge > 2 * 60 * 1000) { // 2 minutes with no active clips
          const { count: errorCount } = await supabaseAdmin
            .from('clips')
            .select('id', { count: 'exact', head: true })
            .eq('project_id', job.project_id)
            .is('cancelled_at', null)
            .eq('status', 'error');

          const { count: totalCount } = await supabaseAdmin
            .from('clips')
            .select('id', { count: 'exact', head: true })
            .eq('project_id', job.project_id)
            .is('cancelled_at', null);

          const finalStatus = errorCount === totalCount ? 'failed' : 'complete';
          
          await supabaseAdmin
            .from('jobs')
            .update({ 
              status: finalStatus,
              error: errorCount && errorCount > 0 ? `${errorCount} clips failed` : null,
              updated_at: nowIso
            })
            .eq('id', job.id);
            
          results.jobsUpdated++;
          console.log(`[Reaper] Marked stale job ${job.id} as ${finalStatus} (errorCount=${errorCount}, totalCount=${totalCount})`);
        }
      } else {
        // Update job heartbeat if there are still active/cooldown clips
        await supabaseAdmin
          .from('jobs')
          .update({ updated_at: nowIso })
          .eq('id', job.id);
      }
    }

    // =========================================================================
    // QUEUE-BASED RECOVERY: Check render_queue for stuck/failed entries
    // This replaces the old auto_process recovery logic
    // =========================================================================
    console.log(`[Reaper] Checking render_queue for stuck entries...`);
    
    const QUEUE_STALE_THRESHOLD_MS = 2 * 60 * 1000; // 2 minutes for processing entries (aggressive - let stuck render detection handle the rest)
    const queueStaleThreshold = new Date(now - QUEUE_STALE_THRESHOLD_MS).toISOString();
    
    // Find queue entries stuck in 'processing' status
    const { data: stuckQueueEntries, error: queueError } = await supabaseAdmin
      .from('render_queue')
      .select('id, output_id, edit_plan_id, project_id, user_id, job_id, attempts, max_attempts, started_at')
      .eq('status', 'processing')
      .lt('started_at', queueStaleThreshold)
      .limit(BATCH_SIZE);
    
    if (queueError) {
      console.error('[Reaper] Error querying stuck queue entries:', queueError);
    } else {
      console.log(`[Reaper] Found ${stuckQueueEntries?.length || 0} stuck queue entries`);
    }
    
    for (const entry of stuckQueueEntries || []) {
      // CRITICAL: Check if output is cancelled before attempting recovery
      const { data: outputData } = await supabaseAdmin
        .from('outputs')
        .select('id, status')
        .eq('id', entry.output_id)
        .single();
      
      if (outputData?.status === 'cancelled') {
        console.log(`[Reaper] Skipping cancelled output ${entry.output_id}`);
        // Ensure queue entry is also marked as failed
        await supabaseAdmin
          .from('render_queue')
          .update({
            status: 'failed',
            last_error: 'Cancelled by user',
            completed_at: nowIso
          })
          .eq('id', entry.id);
        continue;
      }
      
      // Check if the auto_process job was cancelled
      if (entry.job_id) {
        const { data: jobData } = await supabaseAdmin
          .from('jobs')
          .select('id, status')
          .eq('id', entry.job_id)
          .single();
        
        if (jobData?.status === 'cancelled') {
          console.log(`[Reaper] Skipping queue entry ${entry.id} - job ${entry.job_id} was cancelled`);
          await supabaseAdmin
            .from('render_queue')
            .update({
              status: 'failed',
              last_error: 'Parent job cancelled',
              completed_at: nowIso
            })
            .eq('id', entry.id);
          continue;
        }
      }
      
      const attempts = entry.attempts || 0;
      const maxAttempts = entry.max_attempts || 3;
      
      if (attempts >= maxAttempts) {
        // Max attempts reached - mark as failed
        await supabaseAdmin
          .from('render_queue')
          .update({
            status: 'failed',
            last_error: `Max attempts (${maxAttempts}) exceeded`,
            completed_at: nowIso
          })
          .eq('id', entry.id);
        
        // Also mark output as failed
        await supabaseAdmin
          .from('outputs')
          .update({
            status: 'failed',
            error_message: `Render failed after ${maxAttempts} attempts`
          })
          .eq('id', entry.output_id);
        
        console.log(`[Reaper] Queue entry ${entry.id} failed after ${maxAttempts} attempts`);
      } else {
        // Reset to pending for retry
        await supabaseAdmin
          .from('render_queue')
          .update({
            status: 'pending',
            started_at: null,
            claimed_at: null,
            last_error: 'Reset by reaper - previous attempt timed out'
          })
          .eq('id', entry.id);
        
        // Reset output to queued
        await supabaseAdmin
          .from('outputs')
          .update({
            status: 'queued',
            error_message: null
          })
          .eq('id', entry.output_id);
        
        console.log(`[Reaper] Reset stuck queue entry ${entry.id} to pending (attempt ${attempts + 1}/${maxAttempts})`);
      }
    }

    // =========================================================================
    // Update stale auto_process jobs (running) - RESPECTS QUEUE ARCHITECTURE
    // Now just monitors job completion based on queue status
    // =========================================================================
    console.log(`[Reaper] Checking auto_process jobs...`);
    
    const { data: autoProcessJobs } = await supabaseAdmin
      .from('jobs')
      .select('id, project_id, updated_at, created_at')
      .eq('type', 'auto_process')
      .eq('status', 'running');

    console.log(`[Reaper] Found ${autoProcessJobs?.length || 0} running auto_process jobs`);

    for (const job of autoProcessJobs || []) {
      const jobAge = now - new Date(job.updated_at || job.created_at).getTime();
      
      // Auto-process jobs should complete quickly now (just queues renders)
      // Give 30 minutes total for generous timeout
      if (jobAge > 30 * 60 * 1000) {
        await supabaseAdmin
          .from('jobs')
          .update({ 
            status: 'failed',
            error: 'Auto-process timed out (no heartbeat for 30+ minutes)',
            updated_at: nowIso
          })
          .eq('id', job.id);
        results.jobsUpdated++;
        console.log(`[Reaper] Marked stale auto_process job ${job.id} as failed (age=${Math.round(jobAge/1000)}s)`);
      }
    }

    // =========================================================================
    // LEGACY: Check for failed auto_process jobs that need queue entries created
    // This handles edge cases where auto_process failed before queuing renders
    // =========================================================================
    console.log(`[Reaper] Checking for resumable auto_process pipelines...`);
    
    const internalAuthToken = INTERNAL_SERVICE_TOKEN || supabaseServiceKey;
    console.log(`[Reaper] Using ${INTERNAL_SERVICE_TOKEN ? 'INTERNAL_SERVICE_TOKEN' : 'supabaseServiceKey'} for internal auth`);
    
    // Find auto_process jobs that failed recently but might be resumable
    const { data: failedAutoJobs } = await supabaseAdmin
      .from('jobs')
      .select('id, project_id, error, updated_at, created_at')
      .eq('type', 'auto_process')
      .eq('status', 'failed')
      .gt('updated_at', new Date(now - 60 * 60 * 1000).toISOString()); // Last hour only

    console.log(`[Reaper] Found ${failedAutoJobs?.length || 0} recently failed auto_process jobs to check`);

    for (const failedJob of failedAutoJobs || []) {
      // CRITICAL: Never resurrect user-cancelled jobs
      if (failedJob.error && failedJob.error.toLowerCase().includes('cancelled')) {
        console.log(`[Reaper] Skipping job ${failedJob.id} - was cancelled by user`);
        continue;
      }
      
      // Only resume if failed due to edge function timeout
      const isResumableError = failedJob.error && (
        failedJob.error.includes('shutdown') || 
        failedJob.error.includes('wall_clock') ||
        failedJob.error.includes('timed out')
      );
      
      if (!isResumableError) {
        continue;
      }

      // CRITICAL: Check if there's already a RUNNING auto_process job for this project
      const { data: runningJobs } = await supabaseAdmin
        .from('jobs')
        .select('id')
        .eq('project_id', failedJob.project_id)
        .eq('type', 'auto_process')
        .eq('status', 'running');
      
      if (runningJobs && runningJobs.length > 0) {
        console.log(`[Reaper] Skipping failed job ${failedJob.id} - project ${failedJob.project_id} has running auto_process job`);
        continue;
      }

      // Check if project still exists
      if (!await projectExists(failedJob.project_id)) {
        console.log(`[Reaper] Skipping job ${failedJob.id} - project deleted`);
        continue;
      }

      // Check if ALL edit_plans from THIS job have queue entries
      // Only look at plans created AFTER this job started
      const { data: existingPlans } = await supabaseAdmin
        .from('edit_plans')
        .select('id')
        .eq('project_id', failedJob.project_id)
        .gte('created_at', failedJob.created_at); // Only plans from THIS job run

      if (!existingPlans || existingPlans.length === 0) {
        console.log(`[Reaper] Skipping job ${failedJob.id} - no edit plans from this run`);
        continue;
      }

      // Check which plans have queue entries
      const { data: existingQueueEntries } = await supabaseAdmin
        .from('render_queue')
        .select('edit_plan_id, status')
        .in('edit_plan_id', existingPlans.map((p: { id: string }) => p.id));

      const plansWithQueue = new Set(existingQueueEntries?.map((e: { edit_plan_id: string }) => e.edit_plan_id) || []);
      const plansNeedingQueue = existingPlans.filter((p: { id: string }) => !plansWithQueue.has(p.id));

      if (plansNeedingQueue.length === 0) {
        console.log(`[Reaper] Job ${failedJob.id} - all ${existingPlans.length} plans have queue entries`);
        continue;
      }

      console.log(`[Reaper] Job ${failedJob.id} - ${plansNeedingQueue.length}/${existingPlans.length} plans need queue entries`);

      // Get project user_id
      const { data: projectData } = await supabaseAdmin
        .from('projects')
        .select('user_id')
        .eq('id', failedJob.project_id)
        .single();

      if (!projectData) {
        console.error(`[Reaper] Failed to get project user_id for ${failedJob.project_id}`);
        continue;
      }

      // Create queue entries for missing plans (via render-video for idempotency)
      let successfulQueues = 0;
      for (const plan of plansNeedingQueue) {
        try {
          const response = await fetch(`${supabaseUrl}/functions/v1/render-video`, {
            method: 'POST',
            headers: {
              'Authorization': `Bearer ${internalAuthToken}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ 
              editPlanId: plan.id,
              userId: projectData.user_id,
              projectId: failedJob.project_id,
              jobId: failedJob.id
            }),
          });
          
          if (response.ok || response.status === 202) {
            successfulQueues++;
            console.log(`[Reaper] Created queue entry for plan ${plan.id}`);
          }
        } catch (e) {
          console.error(`[Reaper] Failed to queue plan ${plan.id}:`, e);
        }
      }

      if (successfulQueues > 0) {
        // Mark job as complete since renders are now queued
        await supabaseAdmin
          .from('jobs')
          .update({ 
            status: 'complete',
            error: `Recovered by reaper: ${successfulQueues} renders queued`,
            updated_at: nowIso
          })
          .eq('id', failedJob.id);
        results.jobsUpdated++;
        console.log(`[Reaper] Recovered job ${failedJob.id} - ${successfulQueues} renders queued`);
      }
    }

    // =========================================================================
    // STAGE 2 AUTO-CONTINUATION: Detect when Stage 1 is complete but Stage 2
    // hasn't been triggered (edge function timed out before reaching Stage 2)
    // =========================================================================
    console.log(`[Reaper] Checking for projects needing Stage 2 continuation...`);
    
    // Find auto_process jobs from last 2 hours (running or failed due to timeout)
    const stage2Window = new Date(now - 2 * 60 * 60 * 1000).toISOString();
    const { data: autoProcessJobsForStage2 } = await supabaseAdmin
      .from('jobs')
      .select('id, project_id, status, created_at, updated_at, error')
      .eq('type', 'auto_process')
      .gt('created_at', stage2Window)
      .in('status', ['running', 'failed']);
    
    console.log(`[Reaper] Found ${autoProcessJobsForStage2?.length || 0} recent auto_process jobs to check for Stage 2 continuation`);
    
    for (const apJob of autoProcessJobsForStage2 || []) {
      // CRITICAL: Never continue user-cancelled jobs
      if (apJob.error && apJob.error.toLowerCase().includes('cancelled')) {
        console.log(`[Reaper] Skipping job ${apJob.id} for Stage 2 - was cancelled by user`);
        continue;
      }
      
      // ENTERPRISE FIX: Use intent-based recovery, not error-based filtering
      // We care about PROJECT STATE (are all clips analyzed?), not WHY the job failed.
      // This handles code cache issues, unexpected errors, and new error messages gracefully.
      // The only jobs we skip are user-cancelled (handled above) - everything else is checked.
      if (apJob.status === 'failed') {
        console.log(`[Reaper] Job ${apJob.id} failed with: ${apJob.error || 'no error message'} - checking project state for Stage 2 continuation`);
      }
      
      // Check if there's already a Stage 2 job running for this project
      const { data: runningStage2Jobs } = await supabaseAdmin
        .from('jobs')
        .select('id')
        .eq('project_id', apJob.project_id)
        .eq('type', 'stage2')
        .eq('status', 'running');
      
      if (runningStage2Jobs && runningStage2Jobs.length > 0) {
        console.log(`[Reaper] Skipping project ${apJob.project_id} - Stage 2 already running`);
        continue;
      }
      
      // Check if edit_plans already exist from this auto_process run
      const { data: existingPlans } = await supabaseAdmin
        .from('edit_plans')
        .select('id')
        .eq('project_id', apJob.project_id)
        .gte('created_at', apJob.created_at);
      
      if (existingPlans && existingPlans.length > 0) {
        console.log(`[Reaper] Skipping project ${apJob.project_id} - ${existingPlans.length} edit plans already exist`);
        continue;
      }
      
      // Check if all clips are analyzed
      const { data: projectClips } = await supabaseAdmin
        .from('clips')
        .select('id, status')
        .eq('project_id', apJob.project_id)
        .is('cancelled_at', null);
      
      if (!projectClips || projectClips.length === 0) {
        console.log(`[Reaper] Skipping project ${apJob.project_id} - no clips`);
        continue;
      }
      
      const analyzedClips = projectClips.filter((c: { status: string }) => c.status === 'analyzed');
      const inProgressClips = projectClips.filter((c: { status: string }) => 
        c.status === 'analyzing' || c.status === 'queued' || c.status === 'uploaded'
      );
      
      if (inProgressClips.length > 0) {
        console.log(`[Reaper] Skipping project ${apJob.project_id} - ${inProgressClips.length} clips still in progress`);
        continue;
      }
      
      if (analyzedClips.length === 0) {
        console.log(`[Reaper] Skipping project ${apJob.project_id} - no analyzed clips`);
        continue;
      }
      
      // All clips analyzed, no edit plans exist - trigger Stage 2!
      console.log(`[Reaper] Project ${apJob.project_id} needs Stage 2 - ${analyzedClips.length} clips analyzed, 0 edit plans`);
      
      // Get project brief data
      const { data: projectData } = await supabaseAdmin
        .from('projects')
        .select('*')
        .eq('id', apJob.project_id)
        .single();
      
      if (!projectData) {
        console.log(`[Reaper] Skipping project ${apJob.project_id} - project not found`);
        continue;
      }
      
      // Trigger generate-plans edge function
      // USE SHARED BUILDER: Never construct brief defaults manually - use the same
      // GoldenBrief builder that generate-plans uses to prevent drift between UI/Reaper
      try {
        const goldenBrief = buildGoldenBriefFromExpertMode({
          call_to_action: projectData.call_to_action,
          video_type: projectData.video_type,
          target_platform: projectData.target_platform,
          target_duration_seconds: projectData.target_duration_seconds,
          tone: projectData.tone
        });
        
        // Map GoldenBrief to the brief format generate-plans expects
        const brief = {
          video_type: goldenBrief.video_type,
          platform: goldenBrief.platform,
          target_duration: goldenBrief.target_duration_seconds,
          tone: goldenBrief.tone,
          call_to_action: goldenBrief.cta_text,
          num_variants: projectData.num_variants || 1
        };
        
        console.log(`[Reaper] Built brief using GoldenBrief builder:`, JSON.stringify(brief));
        
        const response = await fetch(`${supabaseUrl}/functions/v1/generate-plans`, {
          method: 'POST',
          headers: {
            'Authorization': `Bearer ${internalAuthToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ 
            projectId: apJob.project_id,
            brief
          }),
        });
        
        if (response.ok) {
          results.stage2Triggered++;
          console.log(`[Reaper] Successfully triggered Stage 2 for project ${apJob.project_id}`);
          
          // Update the auto_process job to show continuation
          await supabaseAdmin
            .from('jobs')
            .update({ 
              status: 'running',
              error: null,
              updated_at: nowIso
            })
            .eq('id', apJob.id);
        } else {
          const errorText = await response.text();
          console.error(`[Reaper] Failed to trigger Stage 2 for project ${apJob.project_id}: ${response.status} ${errorText}`);
        }
      } catch (e) {
        console.error(`[Reaper] Error triggering Stage 2 for project ${apJob.project_id}:`, e);
      }
    }

    // =========================================================================
    // STAGE 3 AUTO-CONTINUATION: Detect when Stage 2 is complete but Stage 3
    // hasn't been triggered (edit plans exist but no outputs/queue entries)
    // =========================================================================
    console.log(`[Reaper] Checking for projects needing Stage 3 continuation...`);
    
    // Re-use the same auto_process jobs from above
    for (const apJob of autoProcessJobsForStage2 || []) {
      // CRITICAL: Never continue user-cancelled jobs
      if (apJob.error && apJob.error.toLowerCase().includes('cancelled')) {
        // Already logged in Stage 2 section, just skip
        continue;
      }
      
      // Check if edit_plans exist from this auto_process run
      const { data: existingPlans } = await supabaseAdmin
        .from('edit_plans')
        .select('id')
        .eq('project_id', apJob.project_id)
        .gte('created_at', apJob.created_at);
      
      if (!existingPlans || existingPlans.length === 0) {
        // No plans = Stage 2 not done yet, handled above
        continue;
      }
      
      // Check which plans have outputs
      const { data: existingOutputs } = await supabaseAdmin
        .from('outputs')
        .select('edit_plan_id')
        .in('edit_plan_id', existingPlans.map((p: { id: string }) => p.id));
      
      const plansWithOutputs = new Set(existingOutputs?.map((o: { edit_plan_id: string }) => o.edit_plan_id) || []);
      const plansNeedingOutputs = existingPlans.filter((p: { id: string }) => !plansWithOutputs.has(p.id));
      
      if (plansNeedingOutputs.length === 0) {
        // All plans have outputs - Stage 3 already triggered
        continue;
      }
      
      console.log(`[Reaper] Project ${apJob.project_id} needs Stage 3 - ${plansNeedingOutputs.length}/${existingPlans.length} plans need outputs`);
      
      // KILL SWITCH CHECK: Don't queue renders if kill_all_renders is ON
      const killRenders = await isKillSwitchActive(supabaseAdmin, 'kill_all_renders');
      if (killRenders.isActive) {
        console.log(`[Reaper] kill_all_renders is ON - skipping Stage 3 continuation for project ${apJob.project_id}`);
        continue;
      }
      
      // Get project user_id
      const { data: projectData } = await supabaseAdmin
        .from('projects')
        .select('user_id')
        .eq('id', apJob.project_id)
        .single();
      
      if (!projectData) {
        console.error(`[Reaper] Failed to get project user_id for ${apJob.project_id}`);
        continue;
      }
      
      // Create outputs and queue entries for missing plans (in parallel for speed)
      const queuePromises = plansNeedingOutputs.map(async (plan: { id: string }) => {
        try {
          const response = await fetch(`${supabaseUrl}/functions/v1/render-video`, {
            method: 'POST',
            headers: {
              'Authorization': `Bearer ${internalAuthToken}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ 
              editPlanId: plan.id,
              userId: projectData.user_id,
              projectId: apJob.project_id,
              jobId: apJob.id
            }),
          });
          
          return response.ok || response.status === 202;
        } catch (e) {
          console.error(`[Reaper] Failed to queue plan ${plan.id}:`, e);
          return false;
        }
      });
      
      const queueResults = await Promise.all(queuePromises);
      const successfulQueues = queueResults.filter(Boolean).length;
      
      if (successfulQueues > 0) {
        results.stage3Triggered++;
        console.log(`[Reaper] Triggered Stage 3 for project ${apJob.project_id} - ${successfulQueues} renders queued`);
      }
    }

    // =========================================================================
    // FIX B: Finalize auto_process jobs where all outputs are terminal
    // This catches cases where output_completed webhook didn't trigger properly
    // =========================================================================
    console.log(`[Reaper] Checking for auto_process jobs needing finalization...`);

    // Find running auto_process jobs older than 10 minutes (reasonable render time)
    const JOB_FINALIZATION_CHECK_AGE_MS = 10 * 60 * 1000; // 10 minutes
    const finalizationCheckThreshold = new Date(now - JOB_FINALIZATION_CHECK_AGE_MS).toISOString();

    const { data: runningAutoProcessJobs } = await supabaseAdmin
      .from('jobs')
      .select('id, project_id, created_at, updated_at')
      .eq('type', 'auto_process')
      .eq('status', 'running')
      .lt('updated_at', finalizationCheckThreshold);

    console.log(`[Reaper] Found ${runningAutoProcessJobs?.length || 0} running auto_process jobs to check for finalization`);

    for (const apJob of runningAutoProcessJobs || []) {
      // Get edit plans created after this job started
      const { data: editPlans } = await supabaseAdmin
        .from('edit_plans')
        .select('id')
        .eq('project_id', apJob.project_id)
        .gte('created_at', apJob.created_at);
      
      if (!editPlans || editPlans.length === 0) {
        console.log(`[Reaper] Job ${apJob.id} has no edit plans yet, skipping`);
        continue;
      }
      
      // Get all outputs for these plans
      const { data: allOutputs } = await supabaseAdmin
        .from('outputs')
        .select('id, status')
        .in('edit_plan_id', editPlans.map((p: { id: string }) => p.id));
      
      if (!allOutputs || allOutputs.length === 0) {
        console.log(`[Reaper] Job ${apJob.id} has no outputs yet, skipping`);
        continue;
      }
      
      const totalOutputs = allOutputs.length;
      const readyOutputs = allOutputs.filter((o: { status: string }) => o.status === 'ready');
      const failedOutputs = allOutputs.filter((o: { status: string }) => o.status === 'failed' || o.status === 'cancelled');
      const pendingOutputs = allOutputs.filter((o: { status: string }) => 
        !['ready', 'failed', 'cancelled'].includes(o.status)
      );
      
      // Still have pending outputs - don't finalize yet
      if (pendingOutputs.length > 0) {
        console.log(`[Reaper] Job ${apJob.id} has ${pendingOutputs.length} pending outputs, skipping finalization`);
        continue;
      }
      
      // All outputs in terminal state - finalize job
      const allSucceeded = failedOutputs.length === 0;
      const finalStatus = allSucceeded ? 'complete' : 'failed';
      const finalError = allSucceeded ? null : `${failedOutputs.length}/${totalOutputs} renders failed`;
      
      console.log(`[Reaper] Finalizing job ${apJob.id} as ${finalStatus} (${readyOutputs.length} ready, ${failedOutputs.length} failed)`);
      
      await supabaseAdmin
        .from('jobs')
        .update({ 
          status: finalStatus,
          error: finalError,
          updated_at: nowIso
        })
        .eq('id', apJob.id);
      
      results.autoProcessFinalized++;
      
      // Emit terminal event that was missed (using terminal_key for exactly-once)
      try {
        await supabaseAdmin.from('telemetry_events').insert({
          event_type: 'lifecycle',
          event_name: 'job.complete',
          event_data: {
            correlation_id: apJob.id,
            correlation_type: 'job',
            project_id: apJob.project_id,
            job_id: apJob.id,
            terminal_reason: allSucceeded ? 'complete_via_reaper' : 'failed_via_reaper',
            is_terminal: true,
            success: allSucceeded,
            ready_count: readyOutputs.length,
            failed_count: failedOutputs.length,
            total_outputs: totalOutputs,
            finalized_by: 'reaper'
          },
          terminal_key: `job.complete:${apJob.id}`
        });
        console.log(`[Reaper] Emitted job.complete telemetry for ${apJob.id}`);
      } catch (telemetryErr) {
        console.warn(`[Reaper] Failed to emit job.complete telemetry: ${telemetryErr}`);
      }
    }

    // =========================================================================
    // STUCK RENDER DETECTION: Check outputs stuck in 'rendering' status
    // 
    // AGGRESSIVE DETECTION (compositor sends heartbeat every 30s):
    // 1. Heartbeat exists AND is stale (>90s = 3 missed heartbeats) → compositor crashed
    // 2. Heartbeat is NULL AND updated >90s ago → compositor never started
    // 3. Overall age >3 min → fallback for any edge case
    // =========================================================================
    console.log(`[Reaper] Checking for stuck renders...`);
    
    const STUCK_RENDER_THRESHOLD_MS = 3 * 60 * 1000; // 3 minutes - fast fallback detection
    const HEARTBEAT_STALE_THRESHOLD_MS = 90 * 1000; // 90 seconds - 3 missed heartbeats (compositor sends every 30s)
    const NULL_HEARTBEAT_THRESHOLD_MS = 90 * 1000; // 90 seconds - compositor never started or died instantly
    const RECENT_LOG_WINDOW_MS = 60 * 1000; // 1 minute - check for recent log activity
    const stuckRenderThreshold = new Date(now - STUCK_RENDER_THRESHOLD_MS).toISOString();
    const heartbeatStaleThreshold = new Date(now - HEARTBEAT_STALE_THRESHOLD_MS).toISOString();
    const nullHeartbeatThreshold = new Date(now - NULL_HEARTBEAT_THRESHOLD_MS).toISOString();
    
    // Find outputs stuck in 'rendering' - THREE conditions (OR):
    // 1. updated_at too old (fallback)
    // 2. Heartbeat exists but is stale (compositor died after starting)
    // 3. Heartbeat is NULL and updated_at is old (compositor never started/died immediately)
    const { data: stuckRenders, error: stuckRenderError } = await supabaseAdmin
      .from('outputs')
      .select('id, render_id, render_engine, status, updated_at, created_at, error_message, compositor_heartbeat_at')
      .eq('status', 'rendering')
      .or(`updated_at.lt.${stuckRenderThreshold},and(compositor_heartbeat_at.not.is.null,compositor_heartbeat_at.lt.${heartbeatStaleThreshold}),and(compositor_heartbeat_at.is.null,updated_at.lt.${nullHeartbeatThreshold})`);
    
    if (stuckRenderError) {
      console.error('[Reaper] Error querying stuck renders:', stuckRenderError);
    } else {
      console.log(`[Reaper] Found ${stuckRenders?.length || 0} outputs stuck in rendering status`);
    }

    for (const output of stuckRenders || []) {
      results.stuckRendersChecked++;
      const outputAge = now - new Date(output.created_at).getTime();
      const ageMinutes = Math.round(outputAge / 60000);
      
      // Handle custom compositor renders (no external render_id to check)
      if (output.render_engine === 'custom' || !output.render_id) {
        // Check heartbeat first - this is the most reliable signal
        const heartbeatAge = output.compositor_heartbeat_at 
          ? now - new Date(output.compositor_heartbeat_at).getTime() 
          : null;
        const heartbeatAgeMinutes = heartbeatAge ? Math.round(heartbeatAge / 60000) : 'N/A';
        
        console.log(`[Reaper] Output ${output.id} is custom compositor render, age=${ageMinutes}min, heartbeat_age=${heartbeatAgeMinutes}min`);
        
        // If heartbeat exists and is recent, compositor is still alive
        if (heartbeatAge !== null && heartbeatAge < HEARTBEAT_STALE_THRESHOLD_MS) {
          console.log(`[Reaper] Output ${output.id} has recent heartbeat (${heartbeatAgeMinutes}min ago), still processing`);
          continue;
        }
        
        // Heartbeat is stale or missing - check logs as fallback
        
        // Check cloud_run_logs for recent activity for this project
        // Query by project_id which is reliably set on logs
        const recentLogsThreshold = new Date(now - RECENT_LOG_WINDOW_MS).toISOString();
        
        // First get the project_id from the output's edit_plan
        const { data: editPlan } = await supabaseAdmin
          .from('edit_plans')
          .select('project_id')
          .eq('id', output.render_id ? output.id : output.id) // Use output.id for custom renders
          .maybeSingle();
        
        // Try to find by joining through outputs -> edit_plans
        const { data: outputWithPlan } = await supabaseAdmin
          .from('outputs')
          .select('edit_plans!inner(project_id)')
          .eq('id', output.id)
          .maybeSingle();
        
        // deno-lint-ignore no-explicit-any
        const projectId = (outputWithPlan?.edit_plans as any)?.project_id;
        
        let hasRecentActivity = false;
        if (projectId) {
          const { data: recentLogs } = await supabaseAdmin
            .from('cloud_run_logs')
            .select('id, created_at, message')
            .eq('project_id', projectId)
            .gt('created_at', recentLogsThreshold)
            .limit(1);
          
          hasRecentActivity = !!(recentLogs && recentLogs.length > 0);
          
          if (hasRecentActivity) {
            console.log(`[Reaper] Output ${output.id} (project ${projectId}) has recent compositor logs, still processing`);
            continue;
          }
        }
        
        // =====================================================================
        // STUCK COMPOSITOR - Check render_queue for retry eligibility
        // If attempts remaining: reset to 'pending' for retry
        // If max attempts reached: mark as failed
        // =====================================================================
        
        // Get the render_queue entry for this output
        const { data: queueEntry } = await supabaseAdmin
          .from('render_queue')
          .select('id, attempts, max_attempts, status')
          .eq('output_id', output.id)
          .maybeSingle();
        
        const currentAttempts = queueEntry?.attempts || 0;
        const maxAttempts = queueEntry?.max_attempts || 8; // Default to 8 (our new max)
        const remainingAttempts = maxAttempts - currentAttempts;
        
        console.log(`[Reaper] Output ${output.id} stuck - attempts=${currentAttempts}/${maxAttempts}, remaining=${remainingAttempts}`);
        
        if (remainingAttempts > 0 && queueEntry) {
          // RETRY: Reset output and queue for another attempt
          console.log(`[Reaper] RETRYING output ${output.id} - resetting to pending (attempt ${currentAttempts + 1}/${maxAttempts})`);
          
          // Reset output to 'pending' (compositor will set to 'rendering' when it picks it up)
          const { error: outputResetError } = await supabaseAdmin
            .from('outputs')
            .update({ 
              status: 'pending',
              error_message: null,
              compositor_heartbeat_at: null,
              updated_at: nowIso
            })
            .eq('id', output.id);
          
          if (outputResetError) {
            console.error(`[Reaper] CRITICAL: Failed to reset output ${output.id}: ${outputResetError.message}`);
          }
          
          // Reset queue entry to 'pending' with incremented attempts
          const { error: queueResetError } = await supabaseAdmin
            .from('render_queue')
            .update({
              status: 'pending',
              attempts: currentAttempts + 1,
              last_error: `Compositor stuck (retry ${currentAttempts + 1}): no heartbeat for ${heartbeatAgeMinutes}min`,
              started_at: null,
              claimed_at: null,
              completed_at: null
            })
            .eq('id', queueEntry.id);
          
          if (queueResetError) {
            console.error(`[Reaper] CRITICAL: Failed to reset render_queue ${queueEntry.id}: ${queueResetError.message}`);
          }
          
          if (!outputResetError && !queueResetError) {
            console.log(`[Reaper] Successfully reset BOTH output and queue for ${output.id}`);
          }
          
          results.stuckRendersRecovered++;
          console.log(`[Reaper] Output ${output.id} reset to pending for retry attempt ${currentAttempts + 1}`);
        } else {
          // NO RETRIES LEFT: Mark as permanently failed
          console.log(`[Reaper] Output ${output.id} has no retries left (${currentAttempts}/${maxAttempts}), marking as failed`);
          await supabaseAdmin
            .from('outputs')
            .update({ 
              status: 'failed',
              error_message: `Compositor failed after ${currentAttempts} attempts (last: no heartbeat for ${heartbeatAgeMinutes}min)`,
              updated_at: nowIso
            })
            .eq('id', output.id);
          results.stuckRendersRecovered++;
        }
        continue;
      }

      // Handle Shotstack renders - check actual status via API
      try {
        const shotstackStatus = await checkRenderStatus(output.render_id);
        console.log(`[Reaper] Output ${output.id} Shotstack status: ${shotstackStatus.status}`);
        
        if (shotstackStatus.status !== output.status) {
          const updateData: { status: string; rendered_url?: string; updated_at: string; error_message?: string } = {
            status: shotstackStatus.status,
            updated_at: nowIso
          };
          
          if (shotstackStatus.status === 'ready' && shotstackStatus.url) {
            updateData.rendered_url = shotstackStatus.url;
          }
          
          if (shotstackStatus.status === 'failed') {
            updateData.error_message = 'Shotstack render failed';
          }
          
          await supabaseAdmin
            .from('outputs')
            .update(updateData)
            .eq('id', output.id);
          
          results.stuckRendersRecovered++;
          console.log(`[Reaper] Recovered stuck render ${output.id}: ${output.status} → ${shotstackStatus.status}`);
        }
      } catch (e) {
        console.error(`[Reaper] Failed to check Shotstack status for ${output.id}:`, e);
        // If Shotstack check fails and output is very old, mark as failed
        if (outputAge > 6 * 60 * 60 * 1000) { // 6 hours
          console.log(`[Reaper] Output ${output.id} is ${Math.round(outputAge / 3600000)}h old and Shotstack unreachable, marking as failed`);
          await supabaseAdmin
            .from('outputs')
            .update({ 
              status: 'failed',
              error_message: 'Shotstack unreachable after 6 hours',
              updated_at: nowIso
            })
            .eq('id', output.id);
          results.stuckRendersRecovered++;
        }
      }
    }

    // ========== FIX B: FINALIZE AUTO_PROCESS JOBS ==========
    // Mark auto_process jobs as 'complete' when all expected outputs are terminal
    // This is backend hygiene to keep jobs table clean
    console.log('[Reaper] Checking for auto_process jobs ready to finalize...');
    let autoProcessFinalized = 0;

    const { data: staleAutoJobs, error: staleAutoError } = await supabaseAdmin
      .from('jobs')
      .select('id, project_id, created_at')
      .eq('type', 'auto_process')
      .in('status', ['running', 'pending', 'failed'])
      .lt('updated_at', new Date(now - 5 * 60 * 1000).toISOString()); // 5+ min stale

    if (staleAutoError) {
      console.error('[Reaper] Failed to fetch stale auto_process jobs:', staleAutoError.message);
    } else if (staleAutoJobs && staleAutoJobs.length > 0) {
      console.log(`[Reaper] Found ${staleAutoJobs.length} stale auto_process jobs to check`);
      
      for (const job of staleAutoJobs) {
        // Get all edit plans created for this project after job started
        const { data: plans } = await supabaseAdmin
          .from('edit_plans')
          .select('id')
          .eq('project_id', job.project_id)
          .gte('created_at', job.created_at);

        if (!plans || plans.length === 0) {
          console.log(`[Reaper] Job ${job.id} has no plans, skipping`);
          continue;
        }

        // Check if ALL plans have terminal outputs
        const { data: planOutputs } = await supabaseAdmin
          .from('outputs')
          .select('status, edit_plan_id')
          .in('edit_plan_id', plans.map(p => p.id));

        const allPlansHaveTerminalOutputs = plans.every(plan => {
          const outputs = planOutputs?.filter(o => o.edit_plan_id === plan.id) || [];
          return outputs.length > 0 && outputs.every(o => 
            o.status === 'ready' || o.status === 'failed' || o.status === 'cancelled'
          );
        });

        if (allPlansHaveTerminalOutputs) {
          const { error: updateError } = await supabaseAdmin
            .from('jobs')
            .update({ 
              status: 'complete', 
              error: null,
              updated_at: nowIso 
            })
            .eq('id', job.id);

          if (updateError) {
            console.error(`[Reaper] Failed to finalize job ${job.id}:`, updateError.message);
          } else {
            console.log(`[Reaper] Finalized auto_process job ${job.id} - all ${planOutputs?.length} outputs terminal`);
            autoProcessFinalized++;
          }
        }
      }
    }
    
    results.autoProcessFinalized = autoProcessFinalized;

    console.log(`[Reaper] Complete:`, JSON.stringify(results, null, 2));
    return new Response(JSON.stringify({ success: true, ...results }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });

  } catch (error) {
    console.error('[Reaper] Error:', error);
    return new Response(
      JSON.stringify({ error: error instanceof Error ? error.message : 'Unknown error' }),
      { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }
});
