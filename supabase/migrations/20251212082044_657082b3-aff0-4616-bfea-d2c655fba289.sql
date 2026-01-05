-- Reset the 2 failed clips to 'uploaded' status for retry
UPDATE public.clips 
SET status = 'uploaded' 
WHERE id IN ('61de45a3-c66d-4c77-8c27-03fa55cf920a', 'b9733e6b-99b5-4d4a-83e6-53c2d338d750')
AND status = 'error'