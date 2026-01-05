-- Fix the claim_render_jobs function to properly support fair-share mode
-- The previous version had issues with FOR UPDATE in CTEs
-- This version uses a simpler, more robust approach

CREATE OR REPLACE FUNCTION public.claim_render_jobs(
  max_jobs integer,
  processor_id text DEFAULT NULL
)
RETURNS SETOF render_queue
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  user_mode text;
BEGIN
  -- For simplicity and correctness, we'll handle both modes in one query
  -- The key insight: we can compute the ordering dynamically
  
  RETURN QUERY
  WITH 
  -- Get last claimed time per project for fair-share ordering
  project_last_scheduled AS (
    SELECT 
      rq.project_id,
      MAX(rq.claimed_at) as last_claimed_at
    FROM render_queue rq
    WHERE rq.claimed_at IS NOT NULL
    GROUP BY rq.project_id
  ),
  -- Get eligible jobs with computed ordering
  eligible_jobs AS (
    SELECT 
      rq.id,
      rq.user_id,
      rq.project_id,
      rq.priority,
      rq.created_at,
      COALESCE(us.project_priority_mode, 'fifo') as priority_mode,
      COALESCE(pls.last_claimed_at, '1970-01-01'::timestamptz) as last_project_claim
    FROM render_queue rq
    LEFT JOIN user_settings us ON us.user_id = rq.user_id
    LEFT JOIN project_last_scheduled pls ON pls.project_id = rq.project_id
    WHERE rq.status = 'pending'
      AND (rq.next_retry_at IS NULL OR rq.next_retry_at <= now())
      AND rq.attempts < COALESCE(rq.max_attempts, 12)
  ),
  -- Select and lock jobs in the right order
  -- FIFO users: priority DESC, created_at ASC
  -- Fair-share users: priority DESC, last_project_claim ASC (round-robin), created_at ASC
  claimed AS (
    SELECT ej.id
    FROM eligible_jobs ej
    ORDER BY 
      ej.priority DESC,
      -- Fair-share: interleave projects by last claim time
      -- FIFO: ignore project claim time, just use created_at
      CASE 
        WHEN ej.priority_mode = 'fair_share' 
        THEN ej.last_project_claim 
        ELSE '1970-01-01'::timestamptz 
      END ASC,
      ej.created_at ASC
    LIMIT max_jobs
  )
  UPDATE render_queue rq
  SET 
    status = 'claimed',
    claimed_at = now()
  FROM claimed c
  WHERE rq.id = c.id
    AND rq.status = 'pending'  -- Double-check to handle race conditions
  RETURNING rq.*;
END;
$$;

-- Add comment explaining the function
COMMENT ON FUNCTION public.claim_render_jobs(integer, text) IS 
'Atomically claims render jobs from the queue. Supports two priority modes:
- FIFO (default): Jobs processed in creation order
- fair_share: Round-robin across projects based on last claim time
The mode is determined by each user''s project_priority_mode setting.';