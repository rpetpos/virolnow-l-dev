-- Reset stuck clips to 'uploaded' status for retry
UPDATE public.clips 
SET status = 'uploaded' 
WHERE project_id = 'eb8ae9f5-6ab3-4465-ac2a-a410d51f610e' 
AND status IN ('error', 'analyzing')