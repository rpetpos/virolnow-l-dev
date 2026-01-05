/// <reference types="https://esm.sh/@supabase/functions-js/src/edge-runtime.d.ts" />
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.3";
import { generateEditPlanWithGemini } from "../_shared/vertexClient.ts";
import { validateProjectId, validateBrief, validationErrorResponse } from "../_shared/validation.ts";
import { isKillSwitchActive } from "../_shared/killSwitch.ts";
import { emitPipelineEvent, emitFailureEvent, emitLifecycleEvent, emitTerminalEvent } from "../_shared/telemetry.ts";
import { 
  buildGoldenBriefFromExpertMode, 
  validateGoldenBrief, 
  shouldBlockCoherence,
  isGenericCTA,
  type GoldenBrief 
} from "../_shared/goldenBrief.ts";
import { warmCompositor } from "../_shared/warmup.ts";

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

// Deploy version for logging - helps trace which version is running in production
const DEPLOY_VERSION = Deno.env.get('DENO_DEPLOYMENT_ID') || 'local-dev';

// Consider a Stage 2 job "stale" if it hasn't updated in this many ms
const STAGE2_JOB_STALE_MS = 10 * 60 * 1000; // 10 minutes (increased for longer Gemini calls)

// Safety timeout per variant so plan generation can't hang forever
// Gemini 2.5 Flash can take 6-8 minutes for complex video analysis
const STAGE2_VARIANT_TIMEOUT_MS = 8 * 60 * 1000; // 8 minutes per variant (increased from 4)

// Token limit for input truncation - configurable via env var for testing
const DEFAULT_TOKEN_LIMIT = 850000;
const TOKEN_LIMIT_RAW = Deno.env.get("STAGE2_TOKEN_LIMIT");
const TOKEN_LIMIT = (() => {
  const n = TOKEN_LIMIT_RAW == null ? DEFAULT_TOKEN_LIMIT : Number(TOKEN_LIMIT_RAW);
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_TOKEN_LIMIT;
})();

// ============================================================
// DUAL-SCHEMA TIME HELPERS
// Handle both Stage 1 field naming variants:
// - start_time / end_time (newer)
// - start_time_seconds / end_time_seconds (legacy)
// Also handles string→number coercion and NaN protection
// ============================================================
function getSegmentStartTime(seg: Record<string, unknown>): number {
  // Try both field names
  const val = seg.start_time ?? seg.start_time_seconds;
  if (val === undefined || val === null) return 0;
  const num = typeof val === 'string' ? parseFloat(val) : Number(val);
  return Number.isNaN(num) ? 0 : num;
}

function getSegmentEndTime(seg: Record<string, unknown>): number {
  // Try both field names
  const val = seg.end_time ?? seg.end_time_seconds;
  if (val === undefined || val === null) return 0;
  const num = typeof val === 'string' ? parseFloat(val) : Number(val);
  return Number.isNaN(num) ? 0 : num;
}

async function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timeoutId: number | undefined;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timeoutId = setTimeout(() => {
      reject(new Error(`${label} timed out after ${ms / 1000}s`));
    }, ms) as unknown as number;
  });

  try {
    // Race the actual work against the timeout
    return (await Promise.race([promise, timeoutPromise])) as T;
  } finally {
    if (timeoutId !== undefined) {
      clearTimeout(timeoutId);
    }
  }
}

// ============================================================
// PHASE 2: CONTENT COHERENCE VALIDATION (Pre-Stage 2 Gate)
// Catches mismatches between clip content and CTA before expensive processing
// v2-enhanced: Enterprise-level matching with stemming, semantic groups, and improved tokenization
// ============================================================
interface CoherenceResult {
  pass: boolean;
  score: number;
  warning?: string;
  clipSubjects: string[];
  ctaKeywords: string[];
}

// Simple stemming rules for English (common suffixes)
const STEMMING_RULES: Array<[RegExp, string]> = [
  [/ies$/i, 'y'],           // puppies → puppy, deliveries → delivery
  [/es$/i, ''],             // boxes → box, watches → watch
  [/s$/i, ''],              // dogs → dog, cats → cat
  [/ing$/i, ''],            // running → runn, walking → walk
  [/ed$/i, ''],             // walked → walk, played → play
  [/ly$/i, ''],             // directly → direct, safely → safe
  [/ment$/i, ''],           // movement → move
  [/ness$/i, ''],           // happiness → happi
  [/tion$/i, ''],           // protection → protec
];

function stemWord(word: string): string {
  let stemmed = word.toLowerCase().trim();
  for (const [pattern, replacement] of STEMMING_RULES) {
    if (pattern.test(stemmed) && stemmed.length > 3) {
      stemmed = stemmed.replace(pattern, replacement);
      break; // Only apply one rule
    }
  }
  return stemmed;
}

function normalizeForMatching(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^\w\s]/g, ' ')
    .split(/\s+/)
    .filter(w => w.length > 2)
    .map(w => w.trim())
    .filter(Boolean);
}

// Common semantic relationships for video content
const SEMANTIC_GROUPS: string[][] = [
  ['dog', 'puppy', 'pup', 'canine', 'pet', 'doggy', 'pupp'],
  ['cat', 'kitten', 'kitty', 'feline'],
  ['friend', 'companion', 'buddy', 'pal', 'pet'],
  ['home', 'house', 'residence', 'family'],
  ['safe', 'secure', 'protect', 'trust'],
  ['deliver', 'ship', 'send', 'transport', 'deliveri'],
  ['person', 'human', 'people', 'man', 'woman', 'hand'],
  ['toy', 'plush', 'stuffed', 'play'],
  ['child', 'kid', 'baby', 'toddler'],
  ['food', 'meal', 'eat', 'snack', 'treat'],
  ['health', 'healthy', 'wellness', 'fitness'],
  ['beauty', 'skin', 'cosmetic', 'makeup'],
  ['tech', 'technology', 'device', 'gadget', 'phone', 'computer'],
  ['car', 'vehicle', 'auto', 'drive'],
];

function areSemanticallyRelated(word1: string, word2: string): boolean {
  const w1 = stemWord(word1);
  const w2 = stemWord(word2);
  
  for (const group of SEMANTIC_GROUPS) {
    const stemmedGroup = group.map(stemWord);
    if (stemmedGroup.includes(w1) && stemmedGroup.includes(w2)) {
      return true;
    }
  }
  return false;
}

// Expanded stop words for better filtering
const COHERENCE_STOP_WORDS = new Set([
  // Articles & prepositions
  'the', 'a', 'an', 'and', 'or', 'to', 'for', 'in', 'on', 'at', 'of', 'by', 'from', 'with',
  // Pronouns
  'your', 'our', 'my', 'their', 'its', 'you', 'we', 'they', 'it', 'this', 'that',
  // Common verbs (non-descriptive)
  'is', 'are', 'was', 'were', 'be', 'been', 'being', 'have', 'has', 'had',
  'do', 'does', 'did', 'will', 'would', 'could', 'should', 'can', 'may', 'might',
  'get', 'got', 'make', 'made', 'take', 'took',
  // Generic action words (common in CTAs)
  'find', 'discover', 'see', 'look', 'check', 'try', 'start', 'begin', 
  'learn', 'know', 'want', 'need',
  // Filler words
  'just', 'only', 'even', 'also', 'too', 'very', 'really', 'now', 'today',
  'here', 'there', 'all', 'any', 'some', 'more', 'most', 'best', 'new', 'out'
]);

function validateContentCoherence(
  analyses: Array<{ clip_id: string; clip_metadata?: { primary_subjects?: string[] } }>,
  brief: { call_to_action?: string }
): CoherenceResult {
  // 1. Extract and normalize clip subjects (flatten multi-word subjects)
  const rawSubjects = analyses
    .flatMap(a => a.clip_metadata?.primary_subjects || [])
    .map(s => String(s).toLowerCase().trim())
    .filter(Boolean);
  
  if (rawSubjects.length === 0) {
    return { 
      pass: true, 
      score: 0.5, 
      clipSubjects: [], 
      ctaKeywords: [], 
      warning: 'No subjects detected in clips - coherence check skipped' 
    };
  }
  
  // Tokenize AND stem each subject (handles "human hand" → ["human", "hand"])
  const clipTokens = new Set<string>();
  const clipStemmed = new Set<string>();
  for (const subject of rawSubjects) {
    for (const word of normalizeForMatching(subject)) {
      clipTokens.add(word);
      clipStemmed.add(stemWord(word));
    }
  }
  
  // 2. Extract and normalize CTA keywords (with stemming)
  const ctaText = brief.call_to_action || '';
  
  const ctaWords = normalizeForMatching(ctaText)
    .filter(w => !COHERENCE_STOP_WORDS.has(w) && !COHERENCE_STOP_WORDS.has(stemWord(w)));
  
  if (ctaWords.length === 0) {
    return { 
      pass: true, 
      score: 0.5, 
      clipSubjects: [...new Set(rawSubjects)], 
      ctaKeywords: [],
      warning: 'No meaningful keywords in CTA - coherence check skipped' 
    };
  }
  
  // 3. Calculate overlap using stemmed matching + semantic fallback
  const matchedKeywords = ctaWords.filter(kw => {
    const kwStem = stemWord(kw);
    
    // Direct match (after stemming)
    if (clipTokens.has(kw) || clipStemmed.has(kwStem)) {
      return true;
    }
    
    // Substring match (for compound words) - both directions
    for (const token of clipTokens) {
      if (token.includes(kw) || kw.includes(token)) {
        return true;
      }
    }
    for (const stem of clipStemmed) {
      if (stem.includes(kwStem) || kwStem.includes(stem)) {
        return true;
      }
    }
    
    // Semantic match (fallback for related concepts)
    for (const token of clipTokens) {
      if (areSemanticallyRelated(kw, token)) {
        return true;
      }
    }
    
    return false;
  });
  
  const score = matchedKeywords.length / ctaWords.length;
  
  // 4. Unique subjects for display (deduplicated)
  const uniqueSubjects = [...new Set(rawSubjects)];
  const unmatchedKeywords = ctaWords.filter(w => !matchedKeywords.includes(w));
  
  // Threshold: 15% overlap required
  if (score < 0.15) {
    return {
      pass: false,
      score,
      clipSubjects: uniqueSubjects,
      ctaKeywords: ctaWords,
      warning: `Low keyword overlap (${Math.round(score * 100)}%): Clips feature "${uniqueSubjects.slice(0, 3).join(', ')}" while CTA emphasizes "${unmatchedKeywords.slice(0, 3).join(', ')}". This may be intentional if your CTA is brand-focused.`
    };
  }
  
  return { pass: true, score, clipSubjects: uniqueSubjects, ctaKeywords: ctaWords };
}

// ============================================================
// PHASE 3: LOGIC SET RULE ENFORCEMENT (Post-Gemini Validation)
// Validates edit plan against MUST rules from logic set
// v3-enhanced: Added comprehensive logging and telemetry for rule violations
// ============================================================
interface RuleViolation {
  severity: 'must' | 'prefer' | 'avoid';
  beat_id: string;
  rule_text: string;
  segment_id: string;
  expected: unknown;
  actual: unknown;
}

interface ProcessedRule {
  path: string;
  op: string;
  value: unknown;
  original_text: string;
}

interface ProcessedBeat {
  id: string;
  rules: {
    must?: ProcessedRule[];
    prefer?: ProcessedRule[];
    avoid?: ProcessedRule[];
  };
}

interface ProcessedLogicSet {
  structured?: {
    beats?: ProcessedBeat[];
  };
}

interface RuleSatisfactionSummary {
  total_rules_checked: number;
  must_rules_satisfied: number;
  must_rules_violated: number;
  prefer_rules_satisfied: number;
  prefer_rules_violated: number;
  relaxed_rules: Array<{
    beat_id: string;
    original_rule: string;
    reason: string;
  }>;
}

function validateEditPlanAgainstRules(
  plan: { timeline_segments?: Array<{ beat_id?: string; clip_id: string; segment_id: string }> },
  analysisMap: Map<string, { segments?: Array<Record<string, unknown>> }>,
  logicSet: ProcessedLogicSet | null
): { compliant: boolean; violations: RuleViolation[]; summary: RuleSatisfactionSummary } {
  const violations: RuleViolation[] = [];
  const summary: RuleSatisfactionSummary = {
    total_rules_checked: 0,
    must_rules_satisfied: 0,
    must_rules_violated: 0,
    prefer_rules_satisfied: 0,
    prefer_rules_violated: 0,
    relaxed_rules: []
  };
  
  if (!logicSet?.structured?.beats || !plan.timeline_segments) {
    return { compliant: true, violations: [], summary };
  }
  
  for (const beat of logicSet.structured.beats) {
    const beatSegments = plan.timeline_segments.filter(s => s.beat_id === beat.id);
    
    // Validate MUST rules
    for (const mustRule of beat.rules?.must || []) {
      summary.total_rules_checked++;
      let ruleViolated = false;
      
      for (const planSeg of beatSegments) {
        const clipAnalysis = analysisMap.get(planSeg.clip_id);
        if (!clipAnalysis?.segments) continue;
        
        const sourceSegment = clipAnalysis.segments.find(s => 
          String(s.segment_id) === String(planSeg.segment_id)
        );
        if (!sourceSegment) continue;
        
        // Resolve nested path like "segment.intensity.energy_level" or "segment.tags.action_and_motion_level"
        const pathParts = mustRule.path.replace(/^segment\./, '').split('.');
        let value: unknown = sourceSegment;
        for (const part of pathParts) {
          value = (value as Record<string, unknown>)?.[part];
        }
        
        // Check rule based on operator
        let passed = false;
        const expectedValues = mustRule.value;
        
        if (mustRule.op === 'in' && Array.isArray(expectedValues)) {
          passed = expectedValues.includes(value);
        } else if (mustRule.op === 'eq' || mustRule.op === '==') {
          passed = value === expectedValues;
        } else if (mustRule.op === 'gte' || mustRule.op === '>=') {
          passed = typeof value === 'number' && value >= (expectedValues as number);
        } else if (mustRule.op === 'lte' || mustRule.op === '<=') {
          passed = typeof value === 'number' && value <= (expectedValues as number);
        } else if (mustRule.op === 'neq' || mustRule.op === '!=') {
          passed = value !== expectedValues;
        }
        
        if (!passed) {
          ruleViolated = true;
          violations.push({
            severity: 'must',
            beat_id: beat.id,
            rule_text: mustRule.original_text || mustRule.path,
            segment_id: planSeg.segment_id,
            expected: expectedValues,
            actual: value
          });
        }
      }
      
      if (ruleViolated) {
        summary.must_rules_violated++;
      } else {
        summary.must_rules_satisfied++;
      }
    }
    
    // Validate PREFER rules (for telemetry, not compliance)
    for (const preferRule of beat.rules?.prefer || []) {
      summary.total_rules_checked++;
      let ruleViolated = false;
      
      for (const planSeg of beatSegments) {
        const clipAnalysis = analysisMap.get(planSeg.clip_id);
        if (!clipAnalysis?.segments) continue;
        
        const sourceSegment = clipAnalysis.segments.find(s => 
          String(s.segment_id) === String(planSeg.segment_id)
        );
        if (!sourceSegment) continue;
        
        const pathParts = preferRule.path.replace(/^segment\./, '').split('.');
        let value: unknown = sourceSegment;
        for (const part of pathParts) {
          value = (value as Record<string, unknown>)?.[part];
        }
        
        let passed = false;
        const expectedValues = preferRule.value;
        
        if (preferRule.op === 'in' && Array.isArray(expectedValues)) {
          passed = expectedValues.includes(value);
        } else if (preferRule.op === 'eq' || preferRule.op === '==') {
          passed = value === expectedValues;
        }
        
        if (!passed) {
          ruleViolated = true;
          violations.push({
            severity: 'prefer',
            beat_id: beat.id,
            rule_text: preferRule.original_text || preferRule.path,
            segment_id: planSeg.segment_id,
            expected: expectedValues,
            actual: value
          });
        }
      }
      
      if (ruleViolated) {
        summary.prefer_rules_violated++;
      } else {
        summary.prefer_rules_satisfied++;
      }
    }
  }
  
  return {
    compliant: violations.filter(v => v.severity === 'must').length === 0,
    violations,
    summary
  };
}

/**
 * Log rule satisfaction to telemetry for quality monitoring
 */
function logRuleSatisfaction(
  supabaseAdmin: ReturnType<typeof createClient>,
  projectId: string,
  jobId: string,
  variantLabel: string,
  summary: RuleSatisfactionSummary,
  violations: RuleViolation[]
): void {
  try {
    const mustViolations = violations.filter(v => v.severity === 'must');
    
    if (mustViolations.length > 0) {
      console.warn(`[generate-plans] Rule violations in ${variantLabel}:`, 
        mustViolations.map(v => `${v.beat_id}: ${v.rule_text} (got ${v.actual}, expected ${v.expected})`).join('; ')
      );
    }
    
    // Log to console for Cloud Logging (fire-and-forget approach)
    console.log(`[generate-plans] Rule satisfaction for ${variantLabel}:`, JSON.stringify({
      project_id: projectId,
      job_id: jobId,
      variant_label: variantLabel,
      must_satisfied: summary.must_rules_satisfied,
      must_violated: summary.must_rules_violated,
      prefer_satisfied: summary.prefer_rules_satisfied,
      prefer_violated: summary.prefer_rules_violated,
      total_rules: summary.total_rules_checked
    }));
      
  } catch (err) {
    // Fire-and-forget - don't fail the plan generation
    console.warn('[generate-plans] Failed to log rule satisfaction:', err);
  }
}

// Track active job for cleanup on shutdown
let activeJobId: string | null = null;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let supabaseAdminForCleanup: any = null;

// CRITICAL: Handle edge function shutdown gracefully
// Ensures we mark jobs as failed instead of leaving them stuck in "running"
addEventListener('beforeunload', (ev: Event) => {
  const reason = (ev as unknown as { detail?: { reason?: string } }).detail?.reason || 'timeout';
  console.log(`[generate-plans] Shutdown triggered: ${reason}`);
  
  if (activeJobId && supabaseAdminForCleanup) {
    supabaseAdminForCleanup
      .from('jobs')
      .update({ 
        status: 'failed' as const, 
        error: `Edge function shutdown: ${reason}. Plan generation was interrupted.`,
        updated_at: new Date().toISOString()
      })
      .eq('id', activeJobId)
      .eq('status', 'running')
      .then(() => console.log(`[generate-plans] Marked job ${activeJobId} as failed`))
      .catch((e: Error) => console.error('[generate-plans] Cleanup failed:', e));
  }
});

serve(async (req) => {
  // Handle CORS preflight
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
    const supabaseServiceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
    const internalServiceToken = Deno.env.get('INTERNAL_SERVICE_TOKEN');
    
    // Get user from auth header
    const authHeader = req.headers.get('authorization');
    if (!authHeader) {
      console.error('[generate-plans] Missing authorization header');
      return new Response(
        JSON.stringify({ error: 'Missing authorization header' }),
        { status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    // Extract token from Bearer header
    const token = authHeader.replace('Bearer ', '').trim();
    
    // Create admin client for all database operations
    const supabaseAdmin = createClient(supabaseUrl, supabaseServiceKey);

    // Check if caller is using service role key OR internal service token (internal call from Reaper/auto-process)
    // Multiple checks to be robust against misconfigured secrets
    const isServiceRoleKey = token === supabaseServiceKey.trim();
    const isInternalToken = internalServiceToken && token === internalServiceToken.trim();
    const isInternalCall = isServiceRoleKey || isInternalToken;
    
    console.log(`[generate-plans] Auth check: isServiceRoleKey=${isServiceRoleKey}, isInternalToken=${isInternalToken}, isInternalCall=${isInternalCall}`);
    
    let userId: string | null = null;
    
    if (isInternalCall) {
      console.log('[generate-plans] Internal service call detected (Reaper/auto-process pipeline continuation)');
    } else {
      console.log('[generate-plans] Auth header present, verifying user token...');
      console.log(`[generate-plans] Token length: ${token.length}, ServiceKey length: ${supabaseServiceKey.length}`);
      
      // Verify the JWT token using the admin client
      const { data: { user }, error: userError } = await supabaseAdmin.auth.getUser(token);
      
      console.log('[generate-plans] getUser result:', { userId: user?.id, error: userError?.message });
      
      if (userError || !user) {
        console.error('[generate-plans] Auth failed:', userError?.message || 'No user');
        return new Response(
          JSON.stringify({ error: 'Unauthorized', details: userError?.message }),
          { status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
        );
      }
      userId = user.id;
    }

    const { projectId, brief, stage2Model } = await req.json();
    
    // Validate projectId with proper UUID format
    const projectIdValidation = validateProjectId(projectId);
    if (!projectIdValidation.valid) {
      return validationErrorResponse(projectIdValidation.error!, corsHeaders);
    }

    const tokenLimitEnvSet = TOKEN_LIMIT_RAW != null && TOKEN_LIMIT_RAW !== "";
    console.log(`[generate-plans] Starting. Deploy=${DEPLOY_VERSION} TOKEN_LIMIT=${TOKEN_LIMIT} projectId=${projectId} tokenLimitEnvSet=${tokenLimitEnvSet}`);
    
    // =============================================
    // REDUCE_VARIANTS_TO_ONE CHECK
    // =============================================
    const reduceVariantsFlag = await isKillSwitchActive(supabaseAdmin, 'reduce_variants_to_one');
    let overrideVariants: number | null = null;
    if (reduceVariantsFlag.isActive) {
      overrideVariants = 1;
      console.log('[generate-plans] reduce_variants_to_one is ON - forcing 1 variant');
    }
    
    // Validate brief object
    const briefValidation = validateBrief(brief);
    if (!briefValidation.valid) {
      return validationErrorResponse(briefValidation.error!, corsHeaders);
    }
    
    // ============================================================
    // PHASE 4: REQUIRED BRIEF FIELDS VALIDATION
    // CTA is required; video_type, target_platform, target_duration are recommended
    // ============================================================
    if (!brief.call_to_action || brief.call_to_action.trim().length === 0) {
      console.error('[generate-plans] Missing required field: call_to_action');
      return new Response(
        JSON.stringify({ error: 'Call to action (CTA) is required. Please provide a clear CTA for your video.' }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }
    
    // Log warnings for recommended but optional fields
    const missingRecommended: string[] = [];
    if (!brief.video_type) missingRecommended.push('video_type');
    if (!brief.target_platform) missingRecommended.push('target_platform');
    if (!brief.target_duration_seconds) missingRecommended.push('target_duration_seconds');
    if (missingRecommended.length > 0) {
      console.warn(`[generate-plans] Recommended brief fields missing: ${missingRecommended.join(', ')}. Using defaults.`);
    }
    
    // Log the model preference (optional parameter)
    if (stage2Model) {
      console.log(`[generate-plans] Using user-selected model: ${stage2Model}`);
    }

    // For internal calls, just verify project exists
    // For user calls, verify user owns the project
    let projectQuery = supabaseAdmin
      .from('projects')
      .select('id, user_id')
      .eq('id', projectId);
    
    if (!isInternalCall && userId) {
      projectQuery = projectQuery.eq('user_id', userId);
    }
    
    const { data: project, error: projectError } = await projectQuery.maybeSingle();

    console.log(`[generate-plans] ${isInternalCall ? 'Internal' : `User ${userId}`} requesting plan generation for project ${projectId}`);

    if (projectError || !project) {
      console.error('[generate-plans] Project not found or access denied:', projectError);
      return new Response(
        JSON.stringify({ error: 'Project not found or access denied' }),
        { status: 404, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    // NOTE: We explicitly allow multiple parallel plan generation jobs
    // Users can generate new plan batches while previous ones are still running
    // Each job creates its own batch of variants independently
    
    // Mark any stale jobs as failed (stuck jobs older than 5 minutes without updates)
    const { data: staleJobs } = await supabaseAdmin
      .from('jobs')
      .select('id, updated_at, created_at')
      .eq('project_id', projectId)
      .eq('type', 'stage2')
      .in('status', ['pending', 'running']);

    if (staleJobs && staleJobs.length > 0) {
      for (const staleJob of staleJobs) {
        const lastUpdate = staleJob.updated_at || staleJob.created_at;
        const lastUpdateTime = lastUpdate ? new Date(lastUpdate).getTime() : 0;
        const ageMs = Date.now() - lastUpdateTime;

        if (ageMs > STAGE2_JOB_STALE_MS) {
          console.warn('[generate-plans] Found stale stage2 job, marking failed:', staleJob.id);
          await supabaseAdmin
            .from('jobs')
            .update({
              status: 'failed',
              error: 'Marked stale by generate-plans after timeout',
              updated_at: new Date().toISOString(),
            })
            .eq('id', staleJob.id);
        }
      }
    }

    // Create new job (with atomic uniqueness guaranteed by database)
    // The unique partial index idx_jobs_one_stage2_per_project prevents duplicate pending/running stage2 jobs
    const { data: job, error: jobError } = await supabaseAdmin
      .from('jobs')
      .insert({
        project_id: projectId,
        type: 'stage2',
        status: 'pending'
      })
      .select('id')
      .single();

    if (jobError) {
      // Check if this is a unique constraint violation (Stage 2 already running)
      // PostgreSQL error code 23505 = unique_violation
      if (jobError.code === '23505') {
        console.log('[generate-plans] Stage 2 already running for this project - skipping duplicate');
        
        // Fetch the existing running job ID for the caller
        const { data: existingJob } = await supabaseAdmin
          .from('jobs')
          .select('id')
          .eq('project_id', projectId)
          .eq('type', 'stage2')
          .in('status', ['pending', 'running'])
          .maybeSingle();
        
        // Emit telemetry for monitoring (fire-and-forget)
        emitPipelineEvent(supabaseAdmin, 'stage2.duplicate_prevented', {
          project_id: projectId,
          user_id: userId || project.user_id,
          context: {
            existing_job_id: existingJob?.id,
            triggered_by: 'generate-plans',
          },
        });
        
        return new Response(
          JSON.stringify({ 
            success: true, 
            skipped: true,
            reason: 'stage2_already_running',
            existing_job_id: existingJob?.id 
          }),
          { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
        );
      }
      
      // Other errors - return 500 as before
      console.error('[generate-plans] Failed to create job:', jobError);
      return new Response(
        JSON.stringify({ error: 'Failed to create plan generation job' }),
        { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }
    
    if (!job) {
      console.error('[generate-plans] No job returned from insert');
      return new Response(
        JSON.stringify({ error: 'Failed to create plan generation job' }),
        { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    console.log(`[generate-plans] Created job ${job.id}, starting background processing`);
    
    // Store for cleanup on shutdown
    activeJobId = job.id;
    supabaseAdminForCleanup = supabaseAdmin;

    // Start background processing using EdgeRuntime.waitUntil
    const processPlans = async () => {
      const planStartTime = Date.now();
      
      try {
        // Emit plan.started lifecycle event
        emitLifecycleEvent(supabaseAdmin, 'plan.started', {
          correlation_id: job.id,
          correlation_type: 'plan',
          project_id: projectId,
          user_id: userId || project.user_id,
          job_id: job.id,
        });
        
        // Update job to running
        await supabaseAdmin
          .from('jobs')
          .update({ status: 'running', updated_at: new Date().toISOString() })
          .eq('id', job.id);

        // Get all clips for this project
        const { data: clips, error: clipsError } = await supabaseAdmin
          .from('clips')
          .select('id')
          .eq('project_id', projectId);

        if (clipsError) {
          throw new Error(`Failed to fetch clips: ${clipsError.message}`);
        }

        if (!clips || clips.length === 0) {
          throw new Error('No clips found for this project');
        }

        // Get all clip analyses for this project's clips
        const clipIds = clips.map(c => c.id);
        const { data: analyses, error: analysesError } = await supabaseAdmin
          .from('clip_analysis')
          .select('clip_id, analysis_json')
          .in('clip_id', clipIds);

        if (analysesError) {
          throw new Error(`Failed to fetch analyses: ${analysesError.message}`);
        }

        if (!analyses || analyses.length === 0) {
          throw new Error('No clip analyses found. Please run Stage 1 analysis first.');
        }

        console.log(`[generate-plans] Found ${analyses.length} clip analyses`);

        // ============================================================
        // OPTIMAL SOLUTION: Use simple aliases instead of UUIDs
        // ============================================================
        // Gemini sometimes invents similar-looking UUIDs instead of copying exactly.
        // By using simple aliases like CLIP_A, CLIP_B, we eliminate this issue entirely.
        // After Gemini returns, we map aliases back to real UUIDs - O(1) and 100% reliable.
        
        // Create bidirectional mapping: alias <-> real UUID
        const aliasToUuid = new Map<string, string>();
        const uuidToAlias = new Map<string, string>();
        
        analyses.forEach((a, index) => {
          // Generate simple alias: CLIP_A, CLIP_B, CLIP_C, etc.
          const alias = `CLIP_${String.fromCharCode(65 + index)}`; // A, B, C, ...
          aliasToUuid.set(alias, a.clip_id);
          uuidToAlias.set(a.clip_id, alias);
        });
        
        console.log(`[generate-plans] Created clip aliases:`, Object.fromEntries(aliasToUuid));
        
        // Prepare analyses with ALIASES instead of UUIDs for Gemini
        const analysesWithAliases = analyses.map(a => {
          const analysisJson = JSON.parse(JSON.stringify(a.analysis_json)) as Record<string, unknown>;
          const alias = uuidToAlias.get(a.clip_id)!;
          
          // Replace clip_id with alias in clip_metadata
          if (analysisJson.clip_metadata && typeof analysisJson.clip_metadata === 'object') {
            (analysisJson.clip_metadata as Record<string, unknown>).clip_id = alias;
          }
          
          return {
            clip_id: alias, // Simple alias like "CLIP_A"
            ...analysisJson
          };
        });
        
        // ============================================================
        // STAGE 2 TOKEN GUARDRAIL: Truncate if input too large
        // ============================================================
        const estimateTokens = (obj: unknown) => Math.ceil(JSON.stringify(obj).length / 4);
        let preparedAnalyses = analysesWithAliases;
        
        let estimatedInputTokens = estimateTokens(preparedAnalyses) + 5000; // +5000 for prompt overhead
        console.log(`[generate-plans] Estimated input tokens: ${estimatedInputTokens}`);
        
        if (estimatedInputTokens > TOKEN_LIMIT) {
          console.log(`[generate-plans] Large input detected (${estimatedInputTokens} tokens) - applying truncation fallback`);
          
          // Score segments - supports BOTH old (v1) and new (v2-logic-sets) schemas
          // OLD v1: scene_change: boolean, energy_level: 0.0-1.0 float, action_level: string
          // NEW v2: scene_change_type: enum, energy_level: enum, action_and_motion_level: enum
          const calculateSegmentPriority = (seg: Record<string, unknown>): number => {
            let score = 0;
            const tags = seg.tags as Record<string, unknown> | undefined;
            const intensity = seg.intensity as Record<string, unknown> | undefined;
            
            // Handle BOTH scene_change schemas
            // OLD v1: scene_change: boolean
            // NEW v2: scene_change_type: enum string
            if (tags?.scene_change === true) score += 3;
            if (tags?.scene_change_type && tags.scene_change_type !== 'none') score += 3;
            
            // Handle BOTH energy_level schemas
            // OLD v1: energy_level: 0.0-1.0 float
            // NEW v2: energy_level: enum string ['very_low','low','medium','high','very_high']
            const energyRaw = intensity?.energy_level;
            if (typeof energyRaw === 'number') {
              // Old v1 float schema
              if (energyRaw >= 0.75) score += 2;      // high
              else if (energyRaw >= 0.45) score += 1; // medium
            } else if (typeof energyRaw === 'string') {
              // New v2 enum schema
              if (['very_high', 'high'].includes(energyRaw)) score += 2;
              else if (energyRaw === 'medium') score += 1;
            }
            
            // Handle BOTH action level schemas
            // OLD v1: action_level: 'low'|'medium'|'high'
            // NEW v2: action_and_motion_level: 5-value enum
            const actionLevel = (tags?.action_level || tags?.action_and_motion_level) as string | undefined;
            if (actionLevel === 'high' || actionLevel === 'very_high') score += 2;
            else if (actionLevel === 'medium') score += 1;
            
            // Handle BOTH visual emphasis schemas
            // OLD v1: visual_emphasis: 'face'|'product'|'action'|'environment'|'text_overlay'
            // NEW v2: visual_emphasis_type: enum with different values
            const emphasis = (tags?.visual_emphasis || tags?.visual_emphasis_type) as string | undefined;
            if (emphasis === 'face' || emphasis === 'facial_expression_peak' || 
                emphasis === 'product' || emphasis === 'product_clear_view') score += 2;
            else if (emphasis === 'action' || emphasis === 'gesture_peak') score += 1;
            
            return score;
          };
          
          // Track truncation stats for logging
          let totalOriginalSegments = 0;
          let totalFinalSegments = 0;
          let schemaStats = { start_time: 0, start_time_seconds: 0, end_time: 0, end_time_seconds: 0 };
          
          preparedAnalyses = analysesWithAliases.map(analysis => {
            const analysisRecord = analysis as Record<string, unknown>;
            const segments = analysisRecord.segments as Array<Record<string, unknown>> | undefined;
            if (!segments || !Array.isArray(segments)) return analysis;
            
            const originalSegmentsN = segments.length;
            totalOriginalSegments += originalSegmentsN;
            
            // Track schema field usage for debugging
            for (const seg of segments) {
              if ('start_time' in seg) schemaStats.start_time++;
              if ('start_time_seconds' in seg) schemaStats.start_time_seconds++;
              if ('end_time' in seg) schemaStats.end_time++;
              if ('end_time_seconds' in seg) schemaStats.end_time_seconds++;
            }
            
            // PER-CLIP SKIP GUARD: If clip already has ≤120 segments, skip reduction
            if (segments.length <= 120) {
              console.log(`[generate-plans] [Deploy:${DEPLOY_VERSION}] Clip ${analysisRecord.clip_id} has ${segments.length} segments - skipping segment reduction`);
              totalFinalSegments += segments.length;
              return { ...analysis, segments }; // Preserve exact expected output shape
            }
            
            try {
              // ============================================================
              // SCORE + SKELETON SAMPLING (replaces simple top-100)
              // ============================================================
              
              // 1. TOP 80 BY PRIORITY SCORE
              const scoredSegments = segments
                .map(seg => ({ seg, score: calculateSegmentPriority(seg) }))
                .sort((a, b) => b.score - a.score)
                .slice(0, 80)
                .map(x => x.seg);
              
              // 2. SKELETON SAMPLING (~40 evenly-spaced samples across timeline)
              // Get clip duration with fallback chain
              const clipMetadata = analysisRecord.clip_metadata as Record<string, unknown> | undefined;
              let clipDuration = 0;
              
              // Try to calculate max from segments using dual-schema helpers
              for (const seg of segments) {
                const endTime = getSegmentEndTime(seg);
                if (endTime > clipDuration) clipDuration = endTime;
              }
              
              // Fallback chain: total_duration_seconds → clip_duration_seconds → 300
              if (clipDuration <= 0 && clipMetadata?.total_duration_seconds) {
                clipDuration = Number(clipMetadata.total_duration_seconds) || 0;
              }
              if (clipDuration <= 0 && clipMetadata?.clip_duration_seconds) {
                clipDuration = Number(clipMetadata.clip_duration_seconds) || 0;
              }
              if (clipDuration <= 0) {
                clipDuration = 300; // Final fallback: 5 minutes
              }
              
              // Calculate sampling interval: clamp(duration/40, 5, 20)
      const rawInterval = clipDuration / 40;
      let interval = Math.max(5, Math.min(20, rawInterval));
      const maxSkeletonSamples = 120; // Hard cap

      // PERF POLISH: cap loop iterations to ≤ maxSkeletonSamples
      const expectedSamples = Math.ceil(clipDuration / interval);
      if (expectedSamples > maxSkeletonSamples) {
        interval = clipDuration / maxSkeletonSamples;
        interval = Math.max(5, interval); // defensive invariant
      }
              
              // Sort segments by start time for skeleton sampling (with stable tiebreaker)
              const sortedByTime = [...segments].sort((a, b) => {
                const ta = getSegmentStartTime(a);
                const tb = getSegmentStartTime(b);
                if (ta !== tb) return ta - tb;
                // Stable tiebreaker: segment_id, else dedupe key
                const idA = String(a.segment_id ?? `${Math.round(getSegmentStartTime(a)*100)}-${Math.round(getSegmentEndTime(a)*100)}`);
                const idB = String(b.segment_id ?? `${Math.round(getSegmentStartTime(b)*100)}-${Math.round(getSegmentEndTime(b)*100)}`);
                return idA.localeCompare(idB);
              });
              
              // O(n) pointer scan for skeleton sampling
              const skeleton: Array<Record<string, unknown>> = [];
              let lastPushedKey = '';
              let ptr = 0;
              let samplesCollected = 0;
              
              for (let t = 0; t <= clipDuration && samplesCollected < maxSkeletonSamples; t += interval) {
                // Advance pointer while next segment is closer to target time t
                while (
                  ptr + 1 < sortedByTime.length &&
                  getSegmentStartTime(sortedByTime[ptr + 1]) <= t
                ) {
                  ptr++;
                }
                
                // Choose closest of current and next
                let chosen = sortedByTime[ptr];
                if (ptr + 1 < sortedByTime.length) {
                  const currDist = Math.abs(getSegmentStartTime(sortedByTime[ptr]) - t);
                  const nextDist = Math.abs(getSegmentStartTime(sortedByTime[ptr + 1]) - t);
                  if (nextDist < currDist) {
                    chosen = sortedByTime[ptr + 1];
                  }
                }
                
                // Dedupe key: segment_id if present, else rounded start-end
                const chosenKey = String(
                  chosen.segment_id ?? 
                  `${Math.round(getSegmentStartTime(chosen)*100)}-${Math.round(getSegmentEndTime(chosen)*100)}`
                );
                
                // Skeleton duplicate guard
                if (chosenKey !== lastPushedKey) {
                  skeleton.push(chosen);
                  lastPushedKey = chosenKey;
                  samplesCollected++;
                }
              }
              
              // Skeleton non-empty guardrail: if skeleton is empty, add first and last segments
              if (skeleton.length === 0 && sortedByTime.length > 0) {
                skeleton.push(sortedByTime[0]);
                if (sortedByTime.length > 1) {
                  skeleton.push(sortedByTime[sortedByTime.length - 1]);
                }
              }
              
              // 3. MERGE + DEDUPE
              const seen = new Set<string>();
              const merged: Array<Record<string, unknown>> = [];
              
              for (const seg of [...scoredSegments, ...skeleton]) {
                const key = String(
                  seg.segment_id ?? 
                  `${Math.round(getSegmentStartTime(seg)*100)}-${Math.round(getSegmentEndTime(seg)*100)}`
                );
                if (!seen.has(key)) {
                  seen.add(key);
                  merged.push(seg);
                }
              }
              
              // 4. FINAL SORT by start time (with stable tiebreaker)
              const finalSegments = merged.sort((a, b) => {
                const ta = getSegmentStartTime(a);
                const tb = getSegmentStartTime(b);
                if (ta !== tb) return ta - tb;
                const idA = String(a.segment_id ?? `${Math.round(getSegmentStartTime(a)*100)}-${Math.round(getSegmentEndTime(a)*100)}`);
                const idB = String(b.segment_id ?? `${Math.round(getSegmentStartTime(b)*100)}-${Math.round(getSegmentEndTime(b)*100)}`);
                return idA.localeCompare(idB);
              });
              
              totalFinalSegments += finalSegments.length;
              
              console.log(`[generate-plans] [Deploy:${DEPLOY_VERSION}] Clip ${analysisRecord.clip_id}: ${originalSegmentsN} → ${finalSegments.length} segments (top80: ${scoredSegments.length}, skeleton: ${skeleton.length}, duration: ${clipDuration.toFixed(1)}s, interval: ${interval.toFixed(1)}s)`);
              
              return { ...analysis, segments: finalSegments };
              
            } catch (truncationError) {
              // TRY-CATCH FALLBACK: If anything fails, fall back to old top-100 behavior
              console.error(`[generate-plans] [Deploy:${DEPLOY_VERSION}] Truncation error for clip ${analysisRecord.clip_id}, falling back to top-100:`, truncationError);
              const fallbackSegments = segments
                .map(seg => ({ ...seg, _priority: calculateSegmentPriority(seg) }))
                .sort((a, b) => (b._priority as number) - (a._priority as number))
                .slice(0, 100)
                .map(({ _priority, ...seg }) => seg);
              totalFinalSegments += fallbackSegments.length;
              return { ...analysis, segments: fallbackSegments };
            }
          });
          
          // Accurate truncation logging
          const truncationApplied = totalFinalSegments < totalOriginalSegments;
          const newEstimate = estimateTokens(preparedAnalyses) + 5000;
          console.log(`[generate-plans] [Deploy:${DEPLOY_VERSION}] After truncation: ${newEstimate} tokens (reduced from ${estimatedInputTokens}), segments: ${totalOriginalSegments} → ${totalFinalSegments}, truncationApplied: ${truncationApplied}`);
          console.log(`[generate-plans] [Deploy:${DEPLOY_VERSION}] Schema detection: start_time=${schemaStats.start_time}, start_time_seconds=${schemaStats.start_time_seconds}, end_time=${schemaStats.end_time}, end_time_seconds=${schemaStats.end_time_seconds}`);
        }
        
        console.log(`[generate-plans] Prepared analyses with aliases:`, 
          preparedAnalyses.map(a => a.clip_id));

        // ============================================================
        // PHASE 2: CONTENT COHERENCE VALIDATION (Pre-Stage 2 Gate)
        // Warn if clip content doesn't match CTA
        // Now uses GoldenBrief contract and stores result on job
        //
        // DETERMINISM: We fetch project data once here and use that snapshot
        // throughout the coherence check. This avoids re-fetch drift where
        // fields could change between validation and plan generation.
        // ============================================================
        
        // Build GoldenBrief from Expert Mode fields (or use stored golden_brief if available)
        // SINGLE FETCH: This is the authoritative project snapshot for this job
        const { data: projectWithBrief } = await supabaseAdmin
          .from('projects')
          .select('golden_brief, call_to_action, video_type, target_platform, target_duration_seconds, tone')
          .eq('id', projectId)
          .single();
        
        // Use stored golden_brief if valid, otherwise build from expert mode fields
        let goldenBrief: GoldenBrief;
        const storedBrief = projectWithBrief?.golden_brief;
        const briefValidation = storedBrief ? validateGoldenBrief(storedBrief) : { valid: false, errors: [], warnings: [] };
        
        if (briefValidation.valid) {
          goldenBrief = storedBrief as GoldenBrief;
          console.log(`[generate-plans] Using stored golden_brief (v=${goldenBrief.golden_brief_version})`);
        } else {
          goldenBrief = buildGoldenBriefFromExpertMode({
            call_to_action: brief.call_to_action,
            video_type: brief.video_type,
            target_platform: brief.target_platform,
            target_duration_seconds: brief.target_duration_seconds,
            tone: brief.tone
          });
          console.log(`[generate-plans] Built golden_brief from expert mode (goal=${goldenBrief.goal_type})`);
        }
        
        // Run coherence check
        const coherenceCheck = validateContentCoherence(
          preparedAnalyses as Array<{ clip_id: string; clip_metadata?: { primary_subjects?: string[] } }>,
          { call_to_action: goldenBrief.cta_text }
        );
        console.log(`[generate-plans] Content coherence: score=${coherenceCheck.score.toFixed(2)}, pass=${coherenceCheck.pass}, subjects=${coherenceCheck.clipSubjects.slice(0, 5).join(', ')}`);
        
        // Check if blocking is enabled
        const coherenceBlockingFlag = await isKillSwitchActive(supabaseAdmin, 'coherence_blocking_enabled');
        const blockingEnabled = coherenceBlockingFlag.isActive;
        
        // Determine if we should block (for Phase 3 Step 2 - currently soft mode)
        const blockDecision = shouldBlockCoherence(
          coherenceCheck.score,
          coherenceCheck.clipSubjects,
          goldenBrief.cta_text,
          blockingEnabled
        );
        
        // Build coherence_result to store on job
        const coherenceResult = {
          score: coherenceCheck.score,
          pass: coherenceCheck.pass,
          clip_subjects: coherenceCheck.clipSubjects.slice(0, 20), // Cap for storage
          cta_keywords: coherenceCheck.ctaKeywords,
          cta_text: goldenBrief.cta_text,
          goal_type: goldenBrief.goal_type,
          warning: coherenceCheck.warning || null,
          should_block: blockDecision.block,
          block_reason: blockDecision.reason,
          is_generic_cta: isGenericCTA(goldenBrief.cta_text),
          checked_at: new Date().toISOString()
        };
        
        // Store coherence_result on job (always, even if passing)
        await supabaseAdmin
          .from('jobs')
          .update({ 
            coherence_result: coherenceResult,
            updated_at: new Date().toISOString()
          })
          .eq('id', job.id);
        
        console.log(`[generate-plans] Stored coherence_result: shouldBlock=${blockDecision.block}, reason="${blockDecision.reason}"`);
        
        if (!coherenceCheck.pass) {
          // Emit telemetry for mismatch (but don't block in Step 1 - just warn)
          emitPipelineEvent(supabaseAdmin, 'plan.coherence_warning', {
            project_id: projectId,
            user_id: userId || project.user_id,
            job_id: job.id,
            score: coherenceCheck.score,
            clip_subjects: coherenceCheck.clipSubjects.slice(0, 10).join(', '),
            cta_keywords: coherenceCheck.ctaKeywords.join(', '),
            should_block: blockDecision.block,
            block_reason: blockDecision.reason,
          });
          console.warn(`[generate-plans] COHERENCE WARNING: ${coherenceCheck.warning}`);
        }
        
        // PHASE 3 STEP 2 PLACEHOLDER: Hard blocking will be enabled here
        // For now (Step 1), we only store and warn - never block
        // When Step 2 is activated:
        // if (blockDecision.block) {
        //   await supabaseAdmin.from('jobs').update({ status: 'blocked_coherence', ... }).eq('id', job.id);
        //   return; // Exit without generating plans
        // }

        // Read num_variants and logic_set_id from the PROJECT in the database
        const { data: projectData, error: projectDataError } = await supabaseAdmin
          .from('projects')
          .select('num_variants, logic_set_id')
          .eq('id', projectId)
          .single();
        
        if (projectDataError) {
          throw new Error(`Failed to fetch project: ${projectDataError.message}`);
        }
        
        const numVariants = projectData?.num_variants || brief.num_variants || 1;
        console.log(`[generate-plans] Generating ${numVariants} variant(s) IN PARALLEL`);

        // ============================================================
        // LOGIC SET: Fetch creative direction from logic_sets
        // Three-layer fallback: selected → default → hardcoded constant
        // Also store processed_logic for Phase 3 rule validation
        // ============================================================
        let creativeDirection: string | undefined;
        let activeLogicSet: ProcessedLogicSet | null = null; // For Phase 3 rule validation
        
        if (projectData?.logic_set_id) {
          // Try to fetch the selected logic set
          const { data: logicSet, error: logicSetError } = await supabaseAdmin
            .from('logic_sets')
            .select('processed_logic, name')
            .eq('id', projectData.logic_set_id)
            .eq('is_active', true)
            .single();
          
          if (logicSetError) {
            console.warn(`[generate-plans] Failed to fetch selected logic set: ${logicSetError.message}`);
          } else if (logicSet?.processed_logic?.injection_text) {
            creativeDirection = logicSet.processed_logic.injection_text;
            activeLogicSet = logicSet.processed_logic as ProcessedLogicSet;
            console.log(`[generate-plans] Using logic set: "${logicSet.name}"`);
          } else {
            console.warn(`[generate-plans] Selected logic set missing injection_text`);
          }
        }
        
        // Fallback: fetch default logic set if no selected or selected failed
        if (!creativeDirection) {
          const { data: defaultSet, error: defaultError } = await supabaseAdmin
            .from('logic_sets')
            .select('processed_logic, name')
            .eq('is_default', true)
            .eq('is_active', true)
            .single();
          
          if (defaultError) {
            console.warn(`[generate-plans] Failed to fetch default logic set: ${defaultError.message}`);
            console.log(`[generate-plans] Using hardcoded fallback creative direction`);
          } else if (defaultSet?.processed_logic?.injection_text) {
            creativeDirection = defaultSet.processed_logic.injection_text;
            activeLogicSet = defaultSet.processed_logic as ProcessedLogicSet;
            console.log(`[generate-plans] Using default logic set: "${defaultSet.name}"`);
          } else {
            console.log(`[generate-plans] Default logic set missing injection_text, using hardcoded fallback`);
          }
        }
        // If still undefined, vertexClient.buildStage2Prompt will use hardcoded constant

        // NOTE: We intentionally do NOT delete old edit plans here anymore.
        // Old plans and their outputs remain accessible so users can view previous renders
        // while new plans are being generated. The frontend groups outputs by version/timestamp.

        // ============================================================
        // OPTIMAL: Map aliases back to UUIDs after Gemini returns
        // ============================================================
        // This is O(1) lookup and 100% reliable - no fuzzy matching needed!
        const mapAliasesToUuids = (editPlan: Record<string, unknown>): Record<string, unknown> => {
          const segments = editPlan.timeline_segments as Array<{ clip_id: string }> | undefined;
          if (!segments || !Array.isArray(segments)) {
            return editPlan;
          }
          
          const mappedSegments = segments.map((seg, idx) => {
            const alias = seg.clip_id;
            
            // Direct lookup from alias map - O(1)
            if (aliasToUuid.has(alias)) {
              const realUuid = aliasToUuid.get(alias)!;
              console.log(`[generate-plans] Mapping alias: ${alias} -> ${realUuid}`);
              return { ...seg, clip_id: realUuid };
            }
            
            // Fallback: Try to extract letter from alias (e.g., "CLIP_A" -> index 0)
            const letterMatch = alias.match(/CLIP_([A-Z])/i);
            if (letterMatch) {
              const clipIndex = letterMatch[1].toUpperCase().charCodeAt(0) - 65; // A=0, B=1, etc.
              if (clipIndex >= 0 && clipIndex < clips.length) {
                console.log(`[generate-plans] Mapping alias by letter: ${alias} -> ${clips[clipIndex].id}`);
                return { ...seg, clip_id: clips[clipIndex].id };
              }
            }
            
            // Ultimate fallback: use clip at segment index
            const fallbackClip = clips[idx % clips.length];
            console.warn(`[generate-plans] Unknown alias "${alias}" at segment ${idx}, falling back to ${fallbackClip.id}`);
            return { ...seg, clip_id: fallbackClip.id };
          });
          
          return { ...editPlan, timeline_segments: mappedSegments };
        };

        // Generate ALL variants in PARALLEL using Promise.allSettled
        // Create a batch timestamp to uniquely identify this generation session
        const batchTimestamp = new Date().toISOString().slice(0, 16).replace('T', ' '); // "2025-01-15 14:30"
        console.log(`[generate-plans] Batch timestamp: ${batchTimestamp}`);
        
        const variantPromises = Array.from({ length: numVariants }, async (_, i) => {
          // Include batch timestamp in variant label for unique identification across generations
          const variantLabel = `v${i + 1} • ${batchTimestamp}`;
          
          // CHECK FOR CANCELLATION before starting expensive Gemini call
          const { data: currentJob } = await supabaseAdmin
            .from('jobs')
            .select('status')
            .eq('id', job.id)
            .single();
          
          if (currentJob?.status === 'cancelled') {
            console.log(`[generate-plans] Job cancelled, skipping ${variantLabel}`);
            throw new Error('Job cancelled: Project may have been deleted');
          }
          
          console.log(`[generate-plans] Starting ${variantLabel}...`);

          // Call Gemini with ALIASES (not UUIDs) to prevent mistyping
          // Pass creativeDirection from logic set (or undefined for default)
          let editPlan = await withTimeout(
            generateEditPlanWithGemini({
              brief: {
                video_type: brief.video_type || 'general',
                target_platform: brief.target_platform || 'general',
                target_duration_seconds: brief.target_duration_seconds || 60,
                tone: brief.tone || 'neutral',
                call_to_action: brief.call_to_action || ''
              },
              analyses: analysesWithAliases, // Use aliases, not UUIDs!
              variant_hint: variantLabel,
              creativeDirection, // From logic set or undefined for default
            }, stage2Model ? { model: stage2Model } : undefined),
            STAGE2_VARIANT_TIMEOUT_MS,
            `Generate edit plan ${variantLabel}`
          );
          
          // CRITICAL: Map aliases back to real UUIDs - simple O(1) lookup
          editPlan = mapAliasesToUuids(editPlan as Record<string, unknown>);

          // ============================================================
          // FIX: Validate timeline segments against clip analyses
          // This prevents black frames by filtering out invalid segments
          // ============================================================
          const timelineSegs = (editPlan as { timeline_segments?: Array<{ 
            clip_id: string; 
            segment_id: string;
            use_from_clip_start: number;
            use_from_clip_end: number;
          }> }).timeline_segments;
          
          if (timelineSegs && Array.isArray(timelineSegs)) {
            // Build clip duration map from analyses
            const clipDurationMap = new Map<string, number>();
            for (const analysis of analyses) {
              const analysisData = analysis.analysis_json as { 
                clip_metadata?: { total_duration_seconds?: number; clip_duration_seconds?: number };
                segments?: Array<Record<string, unknown>>;
              };
              
              // Calculate max duration from segments using dual-schema helper (most reliable)
              let maxDuration = 0;
              if (analysisData?.segments) {
                for (const seg of analysisData.segments) {
                  const endTime = getSegmentEndTime(seg);
                  if (endTime > maxDuration) {
                    maxDuration = endTime;
                  }
                }
              }
              // Fallback chain: total_duration_seconds → clip_duration_seconds
              if (!maxDuration && analysisData?.clip_metadata?.total_duration_seconds) {
                maxDuration = analysisData.clip_metadata.total_duration_seconds;
              }
              if (!maxDuration && analysisData?.clip_metadata?.clip_duration_seconds) {
                maxDuration = analysisData.clip_metadata.clip_duration_seconds;
              }
              if (maxDuration > 0) {
                clipDurationMap.set(analysis.clip_id, maxDuration);
              }
            }
            
            // Validate and log any out-of-bounds segments
            for (let i = 0; i < timelineSegs.length; i++) {
              const seg = timelineSegs[i];
              const maxDuration = clipDurationMap.get(seg.clip_id);
              if (maxDuration && seg.use_from_clip_end > maxDuration) {
                console.warn(`[generate-plans] Segment ${i} references ${seg.use_from_clip_end.toFixed(1)}s but clip max is ${maxDuration.toFixed(1)}s - Shotstack will cap this`);
              }
            }
          }

          // ============================================================
          // PHASE 3: LOGIC SET RULE ENFORCEMENT (Post-Gemini Validation)
          // Validate edit plan against MUST rules from logic set
          // ============================================================
          if (activeLogicSet?.structured?.beats) {
            const analysisMap = new Map(
              analyses.map(a => [a.clip_id, a.analysis_json as { segments?: Array<Record<string, unknown>> }])
            );
            const ruleCheck = validateEditPlanAgainstRules(
              editPlan as { timeline_segments?: Array<{ beat_id?: string; clip_id: string; segment_id: string }> },
              analysisMap,
              activeLogicSet
            );
            
            console.log(`[generate-plans] Rule compliance for ${variantLabel}: compliant=${ruleCheck.compliant}, violations=${ruleCheck.violations.length}`);
            
            if (ruleCheck.violations.length > 0) {
              emitPipelineEvent(supabaseAdmin, 'plan.rule_violations', {
                project_id: projectId,
                user_id: userId || project.user_id,
                job_id: job.id,
                variant: variantLabel,
                violation_count: ruleCheck.violations.length,
                must_violations: ruleCheck.violations.filter(v => v.severity === 'must').length,
                violations_sample: JSON.stringify(ruleCheck.violations.slice(0, 3)),
              });
            }
          }

          // This prevents inserting plans when user clicked Stop during API call
          const { data: postGeminiJobCheck } = await supabaseAdmin
            .from('jobs')
            .select('status')
            .eq('id', job.id)
            .single();
          
          if (postGeminiJobCheck?.status === 'cancelled') {
            console.log(`[generate-plans] Job cancelled after Gemini call, discarding ${variantLabel}`);
            throw new Error('Job cancelled by user');
          }

          // Insert the edit plan
          const { error: insertError } = await supabaseAdmin
            .from('edit_plans')
            .insert({
              project_id: projectId,
              variant_label: variantLabel,
              edit_plan_json: editPlan
            });

          if (insertError) {
            throw new Error(`Failed to save edit plan: ${insertError.message}`);
          }

          console.log(`[generate-plans] Successfully generated ${variantLabel}`);
          return variantLabel;
        });

        // Wait for all variants to complete (or fail)
        const results = await Promise.allSettled(variantPromises);
        
        let successCount = 0;
        let errorCount = 0;
        const errors: string[] = [];

        results.forEach((result, i) => {
          const variantLabel = `variant_${i + 1}`;
          if (result.status === 'fulfilled') {
            successCount++;
          } else {
            errorCount++;
            const errorMsg = result.reason instanceof Error ? result.reason.message : 'Unknown error';
            errors.push(`${variantLabel}: ${errorMsg}`);
            console.error(`[generate-plans] Failed to generate ${variantLabel}:`, result.reason);
          }
        });

        // Update job status based on results
        const finalStatus = errorCount === numVariants ? 'failed' : 'complete';
        const errorMessage = errors.length > 0 ? errors.join('; ') : null;
        const planDurationMs = Date.now() - planStartTime;

        // ENTERPRISE WARM-UP: Pre-warm compositor instances before Stage 3 starts
        // Warm successCount + 2 instances to account for Cloud Run routing uncertainty
        // This ensures enough warm instances even if some don't receive traffic
        // Await with timeout to ensure logs are flushed and telemetry is emitted
        if (finalStatus === 'complete' && successCount > 0) {
          // Warm extra instances: successCount + 2, capped at 15
          const instancesNeeded = Math.min(successCount + 2, 15);
          console.log(`[generate-plans] Pre-warming ${instancesNeeded} compositor instances for ${successCount} renders (+ 2 buffer for Cloud Run routing)`);
          const warmupStart = Date.now();
          try {
            const warmupResult = await Promise.race([
              warmCompositor(instancesNeeded, 'generate_plans', projectId),
              new Promise<{ triggered: boolean; reason: string }>(resolve => 
                setTimeout(() => resolve({ triggered: false, reason: 'timeout' }), 5000)
              )
            ]);
            console.log(`[generate-plans] Warm-up completed in ${Date.now() - warmupStart}ms:`, JSON.stringify(warmupResult));
          } catch (e) {
            console.log(`[generate-plans] Warm-up error (non-blocking):`, e);
          }
        }

        await supabaseAdmin
          .from('jobs')
          .update({ 
            status: finalStatus, 
            error: errorMessage,
            updated_at: new Date().toISOString() 
          })
          .eq('id', job.id);

        // Emit terminal lifecycle event
        if (finalStatus === 'complete') {
          emitTerminalEvent(supabaseAdmin, 'plan.complete', {
            correlation_id: job.id,
            correlation_type: 'plan',
            project_id: projectId,
            user_id: userId || project.user_id,
            job_id: job.id,
            terminal_reason: 'complete',
            duration_ms: planDurationMs,
            variants: successCount,
          });
        } else {
          emitTerminalEvent(supabaseAdmin, 'plan.failed', {
            correlation_id: job.id,
            correlation_type: 'plan',
            project_id: projectId,
            user_id: userId || project.user_id,
            job_id: job.id,
            terminal_reason: 'failed',
            duration_ms: planDurationMs,
            error_message: errorMessage || 'All variants failed',
          });
        }

        console.log(`[generate-plans] Job ${job.id} finished: ${finalStatus} (${successCount} success, ${errorCount} errors)`);

      } catch (error) {
        const planDurationMs = Date.now() - planStartTime;
        const errorMsg = error instanceof Error ? error.message : 'Unknown error';
        
        console.error('[generate-plans] Background processing error:', error);
        await supabaseAdmin
          .from('jobs')
          .update({ 
            status: 'failed', 
            error: errorMsg,
            updated_at: new Date().toISOString() 
          })
          .eq('id', job.id);
          
        // Emit terminal failure event
        emitTerminalEvent(supabaseAdmin, 'plan.failed', {
          correlation_id: job.id,
          correlation_type: 'plan',
          project_id: projectId,
          user_id: userId || project.user_id,
          job_id: job.id,
          terminal_reason: 'failed',
          duration_ms: planDurationMs,
          error_message: errorMsg,
        });
      }
    };

    // Run processing in background
    EdgeRuntime.waitUntil(processPlans());

    // Return immediately with job info
    return new Response(
      JSON.stringify({ 
        message: 'Plan generation job created',
        jobId: job.id,
        status: 'pending'
      }),
      { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );

  } catch (error) {
    console.error('[generate-plans] Error:', error);
    return new Response(
      JSON.stringify({ error: error instanceof Error ? error.message : 'Internal server error' }),
      { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }
});
