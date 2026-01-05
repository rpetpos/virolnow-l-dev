-- Phase 1: Database Completion for Logic Sets System

DO $$
BEGIN
  -- Only proceed if logic_sets table exists
  IF EXISTS (
    SELECT 1 FROM information_schema.tables 
    WHERE table_schema = 'public' 
    AND table_name = 'logic_sets'
  ) THEN
    -- Step 1: Add unique partial index to enforce exactly one default logic set
    CREATE UNIQUE INDEX IF NOT EXISTS idx_logic_sets_single_default 
    ON logic_sets (is_default) 
    WHERE is_default = true;

    -- Step 2: Seed the default "Direct Response Classic" logic set
    INSERT INTO logic_sets (
      name,
      slug,
      description,
      raw_logic,
      processed_logic,
      processing_status,
      is_active,
      is_default,
      version,
      needs_review,
      created_at,
      updated_at
    )
    SELECT
  'Direct Response Classic',
  'direct-response-classic',
  'Hook-Problem-Solution-CTA flow optimized for broad usability and high conversion.',
  E'STYLE: Direct Response Classic\nDESCRIPTION: Hook-Problem-Solution-CTA flow optimized for broad usability and high conversion.\n\nGLOBAL RULES:\n- Energy arc: rising; avoid flat sections\n- Timing overlap: not allowed\n- Voiceover: supplement only when essential context missing\n- Captions: always on\n\nBEATS:\n1) Hook (0-8%)\n   MUST: High energy opening\n   PREFER: Face close-ups, strong emotion, UGC rawness\n   \n2) Problem (8-25%)\n   MUST: Relatable pain point\n   PREFER: Authentic frustration moments\n   \n3) Solution (25-70%)\n   MUST: Product demonstration\n   PREFER: Clear product views, transformation moments\n   \n4) Social Proof (70-85%)\n   PREFER: Testimonial clips, results\n   \n5) CTA (85-100%)\n   MUST: Clear call to action\n   PREFER: Urgency, direct address to camera',
  '{
    "structured": {
      "style_name": "Direct Response Classic",
      "style_description": "Hook-Problem-Solution-CTA flow optimized for broad usability and high conversion.",
      "global_rules": {
        "energy_arc": "rising",
        "max_segment_duration_seconds": 8,
        "timing_overlap_allowed": false,
        "voiceover_rules": "supplement only when essential context missing",
        "caption_rules": "always on"
      },
      "beats": [
        {
          "id": "hook",
          "label": "Hook",
          "timing": { "start_percent": 0, "end_percent": 8 },
          "rules": {
            "must": [{ "path": "segment.intensity.energy_level", "op": "in", "value": ["high", "very_high"], "original_text": "High energy opening" }],
            "prefer": [{ "path": "segment.tags.visual_emphasis_type", "op": "in", "value": ["facial_expression_peak"], "original_text": "Face close-ups" }],
            "avoid": []
          },
          "visual_priorities": ["Face close-up", "Strong emotion", "UGC rawness"]
        },
        {
          "id": "problem",
          "label": "Problem",
          "timing": { "start_percent": 8, "end_percent": 25 },
          "rules": {
            "must": [],
            "prefer": [{ "path": "segment.tags.emotional_tone", "op": "in", "value": ["frustrated", "serious"], "original_text": "Authentic frustration moments" }],
            "avoid": []
          },
          "visual_priorities": ["Relatable pain point"]
        },
        {
          "id": "solution",
          "label": "Solution",
          "timing": { "start_percent": 25, "end_percent": 70 },
          "rules": {
            "must": [{ "path": "segment.tags.visual_emphasis_type", "op": "in", "value": ["product_clear_view"], "original_text": "Product demonstration" }],
            "prefer": [],
            "avoid": []
          },
          "visual_priorities": ["Clear product views", "Transformation moments"]
        },
        {
          "id": "social_proof",
          "label": "Social Proof",
          "timing": { "start_percent": 70, "end_percent": 85 },
          "rules": {
            "must": [],
            "prefer": [],
            "avoid": []
          },
          "visual_priorities": ["Testimonial clips", "Results"]
        },
        {
          "id": "cta",
          "label": "CTA",
          "timing": { "start_percent": 85, "end_percent": 100 },
          "rules": {
            "must": [],
            "prefer": [{ "path": "segment.tags.visual_emphasis_type", "op": "in", "value": ["facial_expression_peak"], "original_text": "Direct address to camera" }],
            "avoid": []
          },
          "visual_priorities": ["Urgency", "Direct address"]
        }
      ]
    },
    "injection_text": "STYLE: Direct Response Classic\nDESCRIPTION: Hook-Problem-Solution-CTA flow optimized for broad usability and high conversion.\n\nGLOBAL RULES:\n- Energy arc: rising; avoid flat sections\n- Max segment duration: 8s\n- Timing overlap: not allowed\n- Voiceover: supplement only when essential context missing\n- Captions: always on\n\nBEATS:\n1) Hook (0-8%)\n   MUST:\n   - segment.intensity.energy_level in [high, very_high]\n   PREFER:\n   - segment.tags.visual_emphasis_type in [facial_expression_peak]\n   VISUAL PRIORITIES:\n   - Face close-up > Strong emotion > UGC rawness\n\n2) Problem (8-25%)\n   PREFER:\n   - segment.tags.emotional_tone in [frustrated, serious]\n   VISUAL PRIORITIES:\n   - Relatable pain point\n\n3) Solution (25-70%)\n   MUST:\n   - segment.tags.visual_emphasis_type in [product_clear_view]\n   VISUAL PRIORITIES:\n   - Clear product views > Transformation moments\n\n4) Social Proof (70-85%)\n   VISUAL PRIORITIES:\n   - Testimonial clips > Results\n\n5) CTA (85-100%)\n   PREFER:\n   - segment.tags.visual_emphasis_type in [facial_expression_peak]\n   VISUAL PRIORITIES:\n   - Urgency > Direct address",
    "render_version": "prompt_spec_v1",
    "validation": {
      "status": "ready",
      "warnings": [],
      "errors": []
    },
    "allowed_fields_version": "v1.0.0",
    "unmapped_rules": []
  }'::jsonb,
  'ready',
  true,
  true,
  1,
  false,
  now(),
  now()
    WHERE NOT EXISTS (
      SELECT 1 FROM logic_sets WHERE slug = 'direct-response-classic'
    );
  END IF;
END $$;