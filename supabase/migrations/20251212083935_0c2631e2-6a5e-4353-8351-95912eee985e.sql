-- Add unique constraint on clip_id for upsert operations
ALTER TABLE public.clip_analysis 
ADD CONSTRAINT clip_analysis_clip_id_unique UNIQUE (clip_id);