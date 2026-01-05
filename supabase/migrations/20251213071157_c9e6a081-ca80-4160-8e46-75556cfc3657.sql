-- Mark the stuck auto_process job as failed so user can retry
UPDATE public.jobs 
SET 
  status = 'failed', 
  error = 'Edge function timed out during Stage 1 polling. Please try again.',
  updated_at = now()
WHERE id = '33b5c824-631f-4007-a028-b916f1386565' 
  AND status = 'running';