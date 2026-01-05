-- Fix the stuck auto-process job by marking it as complete (Stage 2 finished successfully)
UPDATE public.jobs 
SET status = 'complete', updated_at = now() 
WHERE id = 'c3e95969-468c-4f4d-8758-38d70e1ae155' 
AND status = 'running';