/**
 * Auto Process Edge Function
 * 
 * Orchestrates all three processing stages sequentially in the background:
 * 1. Stage 1: Analyze Clips (uses Cloud Run for long-running analysis)
 * 2. Stage 2: Generate Plans
 * 3. Stage 3: Render Videos
 * 
 * ARCHITECTURE NOTES:
 * - Edge functions have ~150s wall-clock limit
 * - Stage 1 triggers Cloud Run for each clip (returns 202 immediately)
 * - This function polls database to track analysis completion
 * - Uses EdgeRuntime.waitUntil for the orchestration loop
 * - REAPER handles recovery of stuck clips automatically
 * 
 * CRITICAL RULES:
 * - Stage 2 ONLY proceeds if ALL clips are successfully analyzed
 * - Stage 3 ONLY proceeds if Stage 2 completes successfully
 * - Any stage failure stops the entire pipeline
 * - Clips in cooldown are still "in progress" - wait for them
 * 
 * KILL SWITCH ENFORCEMENT:
 * - kill_new_analysis: Blocks Stage 1 with HTTP 503
 * - kill_all_renders: Blocks Stage 3 with HTTP 503
 */

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { isKillSwitchActive, createKillSwitchResponse } from "../_shared/killSwitch.ts";
import { emitLifecycleEvent, emitTerminalEvent } from "../_shared/telemetry.ts";
import { warmCompositor, warmAnalyzer } from "../_shared/warmup.ts";

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

// Helper to call an edge function with timeout
async function callEdgeFunction(
  functionName: string,
  body: Record<string, unknown>,
  accessToken: string,
  timeoutMs = 120000
): Promise<{ ok: boolean; data?: Record<string, unknown>; error?: string }> {
  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
    
    const response = await fetch(
      `${supabaseUrl}/functions/v1/${functionName}`,
      {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      }
    );
    
    clearTimeout(timeoutId);
    const data = await response.json();
    
    if (!response.ok) {
      return { ok: false, error: data.error || `${functionName} failed` };
    }
    
    return { ok: true, data };
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') {
      return { ok: false, error: `${functionName} timed out` };
    }
    console.error(`Error calling ${functionName}:`, error);
    return { ok: false, error: error instanceof Error ? error.message : 'Unknown error' };
  }
}

// Helper to call render-video with internal service token (simplified - queue handles retries)
async function callRenderWithServiceToken(
  body: Record<string, unknown>,
  serviceToken: string,
  supabaseUrl: string,
  timeoutMs = 30000
): Promise<{ ok: boolean; data?: Record<string, unknown>; error?: string }> {
  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
    
    const response = await fetch(
      `${supabaseUrl}/functions/v1/render-video`,
      {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${serviceToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      }
    );
    
    clearTimeout(timeoutId);
    const data = await response.json();
    
    // 202 Accepted = successfully queued (new queue-based flow)
    if (response.status === 202 || response.ok) {
      return { ok: true, data };
    }
    
    return { ok: false, error: data.error || 'render-video failed' };
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') {
      return { ok: false, error: 'render-video timed out' };
    }
    console.error('Error calling render-video:', error);
    return { ok: false, error: error instanceof Error ? error.message : 'Unknown error' };
  }
}

// Update job heartbeat
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function updateJobHeartbeat(supabase: any, jobId: string) {
  await supabase
    .from('jobs')
    .update({ updated_at: new Date().toISOString() })
    .eq('id', jobId);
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

// Note: warmCompositor and warmAnalyzer are now imported from _shared/warmup.ts
// The shared module handles cooldowns, multi-instance warming, and logging

// Track active job for logging on shutdown
let activeJobId: string | null = null;

// Handle edge function shutdown gracefully
// NOTE: We do NOT mark the job as failed on shutdown because:
// 1. Cloud Run workers continue processing clips independently
// 2. The reaper will handle any truly stuck jobs
// 3. A new auto-process can be triggered if needed
// 4. Marking as failed creates false-alarm notifications that confuse users
addEventListener('beforeunload', (ev: Event) => {
  const reason = (ev as unknown as { detail?: { reason?: string } }).detail?.reason || 'timeout';
  console.log(`[Auto Process] Edge function shutting down: ${reason}. Job ${activeJobId || 'none'} will continue via background workers.`);
  // Don't mark as failed - let the system recover naturally via reaper or user retry
});

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    const authHeader = req.headers.get('authorization');
    if (!authHeader) {
      return new Response(
        JSON.stringify({ error: 'No authorization header' }),
        { status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const token = authHeader.replace('Bearer ', '');

    const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
    const supabaseServiceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
    const supabase = createClient(supabaseUrl, supabaseServiceKey);

    // Verify user
    const { data: { user }, error: authError } = await supabase.auth.getUser(token);
    if (authError || !user) {
      return new Response(
        JSON.stringify({ error: 'Invalid token' }),
        { status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const { projectId, startFromStage } = await req.json();
    if (!projectId) {
      return new Response(
        JSON.stringify({ error: 'projectId is required' }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    // Validate startFromStage: 1 | 2 | 3 | undefined (undefined = auto-detect like current behavior)
    const validatedStartStage = startFromStage && [1, 2, 3].includes(startFromStage) 
      ? startFromStage as 1 | 2 | 3
      : null; // null = auto-detect based on current state (preserve existing behavior)

    console.log(`[Auto Process] Starting for project ${projectId}, user ${user.id}, startFromStage: ${validatedStartStage || 'auto'}`);

    // Verify project ownership
    const { data: project, error: projectError } = await supabase
      .from('projects')
      .select('*')
      .eq('id', projectId)
      .eq('user_id', user.id)
      .maybeSingle();

    if (projectError || !project) {
      return new Response(
        JSON.stringify({ error: 'Project not found or access denied' }),
        { status: 404, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    // Check for existing auto-process jobs
    const STALE_JOB_TIMEOUT_MS = 15 * 60 * 1000; // 15 minutes (generous for long analyses)
    
    const { data: existingJobs } = await supabase
      .from('jobs')
      .select('*')
      .eq('project_id', projectId)
      .eq('type', 'auto_process')
      .in('status', ['pending', 'running']);
    
    if (existingJobs && existingJobs.length > 0) {
      for (const existingJob of existingJobs) {
        const lastUpdate = existingJob.updated_at || existingJob.created_at;
        const ageMs = Date.now() - new Date(lastUpdate).getTime();
        
        if (ageMs > STALE_JOB_TIMEOUT_MS) {
          console.log(`[Auto Process] Marking stale job ${existingJob.id} as failed (age: ${Math.round(ageMs / 60000)} min)`);
          await supabase
            .from('jobs')
            .update({ 
              status: 'failed', 
              error: 'Marked stale: no heartbeat for 15+ minutes',
              updated_at: new Date().toISOString()
            })
            .eq('id', existingJob.id);
        } else {
          return new Response(
            JSON.stringify({ error: 'Auto process already running for this project', jobId: existingJob.id }),
            { status: 409, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
          );
        }
      }
    }

    // Create auto-process job
    const { data: job, error: jobError } = await supabase
      .from('jobs')
      .insert({
        project_id: projectId,
        type: 'auto_process',
        status: 'pending',
      })
      .select()
      .single();

    if (jobError || !job) {
      return new Response(
        JSON.stringify({ error: 'Failed to create job' }),
        { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    activeJobId = job.id;
    
    // Start background processing
    EdgeRuntime.waitUntil((async () => {
      const jobStartTime = Date.now();
      
      try {
        // Emit job.started lifecycle event
        emitLifecycleEvent(supabase, 'job.started', {
          correlation_id: job.id,
          correlation_type: 'job',
          project_id: projectId,
          user_id: user.id,
          job_id: job.id,
        });
        
        // ENTERPRISE WARM-UP: Pre-warm BOTH services FIRST (before any DB queries)
        // This maximizes warm-up lead time for Stage 1 analysis
        const warmupStart = Date.now();
        console.log(`[Auto Process] Triggering warm-up at ${new Date().toISOString()}`);
        try {
          const warmupResults = await Promise.race([
            Promise.all([
              warmCompositor(1, 'auto_process', projectId),
              warmAnalyzer(1, 'auto_process', projectId)
            ]),
            new Promise<[{ triggered: boolean; reason?: string }, { triggered: boolean; reason?: string }]>(
              resolve => setTimeout(() => resolve([
                { triggered: false, reason: 'timeout' },
                { triggered: false, reason: 'timeout' }
              ]), 3000)
            )
          ]);
          console.log(`[Auto Process] Warm-up completed in ${Date.now() - warmupStart}ms:`, JSON.stringify({
            compositor: warmupResults[0],
            analyzer: warmupResults[1]
          }));
        } catch (e) {
          console.log(`[Auto Process] Warm-up error (non-blocking): ${e}`);
        }

        // Now update job status after warm-up is initiated
        await supabase
          .from('jobs')
          .update({ status: 'running', updated_at: new Date().toISOString() })
          .eq('id', job.id);

        // Get all clips for this project
        const { data: clips } = await supabase
          .from('clips')
          .select('*')
          .eq('project_id', projectId)
          .is('cancelled_at', null);

        if (!clips || clips.length === 0) {
          throw new Error('No clips found in project');
        }

        const totalClipCount = clips.length;
        console.log(`[Auto Process] Found ${totalClipCount} clips in project`);

        // ========== STAGE 1: Analyze Clips ==========
        // Skip Stage 1 if user explicitly requested to start from stage 2 or 3
        const skipStage1 = validatedStartStage !== null && validatedStartStage > 1;
        
        if (skipStage1) {
          console.log(`[Auto Process] Stage 1 skipped - user requested start from stage ${validatedStartStage}`);
          
          // Verify precondition: all clips must already be analyzed to skip Stage 1
          const { data: clipAnalysisRecords } = await supabase
            .from('clip_analysis')
            .select('clip_id')
            .in('clip_id', clips.map(c => c.id));
          
          const analysisCount = clipAnalysisRecords?.length || 0;
          if (analysisCount < totalClipCount) {
            throw new Error(`Cannot start from stage ${validatedStartStage}: Only ${analysisCount}/${totalClipCount} clips have analysis. Run Stage 1 first.`);
          }
          console.log(`[Auto Process] Stage 1 precondition verified: ${analysisCount}/${totalClipCount} clips have analysis records`);
        } else {
          console.log('[Auto Process] Starting Stage 1: Analyze Clips');
          
          // KILL SWITCH CHECK: Block Stage 1 if kill_new_analysis is ON
          const killAnalysis = await isKillSwitchActive(supabase, 'kill_new_analysis');
          if (killAnalysis.isActive) {
            console.log('[Auto Process] kill_new_analysis is ON - blocking Stage 1');
            await supabase
              .from('jobs')
              .update({ 
                status: 'failed', 
                error: 'Analysis temporarily disabled by administrator',
                updated_at: new Date().toISOString()
              })
              .eq('id', job.id);
            
            // Emit terminal killed event
            emitTerminalEvent(supabase, 'job.killed', {
              correlation_id: job.id,
              correlation_type: 'job',
              project_id: projectId,
              user_id: user.id,
              job_id: job.id,
              terminal_reason: 'killed',
              kill_switch_key: 'kill_new_analysis',
              stage: 'stage1',
            });
            
            return; // Exit background processing
          }
          
          // Categorize clips by their current state
          const alreadyAnalyzedClips = clips.filter(c => c.status === 'analyzed');
          const inProgressClips = clips.filter(c => c.status === 'queued' || c.status === 'analyzing');
          const needsAnalysisClips = clips.filter(c => c.status === 'uploaded' || c.status === 'error');
          
          console.log(`[Auto Process] Stage 1 status: ${alreadyAnalyzedClips.length} analyzed, ${inProgressClips.length} in-progress (queued/analyzing), ${needsAnalysisClips.length} need analysis`);
          
          // CRITICAL FIX: If clips are already in-progress (queued/analyzing), we need to wait for them
          // Don't start new analyses for queued/analyzing clips - just wait for them to complete
          const clipsToAnalyze = needsAnalysisClips; // Only trigger analysis for uploaded/error clips
          
          if (clipsToAnalyze.length > 0 || inProgressClips.length > 0) {
            // Start analyses ONLY for clips that need it (uploaded/error)
            if (clipsToAnalyze.length > 0) {
              // Start ALL analyses in PARALLEL
              const analysisPromises = clipsToAnalyze.map(clip => 
                callEdgeFunction('analyze-clips', { projectId, clipId: clip.id }, token, supabaseUrl)
              );
              
              const analysisResults = await Promise.allSettled(analysisPromises);
              
              let startedCount = 0;
              let failedToStartCount = 0;
              
              analysisResults.forEach((result, index) => {
                if (result.status === 'fulfilled' && result.value.ok) {
                  startedCount++;
                } else {
                  failedToStartCount++;
                  const errorMsg = result.status === 'rejected' ? result.reason : result.value?.error;
                  console.error(`[Auto Process] Stage 1 - clip ${clipsToAnalyze[index].id} failed to start: ${errorMsg}`);
                }
              });
              
              console.log(`[Auto Process] Stage 1 - ${startedCount} analyses started, ${failedToStartCount} failed to start`);
              
              if (startedCount === 0 && inProgressClips.length === 0) {
                throw new Error('Stage 1 failed: All clips failed to start analysis');
              }
            } else {
              console.log(`[Auto Process] Stage 1 - no new analyses to start, waiting for ${inProgressClips.length} in-progress clips...`);
            }
            
            // Poll database to wait for analysis completion
            // GENEROUS TIMEOUT: Allow reaper to handle recovery
            const stage1MaxWaitMs = 45 * 60 * 1000; // 45 minutes max for large video batches
            const stage1StartTime = Date.now();
            let stage1Complete = false;
            
            console.log('[Auto Process] Stage 1 - waiting for Cloud Run analyses (reaper handles recovery)...');
            
            while (!stage1Complete && (Date.now() - stage1StartTime) < stage1MaxWaitMs) {
              await updateJobHeartbeat(supabase, job.id);
              await new Promise(resolve => setTimeout(resolve, 5000)); // Poll every 5 seconds
              
              // Check cancellation
              const { data: currentJob } = await supabase
                .from('jobs')
                .select('status')
                .eq('id', job.id)
                .single();
              
              if (currentJob?.status === 'cancelled') {
                console.log('[Auto Process] Job cancelled - exiting Stage 1 polling');
                throw new Error('Job cancelled');
              }
              
              // Get current clip statuses INCLUDING cooldown info
              const { data: currentClips } = await supabase
                .from('clips')
                .select('id, status, next_retry_at')
                .eq('project_id', projectId)
                .is('cancelled_at', null);
              
              if (!currentClips) continue;
              
              const analyzedClips = currentClips.filter(c => c.status === 'analyzed');
              const analyzingClips = currentClips.filter(c => c.status === 'analyzing');
              const errorClips = currentClips.filter(c => c.status === 'error');
              const queuedClips = currentClips.filter(c => c.status === 'queued');
              
              // Clips in cooldown are still "in progress" - we wait for them
              const cooldownClips = queuedClips.filter(c => c.next_retry_at && new Date(c.next_retry_at) > new Date());
              const waitingQueuedClips = queuedClips.filter(c => !c.next_retry_at || new Date(c.next_retry_at) <= new Date());
              
              const elapsedMin = Math.round((Date.now() - stage1StartTime) / 60000);
              console.log(`[Auto Process] Stage 1 [${elapsedMin}m]: ${analyzedClips.length} analyzed, ${analyzingClips.length} analyzing, ${waitingQueuedClips.length} queued, ${cooldownClips.length} cooldown, ${errorClips.length} errors`);
              
              // "In progress" = analyzing OR queued (including cooldown)
              const inProgressCount = analyzingClips.length + queuedClips.length;
              
              // All clips must be in terminal state (analyzed or error) - NO clips in progress
              if (inProgressCount === 0) {
                // All clips reached terminal state
                if (analyzedClips.length < totalClipCount) {
                  const failedCount = errorClips.length;
                  throw new Error(`Stage 1 failed: ${failedCount} clip(s) failed analysis. All clips must be analyzed before proceeding.`);
                }
                stage1Complete = true;
                console.log(`[Auto Process] Stage 1 complete - ALL ${analyzedClips.length} clips analyzed successfully`);
              }
            }
            
            if (!stage1Complete) {
              throw new Error(`Stage 1 failed: Timed out after ${Math.round(stage1MaxWaitMs / 60000)} minutes. Some clips may still be processing.`);
            }
          } else {
            console.log('[Auto Process] Stage 1 skipped - all clips already analyzed');
          }
          
          // VERIFY: All clips have analysis records
          const { data: clipAnalysisRecords } = await supabase
            .from('clip_analysis')
            .select('clip_id')
            .in('clip_id', clips.map(c => c.id));
          
          const analysisCount = clipAnalysisRecords?.length || 0;
          if (analysisCount < totalClipCount) {
            throw new Error(`Stage 1 incomplete: Only ${analysisCount}/${totalClipCount} clips have analysis records`);
          }
          
          console.log(`[Auto Process] Stage 1 verified: ${analysisCount}/${totalClipCount} clips have analysis records`);
        }
        
        await updateJobHeartbeat(supabase, job.id);

        // ========== STAGE 2: Generate Plans ==========
        // Skip Stage 2 if user explicitly requested to start from stage 3
        const skipStage2 = validatedStartStage !== null && validatedStartStage > 2;
        
        let editPlans: { id: string; variant_label: string | null; created_at: string }[] = [];
        
        if (skipStage2) {
          console.log(`[Auto Process] Stage 2 skipped - user requested start from stage ${validatedStartStage}`);
          
          // Verify precondition: edit plans must already exist to skip Stage 2
          const { data: existingPlans } = await supabase
            .from('edit_plans')
            .select('id, variant_label, created_at')
            .eq('project_id', projectId)
            .order('created_at', { ascending: false })
            .limit(project.num_variants || 1);
          
          if (!existingPlans || existingPlans.length === 0) {
            throw new Error('Cannot start from stage 3: No edit plans exist. Run Stage 2 first.');
          }
          
          editPlans = existingPlans;
          console.log(`[Auto Process] Stage 2 precondition verified: ${editPlans.length} existing edit plan(s) found`);
        } else {
        console.log('[Auto Process] Starting Stage 2: Generate Plans');
          
          const generateResult = await callEdgeFunction('generate-plans', {
            projectId,
            brief: {
              video_type: project.video_type || 'general',
              target_platform: project.target_platform || 'general',
              target_duration_seconds: project.target_duration_seconds || 60,
              tone: project.tone || 'neutral',
              call_to_action: project.call_to_action || '',
              num_variants: project.num_variants || 1
            }
          }, token, supabaseUrl);
          
          // Handle case where pipeline-events already triggered Stage 2
          // The database-level unique constraint prevents duplicate stage2 jobs,
          // and generate-plans returns skipped: true instead of error
          if (generateResult.ok && generateResult.data?.skipped && 
              generateResult.data?.reason === 'stage2_already_running') {
            console.log(`[Auto Process] Stage 2 already triggered by event-driven pipeline (job ${generateResult.data?.existing_job_id}), will wait for completion`);
            // Continue to polling loop - will wait for the existing job to complete
          } else if (!generateResult.ok) {
            throw new Error(`Stage 2 failed to start: ${generateResult.error}`);
          }
          
          // Wait for Stage 2 job
          const stage2MaxWaitMs = 10 * 60 * 1000; // 10 minutes
          const stage2StartTime = Date.now();
          let stage2Complete = false;
          
          while (!stage2Complete && (Date.now() - stage2StartTime) < stage2MaxWaitMs) {
            await updateJobHeartbeat(supabase, job.id);
            await new Promise(resolve => setTimeout(resolve, 3000));
            
            const { data: currentAutoJob } = await supabase
              .from('jobs')
              .select('status')
              .eq('id', job.id)
              .single();
            
            if (currentAutoJob?.status === 'cancelled') {
              console.log('[Auto Process] Job cancelled - exiting Stage 2 polling');
              throw new Error('Job cancelled');
            }
            
            const { data: stage2Job } = await supabase
              .from('jobs')
              .select('*')
              .eq('project_id', projectId)
              .eq('type', 'stage2')
              .order('created_at', { ascending: false })
              .limit(1)
              .maybeSingle();
            
            if (stage2Job?.status === 'complete') {
              stage2Complete = true;
            } else if (stage2Job?.status === 'failed') {
              throw new Error(`Stage 2 failed: ${stage2Job.error || 'Unknown error'}`);
            }
          }
          
          if (!stage2Complete) {
            throw new Error('Stage 2 failed: Timed out waiting for plan generation');
          }
          
          // Get the Stage 2 job to find out when it started (to filter only new plans)
          const { data: completedStage2Job } = await supabase
            .from('jobs')
            .select('created_at')
            .eq('project_id', projectId)
            .eq('type', 'stage2')
            .order('created_at', { ascending: false })
            .limit(1)
            .single();
          
          const stage2StartedAt = completedStage2Job?.created_at;
          
          // Only fetch edit plans created AFTER Stage 2 job started (i.e., from THIS run)
          // This prevents re-rendering old plans from previous runs
          let editPlansQuery = supabase
            .from('edit_plans')
            .select('id, variant_label, created_at')
            .eq('project_id', projectId)
            .order('created_at', { ascending: false });
          
          if (stage2StartedAt) {
            editPlansQuery = editPlansQuery.gte('created_at', stage2StartedAt);
          }
          
          const { data: fetchedPlans } = await editPlansQuery;
          
          if (!fetchedPlans || fetchedPlans.length === 0) {
            throw new Error('Stage 2 failed: No edit plans were created');
          }
          
          editPlans = fetchedPlans;
          const expectedVariants = project.num_variants || 1;
          console.log(`[Auto Process] Stage 2 complete - ${editPlans.length} NEW edit plan(s) created (expected: ${expectedVariants})`);
        }
        
        await updateJobHeartbeat(supabase, job.id);

        // ========== STAGE 3: Queue Render Videos ==========
        // NEW: Queue-based architecture - just insert to render_queue, processor handles rest
        console.log('[Auto Process] Starting Stage 3: Queue Render Videos');
        
        // KILL SWITCH CHECK: Block Stage 3 if kill_all_renders is ON
        const killRenders = await isKillSwitchActive(supabase, 'kill_all_renders');
        if (killRenders.isActive) {
          console.log('[Auto Process] kill_all_renders is ON - blocking Stage 3');
          await supabase
            .from('jobs')
            .update({ 
              status: 'failed', 
              error: 'Rendering temporarily disabled by administrator',
              updated_at: new Date().toISOString()
            })
            .eq('id', job.id);
          
          // Emit terminal killed event for Stage 3
          emitTerminalEvent(supabase, 'job.killed', {
            correlation_id: job.id,
            correlation_type: 'job',
            project_id: projectId,
            user_id: user.id,
            job_id: job.id,
            terminal_reason: 'killed',
            kill_switch_key: 'kill_all_renders',
            stage: 'stage3',
          });
          
          return; // Exit background processing
        }
        
        const { data: preRenderJobCheck } = await supabase
          .from('jobs')
          .select('status')
          .eq('id', job.id)
          .single();
        
        if (preRenderJobCheck?.status === 'cancelled') {
          console.log('[Auto Process] Job cancelled before Stage 3 - avoiding render costs');
          throw new Error('Job cancelled');
        }
        
        const internalServiceToken = Deno.env.get('INTERNAL_SERVICE_TOKEN');
        
        if (!internalServiceToken) {
          console.warn('[Auto Process] INTERNAL_SERVICE_TOKEN not set, falling back to user JWT');
        }
        
        // Submit all renders to queue IN PARALLEL for speed
        // This prevents edge function timeout when queuing many variants
        const queuePromises = editPlans.map(async (plan, index) => {
          const planLabel = plan.variant_label || plan.id;
          
          // Retry logic for transient failures (enterprise-level resilience)
          const MAX_QUEUE_RETRIES = 2;
          let lastError: string | null = null;
          
          for (let attempt = 0; attempt <= MAX_QUEUE_RETRIES; attempt++) {
            try {
              const result = internalServiceToken 
                ? await callRenderWithServiceToken({
                    projectId,
                    editPlanId: plan.id,
                    userId: user.id,
                    jobId: job.id  // Link to this auto_process job for tracking
                  }, internalServiceToken, supabaseUrl)
                : await callEdgeFunction('render-video', {
                    projectId,
                    editPlanId: plan.id,
                    jobId: job.id
                  }, token, supabaseUrl);
              
              if (result.ok) {
                console.log(`[Auto Process] Stage 3 - render ${index + 1}/${editPlans.length} (${planLabel}) queued successfully`);
                return { success: true, plan };
              }
              
              lastError = result.error || 'Unknown error';
              
              if (attempt < MAX_QUEUE_RETRIES) {
                console.warn(`[Auto Process] Stage 3 - render ${index + 1} failed, retrying (${attempt + 1}/${MAX_QUEUE_RETRIES})...`);
                await new Promise(r => setTimeout(r, 1000 * (attempt + 1))); // Backoff: 1s, 2s
              }
            } catch (error) {
              lastError = error instanceof Error ? error.message : String(error);
              if (attempt < MAX_QUEUE_RETRIES) {
                console.warn(`[Auto Process] Stage 3 - render ${index + 1} threw error, retrying...`);
                await new Promise(r => setTimeout(r, 1000 * (attempt + 1)));
              }
            }
          }
          
          console.error(`[Auto Process] Stage 3 - render ${index + 1}/${editPlans.length} (${planLabel}) failed after ${MAX_QUEUE_RETRIES + 1} attempts: ${lastError}`);
          return { success: false, plan, error: lastError };
        });
        
        // Check job cancellation before awaiting (avoid wasted work)
        const { data: midStage3Check } = await supabase
          .from('jobs')
          .select('status')
          .eq('id', job.id)
          .single();
        
        if (midStage3Check?.status === 'cancelled') {
          console.log('[Auto Process] Job cancelled during Stage 3 parallel queuing');
          throw new Error('Job cancelled');
        }
        
        await updateJobHeartbeat(supabase, job.id);
        
        // Wait for all queue attempts to complete
        const queueResults = await Promise.all(queuePromises);
        
        const successfulQueues = queueResults.filter(r => r.success).length;
        const failedQueues = queueResults.filter(r => !r.success);
        const queueErrors = failedQueues.map(r => `${r.plan.variant_label || r.plan.id}: ${r.error}`);
        
        console.log(`[Auto Process] Stage 3 - ${successfulQueues}/${editPlans.length} renders queued successfully`);
        
        if (failedQueues.length > 0) {
          console.warn(`[Auto Process] Stage 3 - ${failedQueues.length} render(s) failed to queue after retries: ${queueErrors.join('; ')}`);
        }

        // Keep job as 'running' - pipeline-events will finalize when all outputs complete
        // Only mark as failed if ALL renders failed to queue
        if (successfulQueues === 0 && editPlans.length > 0) {
          await supabase
            .from('jobs')
            .update({ 
              status: 'failed',
              error: `All ${editPlans.length} render(s) failed to queue: ${queueErrors.join('; ')}`,
              updated_at: new Date().toISOString()
            })
            .eq('id', job.id);
          console.log('[Auto Process] Stage 3 failed - all renders failed to queue');
        } else {
          // Keep running - pipeline-events handleOutputCompleted will finalize
          // when all outputs reach terminal state (reaper is safety net)
          await supabase
            .from('jobs')
            .update({ 
              updated_at: new Date().toISOString(),
              error: failedQueues.length > 0 
                ? `${failedQueues.length}/${editPlans.length} render(s) failed to queue` 
                : null
            })
            .eq('id', job.id);
          console.log(`[Auto Process] Stage 3 complete - ${successfulQueues} renders queued, job remains 'running' until outputs finalize`);
        }

      } catch (error) {
        console.error('[Auto Process] Failed:', error);
        await supabase
          .from('jobs')
          .update({ 
            status: 'failed',
            error: error instanceof Error ? error.message : 'Unknown error',
            updated_at: new Date().toISOString()
          })
          .eq('id', job.id);
      }
    })());

    return new Response(
      JSON.stringify({ 
        success: true, 
        message: 'Auto process started',
        jobId: job.id 
      }),
      { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );

  } catch (error) {
    console.error('Auto process error:', error);
    return new Response(
      JSON.stringify({ error: error instanceof Error ? error.message : 'Unknown error' }),
      { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }
});
