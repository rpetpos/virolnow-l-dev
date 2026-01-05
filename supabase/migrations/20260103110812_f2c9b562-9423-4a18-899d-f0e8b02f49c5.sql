-- ============================================================================
-- EVENT-DRIVEN PIPELINE ORCHESTRATION
-- 
-- Creates database triggers that use pg_net to call the pipeline-events
-- edge function immediately when key state changes occur. This replaces
-- frequent polling with instant event-driven reactions.
--
-- TRIGGERS:
-- 1. on_clip_analysis_insert - When analysis completes → check Stage 2
-- 2. on_output_status_change - When output completes → check job finalization
--
-- ARCHITECTURE:
-- - pg_net makes async HTTP calls (fire-and-forget, non-blocking)
-- - Edge function handles idempotency and state checking
-- - Reaper still runs as safety net for edge cases
-- ============================================================================

-- Enable pg_net extension if not already enabled
CREATE EXTENSION IF NOT EXISTS pg_net WITH SCHEMA extensions;

-- ============================================================================
-- TRIGGER 1: Clip Analysis Complete → Check Stage 2
-- Fires when a clip_analysis record is inserted (analysis completed)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.notify_clip_analyzed()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _project_id uuid;
  _supabase_url text;
  _internal_token text;
BEGIN
  -- Get the project_id from the clip
  SELECT project_id INTO _project_id
  FROM clips
  WHERE id = NEW.clip_id;
  
  IF _project_id IS NULL THEN
    RETURN NEW;
  END IF;
  
  -- Get secrets from vault (these are set via Supabase secrets)
  _supabase_url := current_setting('app.settings.supabase_url', true);
  _internal_token := current_setting('app.settings.internal_service_token', true);
  
  -- Fallback to hardcoded URL if setting not available
  IF _supabase_url IS NULL OR _supabase_url = '' THEN
    _supabase_url := 'https://brudehyljuveopcugwxm.supabase.co';
  END IF;
  
  -- Fire-and-forget HTTP call to pipeline-events
  -- pg_net.http_post is async and non-blocking
  PERFORM extensions.http_post(
    url := _supabase_url || '/functions/v1/pipeline-events',
    body := jsonb_build_object(
      'type', 'clip_analyzed',
      'clip_id', NEW.clip_id,
      'project_id', _project_id
    ),
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-internal-token', COALESCE(_internal_token, '')
    )
  );
  
  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  -- Never fail the insert due to notification errors
  RAISE WARNING '[notify_clip_analyzed] Failed to notify: %', SQLERRM;
  RETURN NEW;
END;
$$;

-- Create trigger on clip_analysis INSERT
DROP TRIGGER IF EXISTS trigger_clip_analyzed ON clip_analysis;
CREATE TRIGGER trigger_clip_analyzed
  AFTER INSERT ON clip_analysis
  FOR EACH ROW
  EXECUTE FUNCTION notify_clip_analyzed();

-- ============================================================================
-- TRIGGER 2: Output Status Change → Check Job Finalization
-- Fires when an output status changes to 'ready' or 'failed'
-- ============================================================================

CREATE OR REPLACE FUNCTION public.notify_output_completed()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _supabase_url text;
  _internal_token text;
BEGIN
  -- Only trigger on status change to terminal states
  IF NEW.status NOT IN ('ready', 'failed') THEN
    RETURN NEW;
  END IF;
  
  -- Only trigger if status actually changed
  IF OLD.status = NEW.status THEN
    RETURN NEW;
  END IF;
  
  -- Get secrets
  _supabase_url := current_setting('app.settings.supabase_url', true);
  _internal_token := current_setting('app.settings.internal_service_token', true);
  
  IF _supabase_url IS NULL OR _supabase_url = '' THEN
    _supabase_url := 'https://brudehyljuveopcugwxm.supabase.co';
  END IF;
  
  -- Fire-and-forget HTTP call
  PERFORM extensions.http_post(
    url := _supabase_url || '/functions/v1/pipeline-events',
    body := jsonb_build_object(
      'type', 'output_completed',
      'output_id', NEW.id,
      'status', NEW.status
    ),
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-internal-token', COALESCE(_internal_token, '')
    )
  );
  
  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING '[notify_output_completed] Failed to notify: %', SQLERRM;
  RETURN NEW;
END;
$$;

-- Create trigger on outputs UPDATE
DROP TRIGGER IF EXISTS trigger_output_completed ON outputs;
CREATE TRIGGER trigger_output_completed
  AFTER UPDATE ON outputs
  FOR EACH ROW
  WHEN (NEW.status IN ('ready', 'failed') AND OLD.status IS DISTINCT FROM NEW.status)
  EXECUTE FUNCTION notify_output_completed();

-- ============================================================================
-- Grant permissions for pg_net
-- ============================================================================
GRANT USAGE ON SCHEMA extensions TO postgres, service_role;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA extensions TO postgres, service_role;