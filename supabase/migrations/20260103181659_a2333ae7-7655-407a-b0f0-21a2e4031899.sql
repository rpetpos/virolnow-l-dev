
-- ============================================================================
-- PIPELINE WEBHOOK AUTHENTICATION FIX
-- 
-- Problem: Trigger functions can't access INTERNAL_SERVICE_TOKEN because
-- current_setting('app.settings.internal_service_token', true) returns NULL
-- 
-- Solution: Use Supabase Vault to store a dedicated webhook secret that
-- SECURITY DEFINER functions can access from trigger context
-- ============================================================================

-- Step 1: Create helper function to get webhook secret from vault
-- This is SECURITY DEFINER so it can access vault.decrypted_secrets
CREATE OR REPLACE FUNCTION public.get_pipeline_webhook_secret()
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT decrypted_secret 
  FROM vault.decrypted_secrets 
  WHERE name = 'pipeline_webhook_secret' 
  LIMIT 1;
$$;

-- Grant execute to authenticated and service_role
GRANT EXECUTE ON FUNCTION public.get_pipeline_webhook_secret() TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_pipeline_webhook_secret() TO service_role;

-- Step 2: Update notify_render_queued to use x-webhook-secret header
CREATE OR REPLACE FUNCTION public.notify_render_queued()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  _supabase_url text;
  _webhook_secret text;
BEGIN
  -- Use hardcoded URL for reliability
  _supabase_url := 'https://brudehyljuveopcugwxm.supabase.co';
  
  -- Get webhook secret from vault (via SECURITY DEFINER helper)
  _webhook_secret := get_pipeline_webhook_secret();
  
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
      'x-webhook-secret', COALESCE(_webhook_secret, '')
    )
  );
  
  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  -- NEVER fail the insert due to notification errors
  -- Queue-processor will pick up any missed jobs as fallback
  RAISE WARNING '[notify_render_queued] Failed to notify for %: %', NEW.id, SQLERRM;
  RETURN NEW;
END;
$function$;

-- Step 3: Update notify_clip_analyzed to use x-webhook-secret header
CREATE OR REPLACE FUNCTION public.notify_clip_analyzed()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  _project_id uuid;
  _supabase_url text;
  _webhook_secret text;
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
  
  -- Get webhook secret from vault (via SECURITY DEFINER helper)
  _webhook_secret := get_pipeline_webhook_secret();
  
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
      'x-webhook-secret', COALESCE(_webhook_secret, '')
    )
  );
  
  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  -- Never fail the insert due to notification errors
  RAISE WARNING '[notify_clip_analyzed] Failed to notify: %', SQLERRM;
  RETURN NEW;
END;
$function$;

-- Step 4: Update notify_output_completed to use x-webhook-secret header
CREATE OR REPLACE FUNCTION public.notify_output_completed()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  _supabase_url text;
  _webhook_secret text;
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
  
  -- Get webhook secret from vault (via SECURITY DEFINER helper)
  _webhook_secret := get_pipeline_webhook_secret();
  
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
      'x-webhook-secret', COALESCE(_webhook_secret, '')
    )
  );
  
  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING '[notify_output_completed] Failed to notify: %', SQLERRM;
  RETURN NEW;
END;
$function$;
