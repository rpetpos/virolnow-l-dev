-- Reset clips to 'uploaded' for retry
UPDATE public.clips SET status = 'uploaded' WHERE project_id = '3c977306-92d5-43e3-a98e-93fb883c5f6e';

-- Fix the stuck auto-process job
UPDATE public.jobs SET status = 'failed', error = 'Manual reset for retry', updated_at = now() WHERE id = '76c5086b-7eed-48d0-a43d-96c2fbcff46e';