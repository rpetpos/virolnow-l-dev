-- Reset the 4 failed outputs from 503 errors back to pending
UPDATE outputs 
SET status = 'pending', error_message = null 
WHERE id IN (
  '9552f072-3ff3-4942-9044-f28898359481',
  '6d17c052-edd7-407e-be85-2901748f9500', 
  '1f72a255-ac3a-4d14-9b83-4683f4c583fd',
  'bb5d5155-3540-40b2-a97c-33861737011a'
);

-- Reset corresponding render_queue entries
UPDATE render_queue 
SET status = 'pending', 
    attempts = 0, 
    last_error = null, 
    next_retry_at = null,
    claimed_at = null
WHERE output_id IN (
  '9552f072-3ff3-4942-9044-f28898359481',
  '6d17c052-edd7-407e-be85-2901748f9500',
  '1f72a255-ac3a-4d14-9b83-4683f4c583fd',
  'bb5d5155-3540-40b2-a97c-33861737011a'
);