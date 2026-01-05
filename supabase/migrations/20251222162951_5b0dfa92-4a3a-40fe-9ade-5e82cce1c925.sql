-- Add stage2_model column to user_settings table
-- Allows users to select their preferred Gemini model for Stage 2 (edit plan generation)
-- Options: 'gemini-2.5-flash' (default, faster) or 'gemini-2.5-pro' (higher quality)
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.tables 
    WHERE table_schema = 'public' 
    AND table_name = 'user_settings'
  ) THEN
    ALTER TABLE public.user_settings 
    ADD COLUMN IF NOT EXISTS stage2_model TEXT DEFAULT 'gemini-2.5-flash';
  END IF;
END $$;