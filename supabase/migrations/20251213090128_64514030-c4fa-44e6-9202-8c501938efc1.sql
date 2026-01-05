-- Add error_message column to clips table for storing analysis error details
ALTER TABLE public.clips ADD COLUMN IF NOT EXISTS error_message TEXT DEFAULT NULL;

-- Add index for querying clips with errors
CREATE INDEX IF NOT EXISTS idx_clips_status ON public.clips(status);

-- Comment for documentation
COMMENT ON COLUMN public.clips.error_message IS 'Stores error details when clip analysis or processing fails';