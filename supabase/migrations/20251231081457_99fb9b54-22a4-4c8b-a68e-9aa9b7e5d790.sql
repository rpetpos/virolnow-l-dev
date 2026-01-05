-- =========================================================================
-- LIFECYCLE TELEMETRY MIGRATION
-- Add terminal_key for idempotent terminal events + cancelled_at for outputs
-- =========================================================================

-- 1. Add terminal_key column to telemetry_events (if table exists)
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.tables 
    WHERE table_schema = 'public' 
    AND table_name = 'telemetry_events'
  ) THEN
    ALTER TABLE public.telemetry_events 
    ADD COLUMN IF NOT EXISTS terminal_key TEXT;
    
    -- 2. Create unique partial index for terminal events only
    -- This enforces exactly-one terminal event per correlation_id
    CREATE UNIQUE INDEX IF NOT EXISTS idx_telemetry_terminal_unique 
    ON public.telemetry_events (terminal_key) 
    WHERE terminal_key IS NOT NULL;

    -- 3. Create index for correlation-based queries (lifecycle view)
    CREATE INDEX IF NOT EXISTS idx_telemetry_correlation 
    ON public.telemetry_events ((event_data->>'correlation_id'), (event_data->>'correlation_type'));

    -- 4. Create index for terminal reason queries
    CREATE INDEX IF NOT EXISTS idx_telemetry_terminal_reason
    ON public.telemetry_events ((event_data->>'terminal_reason'))
    WHERE event_data->>'is_terminal' = 'true';
    
    -- Add comment for documentation
    COMMENT ON COLUMN public.telemetry_events.terminal_key IS 'Unique key for terminal events: {correlation_type}:{correlation_id}:terminal. NULL for non-terminal events.';
  END IF;
END $$;

-- 5. Add cancelled_at column to outputs for cancellation enforcement
ALTER TABLE public.outputs 
ADD COLUMN IF NOT EXISTS cancelled_at TIMESTAMP WITH TIME ZONE;

-- 6. Create index for cancelled outputs lookup
CREATE INDEX IF NOT EXISTS idx_outputs_cancelled_at 
ON public.outputs (id) WHERE cancelled_at IS NOT NULL;

-- 7. Add comment for documentation
COMMENT ON COLUMN public.outputs.cancelled_at IS 'Timestamp when output was cancelled. Used for cancel-before-success enforcement.';