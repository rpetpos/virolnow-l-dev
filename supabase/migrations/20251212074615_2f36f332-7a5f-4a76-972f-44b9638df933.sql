-- Reset stuck 'analyzing' clips to 'uploaded' status so they can be retried
UPDATE public.clips 
SET status = 'uploaded' 
WHERE id IN (
  '7fc1e9fb-47c2-438e-82fb-563af998a649',
  'b3abe3b3-0aad-4035-b3a8-d69a19810da6',
  '2f0f659d-8239-4462-8c24-f9fc712cd7c6'
) AND status = 'analyzing'