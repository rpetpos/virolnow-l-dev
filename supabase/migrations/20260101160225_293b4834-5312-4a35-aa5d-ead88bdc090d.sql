-- Phase 1: Fix terminal_key constraint for telemetry upserts
-- The existing partial unique INDEX doesn't work with Supabase JS onConflict
-- We need an actual UNIQUE CONSTRAINT

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.tables 
    WHERE table_schema = 'public' 
    AND table_name = 'telemetry_events'
  ) THEN
    -- Drop the partial unique index that doesn't work with Supabase JS upsert
    DROP INDEX IF EXISTS idx_telemetry_terminal_unique;

    -- Add proper UNIQUE CONSTRAINT on terminal_key
    -- PostgreSQL allows multiple NULLs in unique constraints, so non-terminal events work fine
    -- Terminal events use terminal_key = '{type}:{id}:terminal' for exactly-one guarantee
    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint 
      WHERE conname = 'telemetry_events_terminal_key_unique'
    ) THEN
      ALTER TABLE telemetry_events 
      ADD CONSTRAINT telemetry_events_terminal_key_unique 
      UNIQUE (terminal_key);
    END IF;
  END IF;
END $$;