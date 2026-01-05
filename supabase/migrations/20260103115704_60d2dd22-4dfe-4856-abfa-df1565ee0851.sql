-- ============================================================================
-- EVENT-DRIVEN RENDER DISPATCH TRIGGER
-- ============================================================================
-- Creates a database trigger that fires immediately when a render_queue
-- entry is inserted, calling pipeline-events to dispatch to Cloud Tasks.
-- This eliminates the 60-second polling delay of queue-processor.
-- ============================================================================

-- Create the trigger function
CREATE OR REPLACE FUNCTION public.notify_render_queued()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = 'public'
AS $$
DECLARE
  _supabase_url text;
  _internal_token text;
BEGIN
  -- Use hardcoded URL for reliability (same pattern as other triggers)
  _supabase_url := 'https://brudehyljuveopcugwxm.supabase.co';
  
  -- Get internal token from settings if available
  _internal_token := current_setting('app.settings.internal_service_token', true);
  
  -- Fire-and-forget HTTP call to pipeline-events
  -- pg_net handles this asynchronously - trigger returns immediately
  PERFORM net.http_post(
    url := _supabase_url || '/functions/v1/pipeline-events',
    body := jsonb_build_object(
      'type', 'render_queued',
      'queue_id', NEW.id,
      'output_id', NEW.output_id,
      'project_id', NEW.project_id
    ),
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-internal-token', COALESCE(_internal_token, '')
    )
  );
  
  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  -- NEVER fail the insert due to notification errors
  -- Queue-processor will pick up any missed jobs as fallback
  RAISE WARNING '[notify_render_queued] Failed to notify for %: %', NEW.id, SQLERRM;
  RETURN NEW;
END;
$$;

-- Create the trigger on render_queue INSERT
DROP TRIGGER IF EXISTS on_render_queue_insert ON public.render_queue;
CREATE TRIGGER on_render_queue_insert
  AFTER INSERT ON public.render_queue
  FOR EACH ROW
  EXECUTE FUNCTION public.notify_render_queued();

-- Add comment for documentation
COMMENT ON FUNCTION public.notify_render_queued() IS 
'Event-driven trigger that immediately dispatches render jobs to Cloud Tasks via pipeline-events edge function. Eliminates 60s polling delay. Falls back to queue-processor if pg_net fails.';