-- Add next_retry_at column for rate-limit cooldown handling
ALTER TABLE clips ADD COLUMN next_retry_at TIMESTAMPTZ DEFAULT NULL;

-- Add comment for documentation
COMMENT ON COLUMN clips.next_retry_at IS 'Cooldown timestamp for rate-limited clips. Reaper only re-triggers when this is NULL or in the past.';