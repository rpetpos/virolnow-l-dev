-- Add feature flag for AI coherence fallback
-- This flag controls whether AI is used when keyword coherence score is low

DO $$
BEGIN
  -- Only insert if feature_flags table exists
  IF EXISTS (
    SELECT 1 FROM information_schema.tables 
    WHERE table_schema = 'public' 
    AND table_name = 'feature_flags'
  ) THEN
    INSERT INTO feature_flags (key, value, description, scope, is_public_safe)
    SELECT 
      'coherence_ai_fallback_enabled',
      'true'::jsonb,
      'Enable AI-powered coherence check when keyword score is below 15%. Uses Gemini 2.5 Flash for semantic understanding to reduce false positives.',
      'global',
      false
    WHERE NOT EXISTS (
      SELECT 1 FROM feature_flags 
      WHERE key = 'coherence_ai_fallback_enabled' 
      AND scope = 'global'
    );
  ELSE
    RAISE WARNING 'feature_flags table does not exist. Skipping feature flag insertion.';
  END IF;
END $$;