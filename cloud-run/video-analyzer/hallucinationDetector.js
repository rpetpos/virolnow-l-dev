/**
 * Hallucination Detection System
 * 
 * Detects suspicious Gemini analysis results that may indicate the model
 * analyzed wrong/cached video content instead of the actual clip.
 * 
 * Admin-only observability - no user-facing impact.
 * Results are logged to cloud_run_logs for admin visibility.
 */

import { createClient } from '@supabase/supabase-js';

// Environment-configurable thresholds
const TOKEN_RATIO_THRESHOLD = parseFloat(process.env.HALLUCINATION_TOKEN_RATIO || '0.5');
const SCORE_THRESHOLD = parseFloat(process.env.HALLUCINATION_SCORE_THRESHOLD || '0.5');
const DETECTION_ENABLED = process.env.HALLUCINATION_DETECTION_ENABLED !== 'false'; // Enabled by default

// Supabase client for cross-clip queries
const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
const supabase = SUPABASE_URL && SUPABASE_SERVICE_ROLE_KEY 
  ? createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)
  : null;

// Known hallucination patterns - generic/placeholder subjects
const GENERIC_SUBJECT_PATTERNS = [
  'animated graphics',
  'motion graphics',
  'tech graphics',
  'data visualization',
  'abstract visuals',
  'placeholder',
  'stock footage',
  'generic video',
  'test pattern',
  'color bars'
];

/**
 * Main hallucination detection function
 * 
 * @param {Object} options Detection options
 * @param {string} options.clipId The clip being analyzed
 * @param {string} options.projectId The project containing the clip
 * @param {Object} options.analysisResult The Gemini analysis result
 * @param {number} options.durationSeconds Video duration in seconds
 * @param {number} [options.tokenCount] Optional token count from Gemini response
 * @returns {Promise<{suspicious: boolean, score: number, reasons: string[]}>}
 */
export async function detectHallucination(options) {
  const {
    clipId,
    projectId,
    analysisResult,
    durationSeconds,
    tokenCount
  } = options;

  // Kill switch check
  if (!DETECTION_ENABLED) {
    return { suspicious: false, score: 0, reasons: ['detection_disabled'] };
  }

  const reasons = [];
  let suspicionScore = 0;

  // Check 1: Token count validation (if available)
  if (tokenCount !== undefined && durationSeconds > 0) {
    const tokenCheck = checkTokenCount(tokenCount, durationSeconds);
    if (tokenCheck.suspicious) {
      reasons.push(tokenCheck.reason);
      suspicionScore += tokenCheck.weight;
    }
  }

  // Check 2: Generic/placeholder subjects
  const subjectCheck = checkGenericSubjects(analysisResult);
  if (subjectCheck.suspicious) {
    reasons.push(...subjectCheck.reasons);
    suspicionScore += subjectCheck.weight;
  }

  // Check 3: Segment description entropy
  const entropyCheck = checkDescriptionEntropy(analysisResult);
  if (entropyCheck.suspicious) {
    reasons.push(entropyCheck.reason);
    suspicionScore += entropyCheck.weight;
  }

  // Check 4: Cross-clip consistency (async DB query)
  if (supabase && projectId) {
    try {
      const crossClipCheck = await checkCrossClipConsistency(
        clipId, 
        projectId, 
        analysisResult?.clip_metadata?.primary_subjects || []
      );
      if (crossClipCheck.suspicious) {
        reasons.push(crossClipCheck.reason);
        suspicionScore += crossClipCheck.weight;
      }
    } catch (error) {
      // Log but don't fail - cross-clip check is optional
      console.warn(`[HallucinationDetector] Cross-clip check failed: ${error.message}`);
    }
  }

  // Clamp score to 0-1 range
  const finalScore = Math.min(1.0, Math.max(0, suspicionScore));

  return {
    suspicious: finalScore >= SCORE_THRESHOLD,
    score: finalScore,
    reasons
  };
}

/**
 * Check if token count is suspiciously low
 * Expected: ~263 tokens/second of video content
 */
function checkTokenCount(actualTokens, durationSeconds) {
  const expectedTokens = durationSeconds * 263;
  const ratio = actualTokens / expectedTokens;

  if (ratio < TOKEN_RATIO_THRESHOLD) {
    return {
      suspicious: true,
      reason: `token_count_low: ${actualTokens} tokens (${(ratio * 100).toFixed(0)}% of expected ${Math.round(expectedTokens)})`,
      weight: 0.3
    };
  }

  return { suspicious: false };
}

/**
 * Check for generic/placeholder subjects that indicate hallucination
 */
function checkGenericSubjects(analysisResult) {
  const subjects = analysisResult?.clip_metadata?.primary_subjects || [];
  const subjectsLower = subjects.map(s => String(s).toLowerCase()).join(' ');
  
  const matchedPatterns = [];
  
  for (const pattern of GENERIC_SUBJECT_PATTERNS) {
    if (subjectsLower.includes(pattern.toLowerCase())) {
      matchedPatterns.push(pattern);
    }
  }

  if (matchedPatterns.length > 0) {
    return {
      suspicious: true,
      reasons: matchedPatterns.map(p => `generic_subject: "${p}"`),
      weight: 0.2 * matchedPatterns.length // More patterns = more suspicious
    };
  }

  return { suspicious: false, reasons: [], weight: 0 };
}

/**
 * Calculate Shannon entropy of segment descriptions
 * High entropy with high unique ratio = potentially hallucinated content
 * 
 * Real video: Repetitive descriptions (same subject, same actions)
 * Hallucinated: Random, varied descriptions with no consistency
 */
function checkDescriptionEntropy(analysisResult) {
  const segments = analysisResult?.segments || [];
  
  // Need enough segments to measure entropy
  if (segments.length < 4) {
    return { suspicious: false };
  }

  // Extract descriptions and significant words
  const descriptions = segments.map(s => String(s.description || '').toLowerCase());
  const allWords = descriptions.join(' ').split(/\s+/).filter(w => w.length > 3);
  
  if (allWords.length < 10) {
    return { suspicious: false };
  }

  // Calculate word frequency
  const wordFreq = {};
  for (const word of allWords) {
    wordFreq[word] = (wordFreq[word] || 0) + 1;
  }

  // Calculate Shannon entropy
  const totalWords = allWords.length;
  const uniqueWords = Object.keys(wordFreq).length;
  let entropy = 0;

  for (const word in wordFreq) {
    const p = wordFreq[word] / totalWords;
    entropy -= p * Math.log2(p);
  }

  // Normalize entropy (0-1 scale based on theoretical maximum)
  const maxEntropy = Math.log2(uniqueWords);
  const normalizedEntropy = maxEntropy > 0 ? entropy / maxEntropy : 0;

  // Calculate unique ratio
  const uniqueRatio = uniqueWords / totalWords;

  // High entropy + high unique ratio = suspicious
  // Normal videos have lower entropy (repetitive descriptions)
  if (normalizedEntropy > 0.9 && uniqueRatio > 0.7) {
    return {
      suspicious: true,
      reason: `high_entropy: ${normalizedEntropy.toFixed(2)} (unique ratio: ${(uniqueRatio * 100).toFixed(0)}%)`,
      weight: 0.25
    };
  }

  return { suspicious: false };
}

/**
 * Check consistency with other clips in the same project
 * Most users upload related content (all about same product, same topic)
 * Zero overlap in subjects = suspicious
 */
async function checkCrossClipConsistency(clipId, projectId, currentSubjects) {
  if (!currentSubjects || currentSubjects.length === 0) {
    return { suspicious: false };
  }

  // Query other analyzed clips in the same project
  const { data: otherClips, error } = await supabase
    .from('clip_analysis')
    .select('clip_id, analysis_json')
    .eq('clip_id', supabase.rpc ? undefined : undefined) // Placeholder for join
    .limit(10);

  // Actually query through clips table
  const { data: projectClips, error: clipError } = await supabase
    .from('clips')
    .select('id')
    .eq('project_id', projectId)
    .eq('status', 'analyzed')
    .neq('id', clipId)
    .limit(10);

  if (clipError || !projectClips || projectClips.length === 0) {
    // No other clips to compare against
    return { suspicious: false };
  }

  const clipIds = projectClips.map(c => c.id);
  
  const { data: analyses, error: analysisError } = await supabase
    .from('clip_analysis')
    .select('clip_id, analysis_json')
    .in('clip_id', clipIds);

  if (analysisError || !analyses || analyses.length === 0) {
    return { suspicious: false };
  }

  // Collect all subjects from other clips
  const otherSubjects = new Set();
  for (const analysis of analyses) {
    const subjects = analysis.analysis_json?.clip_metadata?.primary_subjects || [];
    for (const subject of subjects) {
      otherSubjects.add(String(subject).toLowerCase());
    }
  }

  if (otherSubjects.size === 0) {
    return { suspicious: false };
  }

  // Check for overlap
  const currentSubjectsLower = currentSubjects.map(s => String(s).toLowerCase());
  const hasOverlap = currentSubjectsLower.some(s => otherSubjects.has(s));

  // Also check for partial matches (e.g., "puppy" vs "puppies")
  const hasPartialOverlap = currentSubjectsLower.some(current => 
    Array.from(otherSubjects).some(other => 
      current.includes(other) || other.includes(current)
    )
  );

  if (!hasOverlap && !hasPartialOverlap && otherSubjects.size >= 2) {
    return {
      suspicious: true,
      reason: `cross_clip_mismatch: subjects [${currentSubjects.slice(0, 3).join(', ')}] have no overlap with project subjects [${Array.from(otherSubjects).slice(0, 3).join(', ')}]`,
      weight: 0.35
    };
  }

  return { suspicious: false };
}

/**
 * Build a hallucination flag object to embed in analysis_json
 */
export function buildHallucinationFlag(result) {
  if (!result.suspicious) {
    return null;
  }

  return {
    detected: true,
    score: result.score,
    reasons: result.reasons,
    detected_at: new Date().toISOString(),
    thresholds: {
      token_ratio: TOKEN_RATIO_THRESHOLD,
      score: SCORE_THRESHOLD
    }
  };
}

console.log(`[HallucinationDetector] Initialized - enabled: ${DETECTION_ENABLED}, score_threshold: ${SCORE_THRESHOLD}, token_ratio: ${TOKEN_RATIO_THRESHOLD}`);
