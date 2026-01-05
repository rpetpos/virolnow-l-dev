-- Add file_size_bytes column to clips table for ETA calculations
ALTER TABLE public.clips 
ADD COLUMN file_size_bytes bigint DEFAULT NULL;

-- Add index for potential queries on file size
CREATE INDEX idx_clips_file_size ON public.clips(file_size_bytes) WHERE file_size_bytes IS NOT NULL;