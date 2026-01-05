-- Fix the current stuck state: mark clips as error and job as failed
UPDATE clips SET status = 'error' WHERE project_id = '0a256bc1-5adf-4cb0-a138-465756191906' AND status = 'analyzing';

UPDATE jobs SET status = 'failed', error = 'Analysis timed out - edge function terminated' WHERE id = 'e6ff14ce-62c9-4458-901e-5141b9c7b588';