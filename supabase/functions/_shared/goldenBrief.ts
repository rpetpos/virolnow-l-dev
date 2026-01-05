/**
 * Golden Brief - Canonical Contract for Stage 2
 * 
 * This module defines the single source of truth for the brief format that
 * Stage 2 (plan generation) consumes. Both Smart Mode and Expert Mode
 * must map to this contract.
 * 
 * @module _shared/goldenBrief
 */

// =============================================
// STRICT TYPED ENUMS (with fallbacks)
// =============================================

export const GOAL_TYPES = [
  'drive_website_visits',
  'generate_leads',
  'book_calls',
  'get_app_downloads',
  'increase_awareness',
  'sell_product',
  'other'
] as const;

export const OFFER_TYPES = [
  'none',
  'discount',
  'free_trial',
  'free_shipping',
  'bonus',
  'limited_time',
  'money_back_guarantee',
  'other'
] as const;

export const PLATFORMS = [
  'tiktok',
  'instagram_reels',
  'instagram',
  'youtube_shorts',
  'youtube',
  'facebook',
  'twitter',
  'linkedin',
  'general'
] as const;

export const VIDEO_TYPES = [
  'direct_response_ad',
  'product_demo',
  'testimonial',
  'educational',
  'tutorial',
  'brand_story',
  'ugc_style',
  'promo',
  'vlog',
  'review',
  'story',
  'general'
] as const;

export const TONES = [
  'professional',
  'casual',
  'energetic',
  'calm',
  'humorous',
  'funny',
  'serious',
  'dramatic',
  'inspirational',
  'neutral'
] as const;

// Brand categories for claims policy
export const BRAND_CATEGORIES = [
  'health',
  'finance',
  'legal',
  'technology',
  'ecommerce',
  'education',
  'entertainment',
  'food_beverage',
  'travel',
  'real_estate',
  'other'
] as const;

// =============================================
// TYPE DEFINITIONS
// =============================================

export type GoalType = typeof GOAL_TYPES[number];
export type OfferType = typeof OFFER_TYPES[number];
export type Platform = typeof PLATFORMS[number];
export type VideoType = typeof VIDEO_TYPES[number];
export type Tone = typeof TONES[number];
export type BrandCategory = typeof BRAND_CATEGORIES[number];

export interface BrandContext {
  brand_name?: string | null;
  brand_description?: string | null;
  value_propositions?: string[];
  target_audience?: string | null;
  unique_selling_points?: string[];
}

export interface Offer {
  type: OfferType;
  details: string;  // Required, empty string when none
}

export interface ClaimsPolicy {
  allow_sensitive_claims: boolean;
  prohibited_phrases: string[];
  required_disclaimer?: string | null;
}

export interface ConfidenceScores {
  cta: number;       // 0-1
  brand: number;     // 0-1
  creative_angle: number; // 0-1
  overall: number;   // 0-1
}

/**
 * The canonical GoldenBrief contract
 * 
 * This is the ONLY format that Stage 2 should consume.
 * All brief sources (Smart Mode, Expert Mode) must map to this structure.
 */
export interface GoldenBrief {
  // Version (for schema evolution)
  golden_brief_version: 'v1';
  
  // Goal (constrained enum + fallback)
  goal_type: GoalType;
  goal_other_text?: string | null;  // Only used when goal_type is 'other'
  
  // CTA (required, max 140 chars, normalized)
  cta_text: string;
  
  // Offer (structured, required - use type: 'none' if no offer)
  offer: Offer;
  
  // Platform & Format (typed enums)
  platform: Platform;
  target_duration_seconds: number;
  video_type: VideoType;
  tone: Tone;
  
  // Brand Context (for informed script generation)
  brand_context: BrandContext;
  
  // Creative Direction (required for specificity)
  creative_angle: string | null;  // Required in synthesis, may be null during backfill
  proof_points: string[];         // 0-3 items, required array
  
  // Safety & Compliance
  claims_policy: ClaimsPolicy;
  
  // Confidence & Metadata
  confidence_scores: ConfidenceScores;
  created_at: string;
  updated_at: string;
}

// =============================================
// DEFAULT VALUES
// =============================================

/**
 * Default prohibited phrases for claims policy
 * Always populated, never empty
 */
export const DEFAULT_PROHIBITED_PHRASES: string[] = [
  'guaranteed',
  'miracle',
  'cure',
  'risk-free',
  '100%',
  'instant results',
  'no risk',
  'proven results',
  'scientifically proven',
  'doctor recommended'
];

/**
 * Category-specific prohibited phrases
 */
export const CATEGORY_PROHIBITED_PHRASES: Record<string, string[]> = {
  health: [
    'cure',
    'heal',
    'treat',
    'diagnose',
    'medical',
    'FDA approved',
    'clinically proven',
    'weight loss guaranteed'
  ],
  finance: [
    'guaranteed returns',
    'risk-free investment',
    'get rich quick',
    'financial freedom',
    'passive income guaranteed',
    'no money down'
  ],
  legal: [
    'guaranteed outcome',
    'guaranteed settlement',
    'win your case'
  ]
};

/**
 * Category-specific required disclaimers
 */
export const CATEGORY_DISCLAIMERS: Record<string, string> = {
  health: 'These statements have not been evaluated by the FDA. This product is not intended to diagnose, treat, cure, or prevent any disease.',
  finance: 'Investment involves risk. Past performance does not guarantee future results.',
  legal: 'Results may vary. Prior results do not guarantee a similar outcome.'
};

/**
 * Generic CTAs that should not trigger coherence blocking
 */
export const GENERIC_CTAS: string[] = [
  'learn more',
  'get started',
  'sign up',
  'try now',
  'click here',
  'shop now',
  'buy now',
  'subscribe',
  'join now',
  'discover more'
];

// =============================================
// BUILDER FUNCTIONS
// =============================================

/**
 * Builds the claims policy with defaults and category-aware additions
 */
export function buildClaimsPolicy(
  brandCategory?: BrandCategory | null,
  customProhibited?: string[],
  allowSensitiveClaims = false,
  customDisclaimer?: string | null
): ClaimsPolicy {
  // Start with defaults
  const prohibitedPhrases = [...DEFAULT_PROHIBITED_PHRASES];
  
  // Add category-specific phrases
  if (brandCategory && CATEGORY_PROHIBITED_PHRASES[brandCategory]) {
    prohibitedPhrases.push(...CATEGORY_PROHIBITED_PHRASES[brandCategory]);
  }
  
  // Add any custom prohibited phrases
  if (customProhibited && customProhibited.length > 0) {
    prohibitedPhrases.push(...customProhibited);
  }
  
  // Deduplicate
  const uniquePhrases = [...new Set(prohibitedPhrases.map(p => p.toLowerCase()))];
  
  // Get disclaimer
  let requiredDisclaimer = customDisclaimer ?? null;
  if (!requiredDisclaimer && brandCategory && CATEGORY_DISCLAIMERS[brandCategory]) {
    requiredDisclaimer = CATEGORY_DISCLAIMERS[brandCategory];
  }
  
  return {
    allow_sensitive_claims: allowSensitiveClaims,
    prohibited_phrases: uniquePhrases,
    required_disclaimer: requiredDisclaimer
  };
}

// =============================================
// CTA NORMALIZATION
// =============================================

const CTA_MAX_LENGTH = 140;

/**
 * Normalizes CTA text: trim, collapse whitespace, cap length
 * Returns null if CTA is effectively empty/placeholder
 */
export function normalizeCTA(cta: string | null | undefined): { text: string; isValid: boolean } {
  if (!cta) {
    return { text: 'Learn more', isValid: false };
  }
  
  // Trim and collapse whitespace
  let normalized = cta.trim().replace(/\s+/g, ' ');
  
  // Reject obvious placeholders
  const placeholders = ['.', '..', '...', '-', '_', 'n/a', 'na', 'none', 'tbd', 'todo'];
  if (placeholders.includes(normalized.toLowerCase())) {
    return { text: 'Learn more', isValid: false };
  }
  
  // Cap length
  if (normalized.length > CTA_MAX_LENGTH) {
    normalized = normalized.slice(0, CTA_MAX_LENGTH - 3) + '...';
  }
  
  // Check if effectively empty after normalization
  if (normalized.length === 0) {
    return { text: 'Learn more', isValid: false };
  }
  
  return { text: normalized, isValid: true };
}

/**
 * Infers goal type from video_type when not explicitly set
 */
function inferGoalFromVideoType(videoType: VideoType): GoalType {
  switch (videoType) {
    case 'direct_response_ad':
    case 'promo':
      return 'sell_product';
    case 'product_demo':
    case 'review':
      return 'increase_awareness';
    case 'testimonial':
    case 'ugc_style':
      return 'generate_leads';
    case 'educational':
    case 'tutorial':
      return 'increase_awareness';
    case 'brand_story':
      return 'increase_awareness';
    default:
      return 'increase_awareness';
  }
}

/**
 * Builds a GoldenBrief from Expert Mode project fields
 * Maps existing scattered fields into canonical contract
 * 
 * NOTE: goal_type defaults to 'increase_awareness' (or inferred from video_type)
 * NOT 'other' with CTA as goal text. Goal != CTA.
 */
export function buildGoldenBriefFromExpertMode(project: {
  call_to_action?: string | null;
  video_type?: string | null;
  target_platform?: string | null;
  target_duration_seconds?: number | null;
  tone?: string | null;
}): GoldenBrief {
  const now = new Date().toISOString();
  
  // Validate and coerce enums with fallbacks
  const platform = validateEnum(project.target_platform, PLATFORMS, 'general');
  const videoType = validateEnum(project.video_type, VIDEO_TYPES, 'general');
  const tone = validateEnum(project.tone, TONES, 'neutral');
  
  // Normalize CTA with validation
  const { text: ctaText, isValid: ctaIsValid } = normalizeCTA(project.call_to_action);
  const ctaConfidence = ctaIsValid ? 1.0 : 0.2;
  
  // Infer goal from video_type (NOT from CTA)
  const goalType = inferGoalFromVideoType(videoType);
  
  return {
    golden_brief_version: 'v1',
    goal_type: goalType,
    goal_other_text: null,  // Only set when goal_type is explicitly 'other' with user input
    cta_text: ctaText,
    offer: { type: 'none', details: '' },
    platform,
    target_duration_seconds: project.target_duration_seconds ?? 60,
    video_type: videoType,
    tone,
    brand_context: {
      brand_name: null,
      brand_description: null,
      value_propositions: []
    },
    creative_angle: null,
    proof_points: [],
    claims_policy: buildClaimsPolicy(),
    confidence_scores: {
      cta: ctaConfidence,
      brand: 0.0,
      creative_angle: 0.0,
      overall: ctaConfidence * 0.6 // CTA weighs 60% in expert mode
    },
    created_at: now,
    updated_at: now
  };
}

/**
 * Validates a value against an enum array, returning fallback if invalid
 */
function validateEnum<T extends string>(
  value: string | null | undefined,
  allowed: readonly T[],
  fallback: T
): T {
  if (!value) return fallback;
  const normalized = value.toLowerCase().trim();
  const found = allowed.find(v => v.toLowerCase() === normalized);
  return found ?? fallback;
}

// =============================================
// VALIDATION
// =============================================

export interface ValidationResult {
  valid: boolean;
  errors: string[];
  warnings: string[];
}

/**
 * Validates a GoldenBrief object for completeness and correctness
 * Stage 2 MUST refuse to run if this validation fails
 */
export function validateGoldenBrief(brief: unknown): ValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  
  if (!brief || typeof brief !== 'object') {
    return { valid: false, errors: ['Brief must be an object'], warnings: [] };
  }
  
  const b = brief as Record<string, unknown>;
  
  // Version check (required as of v1)
  if (b.golden_brief_version !== 'v1') {
    errors.push(`Invalid or missing golden_brief_version: expected 'v1', got '${b.golden_brief_version}'`);
  }
  
  // Required fields
  if (!b.goal_type || typeof b.goal_type !== 'string') {
    errors.push('Missing required field: goal_type');
  } else if (!GOAL_TYPES.includes(b.goal_type as GoalType)) {
    errors.push(`Invalid goal_type: ${b.goal_type}`);
  } else if (b.goal_type === 'other' && (!b.goal_other_text || typeof b.goal_other_text !== 'string')) {
    errors.push('goal_other_text is required when goal_type is "other"');
  }
  
  // CTA validation with length check
  if (!b.cta_text || typeof b.cta_text !== 'string' || b.cta_text.trim().length === 0) {
    errors.push('Missing required field: cta_text');
  } else if (b.cta_text.length > CTA_MAX_LENGTH) {
    warnings.push(`cta_text exceeds ${CTA_MAX_LENGTH} chars - may be truncated in prompts`);
  }
  
  if (!b.platform || typeof b.platform !== 'string') {
    errors.push('Missing required field: platform');
  } else if (!PLATFORMS.includes(b.platform as Platform)) {
    errors.push(`Invalid platform: ${b.platform}`);
  }
  
  if (typeof b.target_duration_seconds !== 'number' || b.target_duration_seconds < 5 || b.target_duration_seconds > 300) {
    errors.push('target_duration_seconds must be between 5 and 300');
  }
  
  if (!b.video_type || typeof b.video_type !== 'string') {
    errors.push('Missing required field: video_type');
  } else if (!VIDEO_TYPES.includes(b.video_type as VideoType)) {
    errors.push(`Invalid video_type: ${b.video_type}`);
  }
  
  if (!b.tone || typeof b.tone !== 'string') {
    errors.push('Missing required field: tone');
  } else if (!TONES.includes(b.tone as Tone)) {
    errors.push(`Invalid tone: ${b.tone}`);
  }
  
  // Offer validation - must have type AND details
  if (!b.offer || typeof b.offer !== 'object') {
    errors.push('Missing required field: offer');
  } else {
    const offer = b.offer as Record<string, unknown>;
    if (!offer.type || typeof offer.type !== 'string') {
      errors.push('Missing required field: offer.type');
    } else if (!OFFER_TYPES.includes(offer.type as OfferType)) {
      errors.push(`Invalid offer.type: ${offer.type}`);
    }
    if (typeof offer.details !== 'string') {
      errors.push('Missing required field: offer.details (use empty string when none)');
    }
  }
  
  // Claims policy validation
  if (!b.claims_policy || typeof b.claims_policy !== 'object') {
    errors.push('Missing required field: claims_policy');
  } else {
    const policy = b.claims_policy as Record<string, unknown>;
    if (typeof policy.allow_sensitive_claims !== 'boolean') {
      errors.push('claims_policy.allow_sensitive_claims must be boolean');
    }
    if (!Array.isArray(policy.prohibited_phrases)) {
      errors.push('claims_policy.prohibited_phrases must be an array');
    } else if (policy.prohibited_phrases.length === 0) {
      errors.push('claims_policy.prohibited_phrases must not be empty - use DEFAULT_PROHIBITED_PHRASES');
    }
  }
  
  // proof_points must be an array (can be empty)
  if (!Array.isArray(b.proof_points)) {
    errors.push('proof_points must be an array');
  }
  
  // Warnings for optional but recommended fields
  if (!b.creative_angle) {
    warnings.push('creative_angle is not set - may produce generic content');
  }
  
  if (!b.brand_context || typeof b.brand_context !== 'object') {
    warnings.push('brand_context is missing - may produce less specific content');
  }
  
  return {
    valid: errors.length === 0,
    errors,
    warnings
  };
}

/**
 * Checks if a CTA is generic (should not trigger coherence blocking)
 */
export function isGenericCTA(cta: string): boolean {
  const normalized = cta.toLowerCase().trim();
  return GENERIC_CTAS.some(generic => 
    normalized === generic || 
    normalized.includes(generic)
  );
}

// =============================================
// COHERENCE CHECK HELPERS
// =============================================

export interface CoherenceCheckResult {
  pass: boolean;
  score: number;
  shouldBlock: boolean;
  clipSubjects: string[];
  ctaKeywords: string[];
  explanation?: string;
  suggestedCTARewrite?: string;
}

/**
 * Determines if coherence blocking should occur based on data quality
 * 
 * Blocking should NOT happen when:
 * - primary_subjects are empty or low confidence
 * - CTA is generic ("Learn more", etc.)
 * - coherence_blocking_enabled flag is OFF
 */
export function shouldBlockCoherence(
  coherenceScore: number,
  clipSubjects: string[],
  ctaText: string,
  blockingEnabled: boolean
): { block: boolean; reason: string } {
  // Never block if flag is off
  if (!blockingEnabled) {
    return { block: false, reason: 'coherence_blocking_enabled is OFF' };
  }
  
  // Never block if no subjects detected (low confidence data)
  if (clipSubjects.length === 0) {
    return { block: false, reason: 'No primary_subjects detected in clips' };
  }
  
  // Never block on generic CTAs
  if (isGenericCTA(ctaText)) {
    return { block: false, reason: 'CTA is generic - coherence check skipped' };
  }
  
  // Block only on confident mismatch (score < 0.15)
  if (coherenceScore < 0.15) {
    return { 
      block: true, 
      reason: `Content mismatch: ${(coherenceScore * 100).toFixed(0)}% overlap between clips and CTA` 
    };
  }
  
  return { block: false, reason: 'Coherence check passed' };
}
