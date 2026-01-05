-- Add auto brightness/contrast balancing feature to projects table
-- This enables automatic normalization of brightness/contrast across all clips in a video

ALTER TABLE public.projects 
ADD COLUMN auto_balance_brightness BOOLEAN NOT NULL DEFAULT true;

-- Add comment explaining the field
COMMENT ON COLUMN public.projects.auto_balance_brightness IS 'When enabled, automatically balances brightness and contrast across all video clips for uniform visual quality during rendering';