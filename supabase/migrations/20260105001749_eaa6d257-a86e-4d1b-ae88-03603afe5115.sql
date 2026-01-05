-- Phase 1.3: Add indexes for subtitle performance telemetry queries
-- These enable efficient querying of subtitle_render_timing and composition_instance_state events

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.tables 
    WHERE table_schema = 'public' 
    AND table_name = 'telemetry_events'
  ) THEN
    -- Index for subtitle render timing queries (24h lookback)
    CREATE INDEX IF NOT EXISTS idx_telemetry_subtitle_render 
    ON telemetry_events(event_name, created_at DESC) 
    WHERE event_name = 'subtitle_render_timing';

    -- Index for composition instance state queries
    CREATE INDEX IF NOT EXISTS idx_telemetry_composition_instance
    ON telemetry_events(event_name, created_at DESC) 
    WHERE event_name = 'composition_instance_state';

    -- Index for compositor warmup events
    CREATE INDEX IF NOT EXISTS idx_telemetry_compositor_warmup
    ON telemetry_events(event_name, created_at DESC) 
    WHERE event_name = 'compositor_warmup';
  END IF;
END $$;