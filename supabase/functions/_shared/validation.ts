/**
 * Server-side validation utilities for edge functions
 * 
 * Provides validation schemas and helpers for all edge function inputs.
 * These mirror the client-side validations to ensure consistency.
 */

// =============================================
// GEMINI 2.5 FLASH LIMITS
// =============================================

export const LIMITS = {
  // File size limits
  MAX_FILE_SIZE_BYTES: 2 * 1024 * 1024 * 1024, // 2GB - Gemini 2.5 Flash max
  
  // Video duration limits
  MAX_VIDEO_DURATION_SECONDS: 45 * 60, // 45 minutes
  
  // Project limits
  MAX_CLIPS_PER_PROJECT: 10,
  MAX_VARIANTS: 20,
  MIN_VARIANTS: 1,
  
  // Target duration limits
  MIN_TARGET_DURATION_SECONDS: 5,
  MAX_TARGET_DURATION_SECONDS: 300, // 5 minutes max output
  
  // Text field limits
  MAX_PROJECT_NAME_LENGTH: 100,
  MAX_CTA_LENGTH: 1000,
  MAX_FILENAME_LENGTH: 255,
} as const;

// =============================================
// ALLOWED VALUES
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

export const TARGET_PLATFORMS = [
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

// Type exports
export type GoalType = typeof GOAL_TYPES[number];
export type OfferType = typeof OFFER_TYPES[number];
export type VideoType = typeof VIDEO_TYPES[number];
export type TargetPlatform = typeof TARGET_PLATFORMS[number];
export type Tone = typeof TONES[number];

// =============================================
// VALIDATION FUNCTIONS
// =============================================

/**
 * Validates a UUID v4 string
 */
export function isValidUUID(str: string): boolean {
  if (typeof str !== 'string') return false;
  const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  return uuidRegex.test(str);
}

/**
 * Validates project ID
 */
export function validateProjectId(projectId: unknown): { valid: boolean; error?: string } {
  if (!projectId || typeof projectId !== 'string') {
    return { valid: false, error: 'Missing or invalid projectId' };
  }
  if (!isValidUUID(projectId)) {
    return { valid: false, error: 'Invalid projectId format' };
  }
  return { valid: true };
}

/**
 * Validates edit plan ID
 */
export function validateEditPlanId(editPlanId: unknown): { valid: boolean; error?: string } {
  if (!editPlanId || typeof editPlanId !== 'string') {
    return { valid: false, error: 'Missing or invalid editPlanId' };
  }
  if (!isValidUUID(editPlanId)) {
    return { valid: false, error: 'Invalid editPlanId format' };
  }
  return { valid: true };
}

/**
 * Validates clip ID
 */
export function validateClipId(clipId: unknown): { valid: boolean; error?: string } {
  if (!clipId || typeof clipId !== 'string') {
    return { valid: false, error: 'Missing or invalid clipId' };
  }
  if (!isValidUUID(clipId)) {
    return { valid: false, error: 'Invalid clipId format' };
  }
  return { valid: true };
}

/**
 * Validates output ID
 */
export function validateOutputId(outputId: unknown): { valid: boolean; error?: string } {
  if (!outputId || typeof outputId !== 'string') {
    return { valid: false, error: 'Missing or invalid outputId' };
  }
  if (!isValidUUID(outputId)) {
    return { valid: false, error: 'Invalid outputId format' };
  }
  return { valid: true };
}

/**
 * Validates job ID (optional)
 */
export function validateJobId(jobId: unknown): { valid: boolean; error?: string } {
  if (jobId === undefined || jobId === null) {
    return { valid: true }; // Optional field
  }
  if (typeof jobId !== 'string') {
    return { valid: false, error: 'Invalid jobId type' };
  }
  if (!isValidUUID(jobId)) {
    return { valid: false, error: 'Invalid jobId format' };
  }
  return { valid: true };
}

/**
 * Validates priority (0-100)
 */
export function validatePriority(priority: unknown): { valid: boolean; error?: string } {
  if (priority === undefined || priority === null) {
    return { valid: true }; // Optional field
  }
  if (typeof priority !== 'number' || !Number.isInteger(priority)) {
    return { valid: false, error: 'Priority must be an integer' };
  }
  if (priority < 0 || priority > 100) {
    return { valid: false, error: 'Priority must be between 0 and 100' };
  }
  return { valid: true };
}

/**
 * Validates action string against allowed values
 */
export function validateAction(action: unknown, allowedActions: readonly string[]): { valid: boolean; error?: string } {
  if (!action || typeof action !== 'string') {
    return { valid: false, error: 'Missing or invalid action' };
  }
  if (!allowedActions.includes(action)) {
    return { valid: false, error: `Invalid action. Allowed: ${allowedActions.join(', ')}` };
  }
  return { valid: true };
}

/**
 * Validates file size
 */
export function validateFileSize(fileSize: unknown): { valid: boolean; error?: string } {
  if (fileSize === undefined || fileSize === null) {
    return { valid: true }; // Optional field
  }
  if (typeof fileSize !== 'number' || !Number.isInteger(fileSize) || fileSize <= 0) {
    return { valid: false, error: 'Invalid file size' };
  }
  if (fileSize > LIMITS.MAX_FILE_SIZE_BYTES) {
    return { valid: false, error: `File too large. Maximum size is ${LIMITS.MAX_FILE_SIZE_BYTES / (1024 * 1024 * 1024)}GB` };
  }
  return { valid: true };
}

/**
 * Validates filename
 */
export function validateFilename(filename: unknown): { valid: boolean; error?: string } {
  if (!filename || typeof filename !== 'string') {
    return { valid: false, error: 'Filename is required' };
  }
  const trimmed = filename.trim();
  if (trimmed.length === 0) {
    return { valid: false, error: 'Filename cannot be empty' };
  }
  if (trimmed.length > LIMITS.MAX_FILENAME_LENGTH) {
    return { valid: false, error: `Filename too long. Maximum is ${LIMITS.MAX_FILENAME_LENGTH} characters` };
  }
  // Basic sanitization check - no path traversal
  if (trimmed.includes('..') || trimmed.includes('/') || trimmed.includes('\\')) {
    return { valid: false, error: 'Invalid filename characters' };
  }
  return { valid: true };
}

/**
 * Validates brief object for plan generation
 */
export function validateBrief(brief: unknown): { valid: boolean; error?: string; data?: Record<string, unknown> } {
  if (!brief || typeof brief !== 'object') {
    return { valid: false, error: 'Brief is required' };
  }
  
  const b = brief as Record<string, unknown>;
  const validated: Record<string, unknown> = {};
  
  // video_type
  if (b.video_type !== undefined) {
    if (typeof b.video_type !== 'string' || !VIDEO_TYPES.includes(b.video_type as typeof VIDEO_TYPES[number])) {
      return { valid: false, error: 'Invalid video_type' };
    }
    validated.video_type = b.video_type;
  }
  
  // target_platform
  if (b.target_platform !== undefined) {
    if (typeof b.target_platform !== 'string' || !TARGET_PLATFORMS.includes(b.target_platform as typeof TARGET_PLATFORMS[number])) {
      return { valid: false, error: 'Invalid target_platform' };
    }
    validated.target_platform = b.target_platform;
  }
  
  // target_duration_seconds
  if (b.target_duration_seconds !== undefined) {
    const dur = Number(b.target_duration_seconds);
    if (isNaN(dur) || !Number.isInteger(dur) || dur < LIMITS.MIN_TARGET_DURATION_SECONDS || dur > LIMITS.MAX_TARGET_DURATION_SECONDS) {
      return { valid: false, error: `Target duration must be between ${LIMITS.MIN_TARGET_DURATION_SECONDS} and ${LIMITS.MAX_TARGET_DURATION_SECONDS} seconds` };
    }
    validated.target_duration_seconds = dur;
  }
  
  // tone
  if (b.tone !== undefined) {
    if (typeof b.tone !== 'string' || !TONES.includes(b.tone as typeof TONES[number])) {
      return { valid: false, error: 'Invalid tone' };
    }
    validated.tone = b.tone;
  }
  
  // call_to_action
  if (b.call_to_action !== undefined) {
    if (typeof b.call_to_action !== 'string') {
      return { valid: false, error: 'Invalid call_to_action' };
    }
    if (b.call_to_action.length > LIMITS.MAX_CTA_LENGTH) {
      return { valid: false, error: `Call to action too long. Maximum is ${LIMITS.MAX_CTA_LENGTH} characters` };
    }
    validated.call_to_action = b.call_to_action.trim();
  }
  
  // num_variants
  if (b.num_variants !== undefined) {
    const num = Number(b.num_variants);
    if (isNaN(num) || !Number.isInteger(num) || num < LIMITS.MIN_VARIANTS || num > LIMITS.MAX_VARIANTS) {
      return { valid: false, error: `Number of variants must be between ${LIMITS.MIN_VARIANTS} and ${LIMITS.MAX_VARIANTS}` };
    }
    validated.num_variants = num;
  }
  
  return { valid: true, data: validated };
}

/**
 * Sanitizes a string for safe use (removes potential injection vectors)
 */
export function sanitizeString(input: string): string {
  if (typeof input !== 'string') return '';
  return input
    .replace(/[<>]/g, '')
    .replace(/javascript:/gi, '')
    .replace(/on\w+=/gi, '')
    .trim();
}

/**
 * Creates a validation error response
 */
export function validationErrorResponse(error: string, corsHeaders: Record<string, string>): Response {
  return new Response(
    JSON.stringify({ error }),
    { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
  );
}
