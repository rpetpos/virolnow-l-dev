-- Phase 1: Add clip processing fields for durable worker pattern

-- 1. Add processing tracking columns to clips table
ALTER TABLE public.clips
ADD COLUMN IF NOT EXISTS queued_at TIMESTAMPTZ DEFAULT NULL,
ADD COLUMN IF NOT EXISTS processing_started_at TIMESTAMPTZ DEFAULT NULL,
ADD COLUMN IF NOT EXISTS processing_heartbeat_at TIMESTAMPTZ DEFAULT NULL,
ADD COLUMN IF NOT EXISTS processing_worker_id TEXT DEFAULT NULL,
ADD COLUMN IF NOT EXISTS processing_attempt INTEGER DEFAULT 0;

-- 2. Add analysis_version to clip_analysis table (single row per clip, version as marker)
ALTER TABLE public.clip_analysis
ADD COLUMN IF NOT EXISTS analysis_version TEXT DEFAULT 'gemini-2.5-flash-v1';

-- 3. Create index for reaper efficiency (finds stale clips quickly)
CREATE INDEX IF NOT EXISTS idx_clips_processing_status_heartbeat 
ON public.clips (status, processing_heartbeat_at) 
WHERE status IN ('queued', 'analyzing');

-- 4. Create index for queued clips
CREATE INDEX IF NOT EXISTS idx_clips_queued_at
ON public.clips (queued_at)
WHERE status = 'queued';

-- 5. Ensure clip_analysis has unique constraint on clip_id (for upsert)
-- First check if constraint exists, if not add it
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint 
    WHERE conname = 'clip_analysis_clip_id_unique' 
    AND conrelid = 'public.clip_analysis'::regclass
  ) THEN
    ALTER TABLE public.clip_analysis
    ADD CONSTRAINT clip_analysis_clip_id_unique UNIQUE (clip_id);
  END IF;
EXCEPTION WHEN duplicate_object THEN
  -- Constraint already exists, ignore
  NULL;
END $$;