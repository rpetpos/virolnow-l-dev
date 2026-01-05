-- Drop the insecure INSERT policy
DROP POLICY IF EXISTS "Service role can insert logs" ON public.cloud_run_logs;

-- Create a secure INSERT policy that only allows service role
CREATE POLICY "Service role can insert logs" 
ON public.cloud_run_logs 
FOR INSERT 
WITH CHECK (auth.role() = 'service_role');