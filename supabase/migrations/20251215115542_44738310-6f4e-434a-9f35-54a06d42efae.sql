-- Reset the failed clips to queued so they can be retried
UPDATE clips
SET 
  status = 'queued',
  queued_at = NOW(),
  processing_started_at = NULL,
  processing_heartbeat_at = NULL,
  processing_worker_id = NULL,
  next_retry_at = NULL,
  error_message = NULL,
  processing_attempt = 0
WHERE id IN ('38bb8678-8290-4d4d-8f52-75ba97ff1469', 'dcd744b8-862d-41c0-945c-791e0cab6795');