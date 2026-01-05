-- Prevent duplicate stage2 jobs at the database level
-- Only ONE pending/running stage2 job can exist per project at a time
-- This ensures atomic coordination across all triggers (auto-process, pipeline-events, reaper)
CREATE UNIQUE INDEX IF NOT EXISTS idx_jobs_one_stage2_per_project
ON jobs (project_id)
WHERE type = 'stage2' AND status IN ('pending', 'running');