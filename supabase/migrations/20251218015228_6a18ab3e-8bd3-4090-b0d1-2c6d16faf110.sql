-- Add render_engine and error_message columns to outputs table
-- This supports the custom video compositor feature flag

ALTER TABLE public.outputs 
ADD COLUMN IF NOT EXISTS render_engine TEXT NOT NULL DEFAULT 'shotstack';

ALTER TABLE public.outputs 
ADD COLUMN IF NOT EXISTS error_message TEXT;

-- Add comment for documentation
COMMENT ON COLUMN public.outputs.render_engine IS 'Render engine used: shotstack (default) or custom';
COMMENT ON COLUMN public.outputs.error_message IS 'Error message if render failed';