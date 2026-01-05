-- Update get_pipeline_webhook_secret() to use uppercase secret name (matching Vault convention)
CREATE OR REPLACE FUNCTION public.get_pipeline_webhook_secret()
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = 'public'
AS $$
  SELECT decrypted_secret 
  FROM vault.decrypted_secrets 
  WHERE name = 'PIPELINE_WEBHOOK_SECRET'
  LIMIT 1;
$$;