-- Update existing pending entries to have max_attempts = 5
UPDATE render_queue 
SET max_attempts = 5 
WHERE status = 'pending' AND max_attempts = 3;