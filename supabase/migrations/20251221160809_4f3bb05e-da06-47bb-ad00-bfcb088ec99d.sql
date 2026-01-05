-- Add brief caching settings to user_settings table
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.tables 
    WHERE table_schema = 'public' 
    AND table_name = 'user_settings'
  ) THEN
    ALTER TABLE public.user_settings 
    ADD COLUMN IF NOT EXISTS remember_brief_enabled boolean NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS cached_brief_data jsonb DEFAULT NULL;
  END IF;
END $$;