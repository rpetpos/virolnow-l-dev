-- Add compositor heartbeat column to outputs table for detecting silent failures
-- This allows the compositor to signal it's still alive during long renders

ALTER TABLE public.outputs 
ADD COLUMN compositor_heartbeat_at timestamp with time zone DEFAULT NULL;

-- Create index for efficient querying by reaper
CREATE INDEX idx_outputs_compositor_heartbeat 
ON public.outputs (status, compositor_heartbeat_at) 
WHERE status = 'rendering';

-- Add database trigger to sync output status changes to render_queue
-- This ensures queue and output status never diverge
CREATE OR REPLACE FUNCTION public.sync_output_status_to_queue()
RETURNS TRIGGER AS $$
BEGIN
  -- Only sync on status changes
  IF OLD.status IS DISTINCT FROM NEW.status THEN
    -- Map output status to queue status and update
    IF NEW.status = 'ready' THEN
      UPDATE public.render_queue 
      SET status = 'completed', 
          completed_at = COALESCE(NEW.updated_at, now()),
          last_error = NULL
      WHERE output_id = NEW.id;
    ELSIF NEW.status = 'failed' THEN
      UPDATE public.render_queue 
      SET status = 'failed', 
          completed_at = COALESCE(NEW.updated_at, now()),
          last_error = COALESCE(NEW.error_message, 'Unknown error')
      WHERE output_id = NEW.id;
    ELSIF NEW.status = 'rendering' THEN
      UPDATE public.render_queue 
      SET status = 'processing', 
          started_at = COALESCE(NEW.updated_at, now())
      WHERE output_id = NEW.id;
    ELSIF NEW.status = 'cancelled' THEN
      UPDATE public.render_queue 
      SET status = 'failed', 
          completed_at = COALESCE(NEW.updated_at, now()),
          last_error = 'Cancelled by user'
      WHERE output_id = NEW.id;
    END IF;
  END IF;
  
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SET search_path = public;

-- Create trigger on outputs table
CREATE TRIGGER sync_output_to_queue_trigger
AFTER UPDATE ON public.outputs
FOR EACH ROW
EXECUTE FUNCTION public.sync_output_status_to_queue();