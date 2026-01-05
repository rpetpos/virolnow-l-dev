
-- Reset the stuck clips and job for retry
UPDATE public.clips 
SET status = 'uploaded' 
WHERE project_id = '3c977306-92d5-43e3-a98e-93fb883c5f6e';

UPDATE public.jobs 
SET status = 'failed', error = 'Manual reset - Cloud Run analysis not completing', updated_at = now() 
WHERE id = '51f46952-f2f6-49a1-b3d0-148fb0f3a83a';
