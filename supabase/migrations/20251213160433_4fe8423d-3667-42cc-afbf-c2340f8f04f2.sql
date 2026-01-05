-- Add cancelled_at field to clips table for proper cancellation tracking
ALTER TABLE public.clips ADD COLUMN IF NOT EXISTS cancelled_at TIMESTAMPTZ DEFAULT NULL;

-- Create index for cancelled_at to help reaper skip cancelled clips efficiently
CREATE INDEX IF NOT EXISTS idx_clips_cancelled_at ON public.clips(cancelled_at) WHERE cancelled_at IS NOT NULL;

-- Add updated_at to clip_analysis for re-analysis tracking (keep created_at for initial insert)
ALTER TABLE public.clip_analysis ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT now();

-- Create trigger to auto-update updated_at on clip_analysis
CREATE OR REPLACE FUNCTION public.update_clip_analysis_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SET search_path = public;

DROP TRIGGER IF EXISTS update_clip_analysis_updated_at ON public.clip_analysis;
CREATE TRIGGER update_clip_analysis_updated_at
BEFORE UPDATE ON public.clip_analysis
FOR EACH ROW
EXECUTE FUNCTION public.update_clip_analysis_updated_at();