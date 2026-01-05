-- Fix pg_net function call - use net.http_post instead of extensions.http_post
-- The pg_net extension exposes functions in the 'net' schema

-- Update the notify_clip_analyzed function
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
  
  -- Use hardcoded URL for reliability
  _supabase_url := 'https://brudehyljuveopcugwxm.supabase.co';
  
  -- Get internal token from vault if available
  _internal_token := current_setting('app.settings.internal_service_token', true);
  
  -- Fire-and-forget HTTP call to pipeline-events using net schema
  PERFORM net.http_post(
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

-- Update the notify_output_completed function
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
  
  -- Use hardcoded URL for reliability
  _supabase_url := 'https://brudehyljuveopcugwxm.supabase.co';
  
  -- Get internal token from vault if available
  _internal_token := current_setting('app.settings.internal_service_token', true);
  
  -- Fire-and-forget HTTP call using net schema
  PERFORM net.http_post(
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

-- Grant usage on net schema
GRANT USAGE ON SCHEMA net TO postgres, service_role;