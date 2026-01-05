-- ============================================================
-- RENDER QUEUE TABLE - Production-Grade Scalable Rendering
-- ============================================================
-- This table manages render job queuing to prevent race conditions,
-- duplicate renders, and compositor overload. The queue-processor
-- edge function claims jobs from here and submits to compositor.

CREATE TABLE public.render_queue (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  
  -- Foreign keys
  output_id UUID NOT NULL REFERENCES public.outputs(id) ON DELETE CASCADE,
  edit_plan_id UUID NOT NULL REFERENCES public.edit_plans(id) ON DELETE CASCADE,
  project_id UUID NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  user_id UUID NOT NULL,
  job_id UUID REFERENCES public.jobs(id) ON DELETE SET NULL, -- Links to auto_process job
  
  -- Status tracking
  status TEXT NOT NULL DEFAULT 'pending',
  priority INTEGER DEFAULT 0, -- Higher = process first (for manual re-renders)
  
  -- Retry management
  attempts INTEGER DEFAULT 0,
  max_attempts INTEGER DEFAULT 3,
  last_error TEXT,
  
  -- Timestamps
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  claimed_at TIMESTAMPTZ, -- When queue-processor claimed it
  started_at TIMESTAMPTZ, -- When compositor started processing
  completed_at TIMESTAMPTZ,
  
  -- Constraints
  CONSTRAINT render_queue_status_check CHECK (status IN ('pending', 'claimed', 'processing', 'complete', 'failed', 'cancelled')),
  CONSTRAINT render_queue_output_unique UNIQUE (output_id) -- One queue entry per output
);

-- ============================================================
-- INDEXES for efficient queue operations
-- ============================================================

-- Primary query: Find pending jobs ordered by priority and age
CREATE INDEX idx_render_queue_pending ON public.render_queue(status, priority DESC, created_at ASC) 
  WHERE status = 'pending';

-- Count processing jobs (for capacity check)
CREATE INDEX idx_render_queue_processing ON public.render_queue(status) 
  WHERE status IN ('claimed', 'processing');

-- Find queue entries by project (for reaper scope)
CREATE INDEX idx_render_queue_project ON public.render_queue(project_id, status);

-- Find queue entries by job_id (for reaper scope to specific auto_process job)
CREATE INDEX idx_render_queue_job ON public.render_queue(job_id, status);

-- Cleanup: Find old completed entries
CREATE INDEX idx_render_queue_completed ON public.render_queue(completed_at) 
  WHERE status IN ('complete', 'failed');

-- ============================================================
-- ROW LEVEL SECURITY
-- ============================================================

ALTER TABLE public.render_queue ENABLE ROW LEVEL SECURITY;

-- Users can view their own queue entries
CREATE POLICY "Users can view their own queue entries"
  ON public.render_queue
  FOR SELECT
  USING (auth.uid() = user_id);

-- Users can create queue entries for their projects
CREATE POLICY "Users can create their own queue entries"
  ON public.render_queue
  FOR INSERT
  WITH CHECK (auth.uid() = user_id);

-- Users can update their own queue entries (for cancellation)
CREATE POLICY "Users can update their own queue entries"
  ON public.render_queue
  FOR UPDATE
  USING (auth.uid() = user_id);

-- Users can delete their own queue entries
CREATE POLICY "Users can delete their own queue entries"
  ON public.render_queue
  FOR DELETE
  USING (auth.uid() = user_id);

-- ============================================================
-- TRIGGER for updated_at (if we add it later)
-- ============================================================
-- Note: Not adding updated_at for now as we use claimed_at/started_at/completed_at