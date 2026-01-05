/**
 * @fileoverview Centralized validation schemas and utilities
 * 
 * This module provides comprehensive input validation using Zod schemas
 * for all user inputs throughout the application. Validations are designed
 * to align with Gemini 2.5 Flash API limits and application constraints.
 * 
 * @module lib/validation
 */

import { z } from 'zod';

// =============================================
// GEMINI 2.5 FLASH LIMITS
// =============================================

/**
 * API and system limits based on Gemini 2.5 Flash specifications
 */
export const LIMITS = {
  // File size limits
  MAX_FILE_SIZE_BYTES: 2 * 1024 * 1024 * 1024, // 2GB - Gemini 2.5 Flash max
  MAX_FILE_SIZE_MB: 2048,
  
  // Video duration limits (~45 min for frames+audio, ~60 min for frames only)
  MAX_VIDEO_DURATION_SECONDS: 45 * 60, // 45 minutes conservative limit
  MAX_VIDEO_DURATION_MINUTES: 45,
  
  // Project limits
  MAX_CLIPS_PER_PROJECT: 10, // Gemini supports up to 10 video files
  MAX_VARIANTS: 20, // Reasonable limit for variants
  MIN_VARIANTS: 1,
  
  // Target duration limits (for output videos)
  MIN_TARGET_DURATION_SECONDS: 5,
  MAX_TARGET_DURATION_SECONDS: 300, // 5 minutes max output
  
  // Text field limits
  MAX_PROJECT_NAME_LENGTH: 100,
  MAX_CTA_LENGTH: 1000,
  MAX_TONE_LENGTH: 100,
  
  // Token limits (for reference)
  GEMINI_MAX_INPUT_TOKENS: 1048576,
  GEMINI_MAX_OUTPUT_TOKENS: 65536,
  GEMINI_VIDEO_TOKENS_PER_SECOND: 263,
} as const;

// =============================================
// ALLOWED VALUES (Enums)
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

// Type exports for use in components
export type GoalType = typeof GOAL_TYPES[number];
export type OfferType = typeof OFFER_TYPES[number];
export type VideoType = typeof VIDEO_TYPES[number];
export type TargetPlatform = typeof TARGET_PLATFORMS[number];
export type Tone = typeof TONES[number];

// =============================================
// PROJECT VALIDATION SCHEMAS
// =============================================

/**
 * Project name validation
 */
export const projectNameSchema = z
  .string()
  .trim()
  .min(1, 'Project name is required')
  .max(LIMITS.MAX_PROJECT_NAME_LENGTH, `Project name must be less than ${LIMITS.MAX_PROJECT_NAME_LENGTH} characters`)
  .regex(/^[a-zA-Z0-9\s\-_'.]+$/, 'Project name can only contain letters, numbers, spaces, hyphens, underscores, apostrophes, and periods');

/**
 * Target duration validation (in seconds)
 */
export const targetDurationSchema = z
  .number()
  .int('Duration must be a whole number')
  .min(LIMITS.MIN_TARGET_DURATION_SECONDS, `Duration must be at least ${LIMITS.MIN_TARGET_DURATION_SECONDS} seconds`)
  .max(LIMITS.MAX_TARGET_DURATION_SECONDS, `Duration cannot exceed ${LIMITS.MAX_TARGET_DURATION_SECONDS} seconds (5 minutes)`)
  .optional();

/**
 * Number of variants validation
 */
export const numVariantsSchema = z
  .number()
  .int('Variants must be a whole number')
  .min(LIMITS.MIN_VARIANTS, `Must generate at least ${LIMITS.MIN_VARIANTS} variant`)
  .max(LIMITS.MAX_VARIANTS, `Cannot generate more than ${LIMITS.MAX_VARIANTS} variants`)
  .optional();

/**
 * Call to action validation
 */
export const ctaSchema = z
  .string()
  .trim()
  .max(LIMITS.MAX_CTA_LENGTH, `Call to action must be less than ${LIMITS.MAX_CTA_LENGTH} characters`)
  .optional();

/**
 * Video type validation
 */
export const videoTypeSchema = z
  .enum(VIDEO_TYPES)
  .optional();

/**
 * Target platform validation
 */
export const targetPlatformSchema = z
  .enum(TARGET_PLATFORMS)
  .optional();

/**
 * Tone validation
 */
export const toneSchema = z
  .enum(TONES)
  .optional();

/**
 * Complete project brief validation schema
 */
export const projectBriefSchema = z.object({
  video_type: videoTypeSchema,
  target_platform: targetPlatformSchema,
  target_duration_seconds: targetDurationSchema,
  tone: toneSchema,
  call_to_action: ctaSchema,
  num_variants: numVariantsSchema,
});

/**
 * Project creation schema
 */
export const createProjectSchema = z.object({
  name: projectNameSchema,
});

// =============================================
// FILE UPLOAD VALIDATION
// =============================================

/**
 * Allowed video MIME types
 */
export const ALLOWED_VIDEO_TYPES = [
  'video/mp4',
  'video/quicktime',
  'video/webm',
  'video/x-msvideo',
  'video/x-matroska',
  'video/mpeg',
  'video/3gpp',
  'video/3gpp2',
] as const;

/**
 * Allowed video file extensions
 */
export const ALLOWED_VIDEO_EXTENSIONS = [
  '.mp4',
  '.mov',
  '.webm',
  '.avi',
  '.mkv',
  '.mpeg',
  '.mpg',
  '.3gp',
  '.3g2',
] as const;

/**
 * Validates a file for upload
 * 
 * @param file - The file to validate
 * @returns Object with isValid boolean and optional error message
 */
export function validateVideoFile(file: File): { isValid: boolean; error?: string } {
  // Check file size
  if (file.size > LIMITS.MAX_FILE_SIZE_BYTES) {
    const sizeMB = (file.size / (1024 * 1024)).toFixed(0);
    return {
      isValid: false,
      error: `File "${file.name}" is too large (${sizeMB}MB). Maximum size is ${LIMITS.MAX_FILE_SIZE_MB / 1024}GB.`,
    };
  }

  // Check file type
  const fileType = file.type.toLowerCase();
  const fileName = file.name.toLowerCase();
  const extension = '.' + fileName.split('.').pop();

  const isValidType = ALLOWED_VIDEO_TYPES.includes(fileType as typeof ALLOWED_VIDEO_TYPES[number]);
  const isValidExtension = ALLOWED_VIDEO_EXTENSIONS.includes(extension as typeof ALLOWED_VIDEO_EXTENSIONS[number]);

  // Accept if either MIME type or extension is valid (some browsers don't report MIME type correctly)
  if (!isValidType && !isValidExtension) {
    return {
      isValid: false,
      error: `File "${file.name}" is not a supported video format. Supported formats: MP4, MOV, WebM, AVI, MKV, MPEG.`,
    };
  }

  // Check for empty files
  if (file.size === 0) {
    return {
      isValid: false,
      error: `File "${file.name}" is empty.`,
    };
  }

  return { isValid: true };
}

/**
 * Validates the number of clips being uploaded
 * 
 * @param existingClipCount - Number of clips already in project
 * @param newFileCount - Number of new files being uploaded
 * @returns Object with isValid boolean and optional error message
 */
export function validateClipCount(existingClipCount: number, newFileCount: number): { isValid: boolean; error?: string } {
  const totalClips = existingClipCount + newFileCount;
  
  if (totalClips > LIMITS.MAX_CLIPS_PER_PROJECT) {
    const remaining = LIMITS.MAX_CLIPS_PER_PROJECT - existingClipCount;
    return {
      isValid: false,
      error: `Cannot upload ${newFileCount} files. Project already has ${existingClipCount} clips. Maximum is ${LIMITS.MAX_CLIPS_PER_PROJECT} clips per project (${remaining > 0 ? `${remaining} remaining` : 'limit reached'}).`,
    };
  }

  return { isValid: true };
}

// =============================================
// UUID VALIDATION
// =============================================

/**
 * UUID v4 validation schema
 */
export const uuidSchema = z
  .string()
  .uuid('Invalid ID format');

/**
 * Project ID validation
 */
export const projectIdSchema = uuidSchema;

/**
 * Clip ID validation
 */
export const clipIdSchema = uuidSchema;

/**
 * Edit Plan ID validation
 */
export const editPlanIdSchema = uuidSchema;

// =============================================
// EDGE FUNCTION REQUEST VALIDATION
// =============================================

/**
 * Analyze clips request validation
 */
export const analyzeClipsRequestSchema = z.object({
  projectId: projectIdSchema,
});

/**
 * Generate plans request validation
 */
export const generatePlansRequestSchema = z.object({
  projectId: projectIdSchema,
  brief: projectBriefSchema,
});

/**
 * Render video request validation
 */
export const renderVideoRequestSchema = z.object({
  projectId: projectIdSchema,
  editPlanId: editPlanIdSchema,
});

/**
 * Upload clip request validation (get-upload-url action)
 */
export const uploadClipGetUrlSchema = z.object({
  action: z.literal('get-upload-url'),
  projectId: projectIdSchema,
  clipId: clipIdSchema,
  filename: z.string().trim().min(1, 'Filename is required').max(255, 'Filename too long'),
  contentType: z.string().optional(),
  fileSize: z.number().int().positive().max(LIMITS.MAX_FILE_SIZE_BYTES, `File size exceeds ${LIMITS.MAX_FILE_SIZE_MB / 1024}GB limit`),
});

/**
 * Upload clip request validation (confirm-upload action)
 */
export const uploadClipConfirmSchema = z.object({
  action: z.literal('confirm-upload'),
  projectId: projectIdSchema,
  clipId: clipIdSchema,
  filename: z.string().trim().min(1, 'Filename is required').max(255, 'Filename too long'),
});

// =============================================
// HELPER FUNCTIONS
// =============================================

/**
 * Parses and validates a string as an integer within range
 * 
 * @param value - String value to parse
 * @param min - Minimum allowed value
 * @param max - Maximum allowed value
 * @returns Parsed number or null if invalid
 */
export function parseIntInRange(value: string, min: number, max: number): number | null {
  const parsed = parseInt(value, 10);
  if (isNaN(parsed) || parsed < min || parsed > max) {
    return null;
  }
  return parsed;
}

/**
 * Sanitizes a string for safe display (removes potential XSS vectors)
 * 
 * @param input - String to sanitize
 * @returns Sanitized string
 */
export function sanitizeString(input: string): string {
  return input
    .replace(/[<>]/g, '') // Remove angle brackets
    .replace(/javascript:/gi, '') // Remove javascript: protocol
    .replace(/on\w+=/gi, '') // Remove event handlers
    .trim();
}

/**
 * Validates and sanitizes project brief fields before saving
 * 
 * @param brief - Raw brief data from form
 * @returns Validated and sanitized brief or null if invalid
 */
export function validateAndSanitizeBrief(brief: {
  video_type?: string;
  target_platform?: string;
  target_duration_seconds?: number | string;
  tone?: string;
  call_to_action?: string;
  num_variants?: number | string;
}): z.infer<typeof projectBriefSchema> | null {
  try {
    // Convert string numbers to actual numbers
    const sanitized = {
      video_type: brief.video_type || undefined,
      target_platform: brief.target_platform || undefined,
      target_duration_seconds: typeof brief.target_duration_seconds === 'string' 
        ? parseInt(brief.target_duration_seconds, 10) || undefined
        : brief.target_duration_seconds,
      tone: brief.tone || undefined,
      call_to_action: brief.call_to_action ? sanitizeString(brief.call_to_action) : undefined,
      num_variants: typeof brief.num_variants === 'string'
        ? parseInt(brief.num_variants, 10) || undefined
        : brief.num_variants,
    };

    const result = projectBriefSchema.safeParse(sanitized);
    return result.success ? result.data : null;
  } catch {
    return null;
  }
}

/**
 * Estimates video duration based on file size (rough approximation)
 * 
 * @param fileSizeBytes - File size in bytes
 * @returns Estimated duration in seconds (very rough estimate)
 */
export function estimateVideoDuration(fileSizeBytes: number): number {
  // Rough estimate: ~10MB per minute for typical video (varies wildly based on codec/quality)
  const bytesPerMinute = 10 * 1024 * 1024;
  return Math.round((fileSizeBytes / bytesPerMinute) * 60);
}
