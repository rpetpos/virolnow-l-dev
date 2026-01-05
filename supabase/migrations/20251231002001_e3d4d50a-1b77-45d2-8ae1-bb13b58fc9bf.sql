-- Idempotent insert of kill-switch flags with JSONB boolean values
-- Safe to re-run: uses WHERE NOT EXISTS to avoid duplicates

INSERT INTO feature_flags (key, scope, scope_id, value, description, is_public_safe)
SELECT 'kill_all_renders', 'global', NULL, 'false'::jsonb, 'Emergency stop: prevents all new render jobs from starting', false
WHERE NOT EXISTS (
  SELECT 1 FROM feature_flags WHERE key = 'kill_all_renders' AND scope = 'global' AND scope_id IS NULL
);

INSERT INTO feature_flags (key, scope, scope_id, value, description, is_public_safe)
SELECT 'kill_new_analysis', 'global', NULL, 'false'::jsonb, 'Emergency stop: prevents all new clip analysis jobs from starting', false
WHERE NOT EXISTS (
  SELECT 1 FROM feature_flags WHERE key = 'kill_new_analysis' AND scope = 'global' AND scope_id IS NULL
);

INSERT INTO feature_flags (key, scope, scope_id, value, description, is_public_safe)
SELECT 'reduce_variants_to_one', 'global', NULL, 'false'::jsonb, 'Force all projects to generate only 1 variant to reduce costs', false
WHERE NOT EXISTS (
  SELECT 1 FROM feature_flags WHERE key = 'reduce_variants_to_one' AND scope = 'global' AND scope_id IS NULL
);

INSERT INTO feature_flags (key, scope, scope_id, value, description, is_public_safe)
SELECT 'require_credits', 'global', NULL, 'false'::jsonb, 'Users must have credits to process jobs', false
WHERE NOT EXISTS (
  SELECT 1 FROM feature_flags WHERE key = 'require_credits' AND scope = 'global' AND scope_id IS NULL
);