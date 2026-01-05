-- ============================================================
-- GOLDEN BRIEF SYSTEM - Phase 1 Database Schema (Complete)
-- Zero-risk additive changes (all nullable columns with defaults)
-- ============================================================

-- 1. Create brand_profiles table for website extraction storage
CREATE TABLE IF NOT EXISTS public.brand_profiles (
  id uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  user_id uuid NOT NULL,
  source_type text NOT NULL CHECK (source_type IN ('website', 'manual')),
  source_url text,
  source_input text,
  extraction_mode text CHECK (extraction_mode IN ('single_page', 'multi_page')),
  pages_used text[] DEFAULT '{}',
  raw_extraction jsonb,
  brand_data jsonb NOT NULL DEFAULT '{}',
  brand_category text,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'extracting', 'ready', 'failed')),
  error_message text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Enable RLS on brand_profiles
ALTER TABLE public.brand_profiles ENABLE ROW LEVEL SECURITY;

-- RLS policies for brand_profiles
DROP POLICY IF EXISTS "Users can view their own brand profiles" ON public.brand_profiles;
CREATE POLICY "Users can view their own brand profiles"
  ON public.brand_profiles FOR SELECT
  USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can create their own brand profiles" ON public.brand_profiles;
CREATE POLICY "Users can create their own brand profiles"
  ON public.brand_profiles FOR INSERT
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can update their own brand profiles" ON public.brand_profiles;
CREATE POLICY "Users can update their own brand profiles"
  ON public.brand_profiles FOR UPDATE
  USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can delete their own brand profiles" ON public.brand_profiles;
CREATE POLICY "Users can delete their own brand profiles"
  ON public.brand_profiles FOR DELETE
  USING (auth.uid() = user_id);

-- Trigger for updated_at on brand_profiles
DROP TRIGGER IF EXISTS update_brand_profiles_updated_at ON public.brand_profiles;
CREATE TRIGGER update_brand_profiles_updated_at
  BEFORE UPDATE ON public.brand_profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.update_updated_at_column();

-- 2. Add columns to projects table for Golden Brief
ALTER TABLE public.projects 
  ADD COLUMN IF NOT EXISTS brief_mode text DEFAULT 'expert',
  ADD COLUMN IF NOT EXISTS golden_brief jsonb,
  ADD COLUMN IF NOT EXISTS brand_profile_id uuid,
  ADD COLUMN IF NOT EXISTS requires_brief_review boolean DEFAULT false;

-- Add brief_mode check constraint if it doesn't exist
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'projects_brief_mode_check') THEN
    ALTER TABLE public.projects ADD CONSTRAINT projects_brief_mode_check CHECK (brief_mode IN ('smart', 'expert'));
  END IF;
END $$;

-- Add foreign key constraint if it doesn't exist
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'projects_brand_profile_id_fkey') THEN
    ALTER TABLE public.projects ADD CONSTRAINT projects_brand_profile_id_fkey 
      FOREIGN KEY (brand_profile_id) REFERENCES public.brand_profiles(id) ON DELETE SET NULL;
  END IF;
END $$;

-- Index for brand_profile lookup
CREATE INDEX IF NOT EXISTS idx_projects_brand_profile_id ON public.projects(brand_profile_id) WHERE brand_profile_id IS NOT NULL;

-- 3. Add columns to jobs table for coherence gating
ALTER TABLE public.jobs 
  ADD COLUMN IF NOT EXISTS coherence_result jsonb,
  ADD COLUMN IF NOT EXISTS coherence_override_reason text,
  ADD COLUMN IF NOT EXISTS coherence_overridden_at timestamptz,
  ADD COLUMN IF NOT EXISTS coherence_overridden_by uuid;

-- Update jobs status check constraint to include blocked_coherence
-- Include all existing status values: pending, running, completed, complete, failed, cancelled, blocked_coherence
ALTER TABLE public.jobs DROP CONSTRAINT IF EXISTS jobs_status_check;
ALTER TABLE public.jobs ADD CONSTRAINT jobs_status_check 
  CHECK (status IN ('pending', 'running', 'completed', 'complete', 'failed', 'cancelled', 'blocked_coherence'));

-- 4. Add feature flags for Smart Mode and Coherence Blocking
INSERT INTO public.feature_flags (key, scope, value, description, is_public_safe)
SELECT 'smart_mode_enabled', 'global', 'false'::jsonb, 'Enable Smart Mode for new project creation (AI-synthesized briefs from website/description)', true
WHERE NOT EXISTS (SELECT 1 FROM public.feature_flags WHERE key = 'smart_mode_enabled' AND scope = 'global' AND scope_id IS NULL);

INSERT INTO public.feature_flags (key, scope, value, description, is_public_safe)
SELECT 'coherence_blocking_enabled', 'global', 'false'::jsonb, 'Enable blocking behavior for coherence mismatches (vs warning only)', true
WHERE NOT EXISTS (SELECT 1 FROM public.feature_flags WHERE key = 'coherence_blocking_enabled' AND scope = 'global' AND scope_id IS NULL);

-- 5. Backfill existing projects with golden_brief from current fields
-- Uses safe defaults: if CTA is blank, set to "Learn more" with low confidence
UPDATE public.projects
SET golden_brief = jsonb_build_object(
  'goal_type', 'other',
  'goal_other_text', COALESCE(NULLIF(call_to_action, ''), 'Drive engagement'),
  'cta_text', CASE 
    WHEN call_to_action IS NULL OR call_to_action = '' THEN 'Learn more'
    ELSE call_to_action 
  END,
  'platform', COALESCE(target_platform, 'general'),
  'target_duration_seconds', COALESCE(target_duration_seconds, 60),
  'video_type', COALESCE(video_type, 'general'),
  'tone', COALESCE(tone, 'neutral'),
  'brand_context', jsonb_build_object(
    'brand_name', NULL,
    'brand_description', NULL,
    'value_propositions', '[]'::jsonb
  ),
  'creative_angle', NULL,
  'proof_points', '[]'::jsonb,
  'offer', jsonb_build_object('type', 'none'),
  'claims_policy', jsonb_build_object(
    'allow_sensitive_claims', false,
    'prohibited_phrases', '["guaranteed", "miracle", "cure", "risk-free", "100%", "instant results", "no risk"]'::jsonb,
    'required_disclaimer', NULL
  ),
  'confidence_scores', jsonb_build_object(
    'cta', CASE 
      WHEN call_to_action IS NULL OR call_to_action = '' THEN 0.2
      ELSE 1.0 
    END,
    'brand', 0.0,
    'creative_angle', 0.0,
    'overall', CASE 
      WHEN call_to_action IS NULL OR call_to_action = '' THEN 0.2
      ELSE 0.6 
    END
  ),
  'created_at', now(),
  'updated_at', now()
)
WHERE golden_brief IS NULL;