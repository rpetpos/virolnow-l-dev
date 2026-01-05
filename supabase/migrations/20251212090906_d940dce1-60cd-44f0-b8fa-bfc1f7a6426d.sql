
-- Reset the failing Maltipoo clip for retry with the new improved retry logic
UPDATE public.clips 
SET status = 'uploaded' 
WHERE id = '095080a5-2999-4868-bdf6-b540a9fb5ead';
