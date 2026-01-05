-- Create cloud_run_logs table for permanent log storage
CREATE TABLE public.cloud_run_logs (
  id UUID NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  clip_id UUID REFERENCES public.clips(id) ON DELETE SET NULL,
  project_id UUID REFERENCES public.projects(id) ON DELETE SET NULL,
  worker_id TEXT,
  level TEXT NOT NULL DEFAULT 'info',
  operation TEXT NOT NULL,
  message TEXT NOT NULL,
  metadata JSONB,
  duration_ms INTEGER,
  
  CONSTRAINT valid_level CHECK (level IN ('debug', 'info', 'warn', 'error'))
);

-- Create indexes for fast queries
CREATE INDEX idx_cloud_run_logs_clip_id ON public.cloud_run_logs(clip_id);
CREATE INDEX idx_cloud_run_logs_project_id ON public.cloud_run_logs(project_id);
CREATE INDEX idx_cloud_run_logs_created_at ON public.cloud_run_logs(created_at DESC);
CREATE INDEX idx_cloud_run_logs_level ON public.cloud_run_logs(level);
CREATE INDEX idx_cloud_run_logs_operation ON public.cloud_run_logs(operation);

-- Composite index for common query patterns
CREATE INDEX idx_cloud_run_logs_level_created ON public.cloud_run_logs(level, created_at DESC);

-- Enable RLS
ALTER TABLE public.cloud_run_logs ENABLE ROW LEVEL SECURITY;

-- Service role can insert (for Cloud Run worker)
CREATE POLICY "Service role can insert logs"
ON public.cloud_run_logs
FOR INSERT
TO service_role
WITH CHECK (true);

-- Service role can read all logs
CREATE POLICY "Service role can read all logs"
ON public.cloud_run_logs
FOR SELECT
TO service_role
USING (true);

-- Authenticated users can read logs for their projects
CREATE POLICY "Users can read logs for their projects"
ON public.cloud_run_logs
FOR SELECT
TO authenticated
USING (
  project_id IN (
    SELECT id FROM public.projects WHERE user_id = auth.uid()
  )
);

-- Add comment
COMMENT ON TABLE public.cloud_run_logs IS 'Structured logs from Cloud Run video-analyzer for debugging and monitoring';