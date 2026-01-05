-- Phase 2: Add audio stripping tracking fields to clips table

-- Add gcs_uri_noaudio to store the no-audio video URI
ALTER TABLE public.clips 
ADD COLUMN IF NOT EXISTS gcs_uri_noaudio TEXT;

-- Add noaudio_status to track stripping outcome
-- Values: 'pending', 'success', 'failed', 'skipped'
ALTER TABLE public.clips 
ADD COLUMN IF NOT EXISTS noaudio_status TEXT DEFAULT 'pending';

-- Add noaudio_error_message for failure diagnostics
ALTER TABLE public.clips 
ADD COLUMN IF NOT EXISTS noaudio_error_message TEXT;

-- Add index for querying by noaudio_status
CREATE INDEX IF NOT EXISTS idx_clips_noaudio_status ON public.clips(noaudio_status);