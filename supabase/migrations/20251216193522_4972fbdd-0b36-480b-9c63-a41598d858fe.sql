-- Add allow_project_subtitle_overrides to user_settings
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.tables 
    WHERE table_schema = 'public' 
    AND table_name = 'user_settings'
  ) THEN
    ALTER TABLE public.user_settings 
    ADD COLUMN IF NOT EXISTS allow_project_subtitle_overrides boolean NOT NULL DEFAULT false;
    
    COMMENT ON COLUMN public.user_settings.allow_project_subtitle_overrides IS 'When true, projects can have custom subtitle settings that override global defaults';
  END IF;
END $$;

-- Add subtitle_settings JSONB to projects table for per-project overrides
ALTER TABLE public.projects 
ADD COLUMN IF NOT EXISTS subtitle_settings jsonb DEFAULT NULL;

-- Add comment for clarity
COMMENT ON COLUMN public.projects.subtitle_settings IS 'Project-specific subtitle settings that override user global settings when allow_project_subtitle_overrides is enabled';