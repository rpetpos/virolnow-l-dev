/**
 * @fileoverview Stage 1 Field Registry for Logic Set Processing
 * 
 * This file defines the complete schema of fields available from Stage 1 analysis,
 * which the process-logic-set function uses to validate and map user-defined rules
 * to actual Stage 1 output fields.
 * 
 * IMPORTANT: This must stay in sync with the STAGE1_SYSTEM_PROMPT output schema.
 */

// Version for tracking schema changes
export const ALLOWED_FIELDS_VERSION = "v1.0.0";

// Field type definitions
export type FieldType = 'string' | 'number' | 'boolean' | 'enum' | 'string_array';
export type Operator = 'eq' | 'ne' | 'in' | 'not_in' | 'gt' | 'gte' | 'lt' | 'lte' | 'contains' | 'not_contains';

export interface FieldDefinition {
  path: string;
  type: FieldType;
  description: string;
  operators: Operator[];
  enumValues?: string[];
  min?: number;
  max?: number;
}

/**
 * Complete registry of Stage 1 output fields that can be referenced in logic sets.
 * Each field includes its type, valid operators, and enum values where applicable.
 */
export const ALLOWED_FIELD_PATHS: FieldDefinition[] = [
  // =============================================
  // CLIP METADATA (clip-level, not segment-level)
  // =============================================
  {
    path: 'clip_metadata.overall_visual_style',
    type: 'string',
    description: 'Overall visual style of the clip (e.g., "UGC handheld", "studio talking head")',
    operators: ['eq', 'ne', 'contains', 'not_contains'],
  },
  {
    path: 'clip_metadata.overall_energy_profile',
    type: 'string',
    description: 'Overall energy profile of the clip (e.g., "starts calm, builds to high")',
    operators: ['eq', 'ne', 'contains', 'not_contains'],
  },
  {
    path: 'clip_metadata.primary_subjects',
    type: 'string_array',
    description: 'Primary subjects in the clip (e.g., ["person", "product", "screen"])',
    operators: ['contains', 'not_contains'],
  },

  // =============================================
  // SEGMENT: BASIC INFO
  // =============================================
  {
    path: 'segment.visual_description',
    type: 'string',
    description: 'Text description of what happens visually in the segment',
    operators: ['contains', 'not_contains'],
  },

  // =============================================
  // SEGMENT: TAGS
  // =============================================
  {
    path: 'segment.tags.action_and_motion_level',
    type: 'enum',
    description: 'Level of action and motion in the segment',
    operators: ['eq', 'ne', 'in', 'not_in'],
    enumValues: ['very_low', 'low', 'medium', 'high', 'very_high'],
  },
  {
    path: 'segment.tags.action_description',
    type: 'string',
    description: 'Short text describing the action (e.g., "leans into camera")',
    operators: ['contains', 'not_contains'],
  },
  {
    path: 'segment.tags.emotional_tone',
    type: 'enum',
    description: 'Emotional tone of the segment',
    operators: ['eq', 'ne', 'in', 'not_in'],
    enumValues: ['neutral', 'positive', 'excited', 'intense', 'serious', 'calm', 'frustrated', 'other'],
  },
  {
    path: 'segment.tags.emotional_tone_confidence',
    type: 'number',
    description: 'Confidence score for emotional tone (0-1)',
    operators: ['eq', 'ne', 'gt', 'gte', 'lt', 'lte'],
    min: 0,
    max: 1,
  },
  {
    path: 'segment.tags.scene_change_type',
    type: 'enum',
    description: 'Type of scene change at this segment',
    operators: ['eq', 'ne', 'in', 'not_in'],
    enumValues: ['none', 'soft_scene_start', 'soft_scene_end', 'hard_scene_cut_candidate'],
  },
  {
    path: 'segment.tags.visual_emphasis_type',
    type: 'enum',
    description: 'What the camera/composition emphasizes',
    operators: ['eq', 'ne', 'in', 'not_in'],
    enumValues: ['none', 'facial_expression_peak', 'gesture_peak', 'product_clear_view', 'text_on_screen', 'screen_demo_key_moment', 'other'],
  },
  {
    path: 'segment.tags.ugc_naturalness',
    type: 'enum',
    description: 'How natural/UGC the footage feels',
    operators: ['eq', 'ne', 'in', 'not_in'],
    enumValues: ['very_low', 'low', 'medium', 'high', 'very_high'],
  },
  {
    path: 'segment.tags.camera_style',
    type: 'string',
    description: 'Camera style description (e.g., "handheld selfie", "static talking head")',
    operators: ['eq', 'ne', 'contains', 'not_contains'],
  },

  // =============================================
  // SEGMENT: TIMING
  // =============================================
  {
    path: 'segment.timing.recommended_min_hold_seconds',
    type: 'number',
    description: 'Minimum recommended duration before cutting away',
    operators: ['eq', 'ne', 'gt', 'gte', 'lt', 'lte'],
    min: 0,
  },
  {
    path: 'segment.timing.recommended_max_hold_seconds',
    type: 'number',
    description: 'Maximum recommended duration before becoming boring',
    operators: ['eq', 'ne', 'gt', 'gte', 'lt', 'lte'],
    min: 0,
  },
  {
    path: 'segment.timing.natural_cut_in_point_offset',
    type: 'number',
    description: 'Seconds after start_time where a cut-in feels natural',
    operators: ['eq', 'ne', 'gt', 'gte', 'lt', 'lte'],
    min: 0,
  },
  {
    path: 'segment.timing.natural_cut_out_point_offset',
    type: 'number',
    description: 'Seconds after start_time where a cut-out feels natural',
    operators: ['eq', 'ne', 'gt', 'gte', 'lt', 'lte'],
    min: 0,
  },

  // =============================================
  // SEGMENT: INTENSITY
  // =============================================
  {
    path: 'segment.intensity.energy_level',
    type: 'enum',
    description: 'Energy level of the segment',
    operators: ['eq', 'ne', 'in', 'not_in'],
    enumValues: ['very_low', 'low', 'medium', 'high', 'very_high'],
  },
  {
    path: 'segment.intensity.energy_relative_to_previous',
    type: 'enum',
    description: 'Energy compared to previous segment',
    operators: ['eq', 'ne', 'in', 'not_in'],
    enumValues: ['much_lower', 'lower', 'similar', 'higher', 'much_higher'],
  },
  {
    path: 'segment.intensity.energy_relative_to_overall_clip',
    type: 'enum',
    description: 'Energy compared to overall clip average',
    operators: ['eq', 'ne', 'in', 'not_in'],
    enumValues: ['below_average', 'average', 'above_average'],
  },
];

/**
 * Derived fields that are computed from Stage 1 data at runtime.
 * These don't exist directly in Stage 1 output but can be referenced in rules.
 */
export const DERIVED_FIELD_PATHS: FieldDefinition[] = [
  {
    path: 'derived.segment.duration_seconds',
    type: 'number',
    description: 'Duration of segment (end_time - start_time)',
    operators: ['eq', 'ne', 'gt', 'gte', 'lt', 'lte'],
    min: 0,
  },
  {
    path: 'derived.segment.hold_recommendation_midpoint',
    type: 'number',
    description: 'Midpoint between min and max hold recommendations',
    operators: ['eq', 'ne', 'gt', 'gte', 'lt', 'lte'],
    min: 0,
  },
];

/**
 * Enum gradients for natural language expansion.
 * When a user writes "high energy", the processor can expand to include related values.
 */
export const ENUM_GRADIENTS: Record<string, Record<string, string[]>> = {
  // Energy level gradients
  'segment.intensity.energy_level': {
    'low': ['very_low', 'low'],
    'medium': ['low', 'medium', 'high'],
    'high': ['high', 'very_high'],
    'very_high': ['very_high'],
    'very_low': ['very_low'],
  },
  // Action/motion level gradients
  'segment.tags.action_and_motion_level': {
    'low': ['very_low', 'low'],
    'medium': ['low', 'medium', 'high'],
    'high': ['high', 'very_high'],
    'very_high': ['very_high'],
    'very_low': ['very_low'],
  },
  // UGC naturalness gradients
  'segment.tags.ugc_naturalness': {
    'low': ['very_low', 'low'],
    'medium': ['low', 'medium', 'high'],
    'high': ['high', 'very_high'],
    'natural': ['high', 'very_high'],
    'raw': ['high', 'very_high'],
    'polished': ['very_low', 'low'],
  },
  // Emotional tone groups
  'segment.tags.emotional_tone': {
    'negative': ['serious', 'frustrated', 'intense'],
    'positive': ['positive', 'excited', 'calm'],
    'energetic': ['excited', 'intense'],
    'calm': ['calm', 'neutral'],
  },
};

/**
 * Get all field paths as a flat array for validation.
 */
export function getAllFieldPaths(): string[] {
  return [
    ...ALLOWED_FIELD_PATHS.map(f => f.path),
    ...DERIVED_FIELD_PATHS.map(f => f.path),
  ];
}

/**
 * Find a field definition by its path.
 */
export function getFieldByPath(path: string): FieldDefinition | undefined {
  return ALLOWED_FIELD_PATHS.find(f => f.path === path) 
    || DERIVED_FIELD_PATHS.find(f => f.path === path);
}

/**
 * Validate an operator for a given field type.
 */
export function isValidOperatorForField(path: string, operator: Operator): boolean {
  const field = getFieldByPath(path);
  if (!field) return false;
  return field.operators.includes(operator);
}

/**
 * Expand a natural language value to enum values using gradients.
 * Example: "high energy" on energy_level -> ["high", "very_high"]
 */
export function expandEnumGradient(path: string, value: string): string[] | null {
  const gradients = ENUM_GRADIENTS[path];
  if (!gradients) return null;
  
  const normalizedValue = value.toLowerCase().replace(/[_\s]+/g, '_');
  return gradients[normalizedValue] || null;
}
