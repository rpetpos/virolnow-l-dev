-- One-time cleanup of stuck data caused by the NULL heartbeat bug

-- Reset the stuck 'analyzing' clip to 'queued' so it can be re-processed
UPDATE clips
SET 
  status = 'queued',
  queued_at = NOW(),
  processing_started_at = NULL,
  processing_heartbeat_at = NULL,
  processing_worker_id = NULL,
  next_retry_at = NULL,
  error_message = NULL
WHERE id = '299ad24e-3935-4ce5-af33-f6ece861525c';

-- Mark the stuck stage1 job as failed
UPDATE jobs
SET 
  status = 'failed',
  error = 'Recovered by cleanup: clip was stuck with NULL heartbeat',
  updated_at = NOW()
WHERE id = 'bf9fb856-5056-4c3d-8838-e98f4ca86226';

-- Mark the stuck stage2 job as complete (it has 0 active clips)
UPDATE jobs
SET 
  status = 'complete',
  updated_at = NOW()
WHERE id = '1d044308-5139-4417-8648-2033e2ed53c6';