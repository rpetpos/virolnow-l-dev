-- Reset the two failed clips in "Long Test New" for testing
UPDATE clips 
SET 
  status = 'queued',
  queued_at = NOW(),
  error_message = NULL,
  processing_attempt = 0,
  processing_started_at = NULL,
  processing_heartbeat_at = NULL,
  processing_worker_id = NULL,
  next_retry_at = NULL
WHERE id IN ('28302cbe-fbbd-4bfd-a631-4caaa56dbb19', '9f9e7c79-987f-402b-bbc4-6b8e1fc3c451');