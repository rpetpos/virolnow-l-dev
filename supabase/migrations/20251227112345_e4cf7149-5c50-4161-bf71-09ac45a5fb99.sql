-- ============================================================
-- ATOMIC JOB CLAIMING FUNCTION
-- Uses FOR UPDATE SKIP LOCKED for race-condition-free claiming
-- Used by queue-processor to claim pending render jobs
-- ============================================================

CREATE OR REPLACE FUNCTION public.claim_render_jobs(
  max_jobs integer,
  processor_id text DEFAULT NULL
)
RETURNS SETOF render_queue
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  RETURN QUERY
  WITH claimed AS (
    SELECT rq.*
    FROM render_queue rq
    WHERE rq.status = 'pending'
      AND (rq.next_retry_at IS NULL OR rq.next_retry_at <= now())
      AND rq.attempts < COALESCE(rq.max_attempts, 12)
    ORDER BY rq.priority DESC, rq.created_at ASC
    LIMIT max_jobs
    FOR UPDATE SKIP LOCKED
  )
  UPDATE render_queue rq
  SET 
    status = 'claimed',
    claimed_at = now()
  FROM claimed c
  WHERE rq.id = c.id
  RETURNING rq.*;
END;
$$;

-- Grant execute permission to service_role
GRANT EXECUTE ON FUNCTION public.claim_render_jobs(integer, text) TO service_role;