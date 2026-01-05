-- Patch: Fix golden_brief backfill with correct version, goal_type, and CTA normalization
-- Only updates rows that actually have issues (safer approach)
UPDATE projects
SET golden_brief = golden_brief || jsonb_build_object(
  'golden_brief_version', 'v1',
  'goal_type', CASE 
    WHEN video_type IN ('direct_response_ad', 'promo') THEN 'sell_product'
    WHEN video_type IN ('testimonial', 'ugc_style') THEN 'generate_leads'
    ELSE 'increase_awareness'
  END,
  'goal_other_text', NULL,
  'cta_text', CASE 
    WHEN length(golden_brief->>'cta_text') > 140 
    THEN left(golden_brief->>'cta_text', 137) || '...'
    ELSE golden_brief->>'cta_text'
  END,
  'updated_at', now()::text
)
WHERE golden_brief IS NOT NULL
  AND (
    golden_brief->>'golden_brief_version' IS NULL
    OR golden_brief->>'goal_type' = 'other'
    OR length(golden_brief->>'cta_text') > 140
  );