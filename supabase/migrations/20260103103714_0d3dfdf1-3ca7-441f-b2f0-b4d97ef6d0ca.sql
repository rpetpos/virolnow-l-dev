-- Add project_priority_mode column to user_settings
-- 'fifo' = Projects processed in creation order (one finishes before next)
-- 'fair_share' = Round-robin across projects (all progress together)
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.tables 
    WHERE table_schema = 'public' 
    AND table_name = 'user_settings'
  ) THEN
    ALTER TABLE public.user_settings 
    ADD COLUMN IF NOT EXISTS project_priority_mode text NOT NULL DEFAULT 'fifo';

    -- Add max_concurrent_renders column for future per-user scaling
    ALTER TABLE public.user_settings 
    ADD COLUMN IF NOT EXISTS max_concurrent_renders integer NOT NULL DEFAULT 3;
  END IF;
END $$;

-- Create improved claim_render_jobs function that supports fair-share mode
-- This function checks the user's preference and orders jobs accordingly
CREATE OR REPLACE FUNCTION public.claim_render_jobs(
  max_jobs integer,
  processor_id text DEFAULT NULL
)
RETURNS SETOF render_queue
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  RETURN QUERY
  WITH 
  -- Get user priority preferences
  user_prefs AS (
    SELECT 
      us.user_id,
      COALESCE(us.project_priority_mode, 'fifo') as priority_mode
    FROM user_settings us
  ),
  -- Get last scheduled time per project for fair-share
  project_last_scheduled AS (
    SELECT 
      rq.project_id,
      MAX(rq.claimed_at) as last_claimed_at
    FROM render_queue rq
    WHERE rq.status IN ('claimed', 'processing', 'complete')
      AND rq.claimed_at IS NOT NULL
    GROUP BY rq.project_id
  ),
  -- Rank jobs with fair-share support
  ranked_jobs AS (
    SELECT 
      rq.*,
      COALESCE(up.priority_mode, 'fifo') as user_priority_mode,
      pls.last_claimed_at,
      -- FIFO: order by priority then created_at
      -- Fair-share: order by priority, then last_claimed_at (oldest first), then created_at
      CASE 
        WHEN COALESCE(up.priority_mode, 'fifo') = 'fair_share' THEN
          ROW_NUMBER() OVER (
            ORDER BY 
              rq.priority DESC,
              COALESCE(pls.last_claimed_at, '1970-01-01'::timestamptz) ASC,
              rq.created_at ASC
          )
        ELSE
          ROW_NUMBER() OVER (
            ORDER BY rq.priority DESC, rq.created_at ASC
          )
      END as claim_order
    FROM render_queue rq
    LEFT JOIN user_prefs up ON up.user_id = rq.user_id
    LEFT JOIN project_last_scheduled pls ON pls.project_id = rq.project_id
    WHERE rq.status = 'pending'
      AND (rq.next_retry_at IS NULL OR rq.next_retry_at <= now())
      AND rq.attempts < COALESCE(rq.max_attempts, 12)
  ),
  -- Claim the top N jobs
  claimed AS (
    SELECT rj.*
    FROM ranked_jobs rj
    ORDER BY rj.claim_order ASC
    LIMIT max_jobs
    FOR UPDATE OF rj SKIP LOCKED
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