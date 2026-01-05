-- Add next_retry_at column to render_queue for exponential backoff
ALTER TABLE public.render_queue 
ADD COLUMN IF NOT EXISTS next_retry_at TIMESTAMP WITH TIME ZONE DEFAULT NULL;

-- Also increase max_attempts default to 5
ALTER TABLE public.render_queue 
ALTER COLUMN max_attempts SET DEFAULT 5;