-- Add corrected_gcs_uri column to store brightness/contrast corrected video URIs
ALTER TABLE public.clip_analysis 
ADD COLUMN IF NOT EXISTS corrected_gcs_uri TEXT DEFAULT NULL;

-- Add a comment explaining the column
COMMENT ON COLUMN public.clip_analysis.corrected_gcs_uri IS 'GCS URI of the FFmpeg-corrected video clip with normalized brightness/contrast. Used when auto_balance_brightness is enabled.';