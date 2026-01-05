-- Reset the most recent failed output to pending for retry with safe mode compositor
UPDATE outputs 
SET status = 'pending', 
    error_message = NULL, 
    updated_at = NOW() 
WHERE id = '9512fc35-c3cc-4511-b2e2-de68eb54e529';