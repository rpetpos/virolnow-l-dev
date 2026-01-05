-- Fix: Remove overly permissive RLS policy on cloud_run_logs
-- Service role already bypasses RLS automatically, so this policy is both unnecessary AND dangerous
-- because it grants ALL authenticated users access to ALL logs

DROP POLICY IF EXISTS "Service role can read all logs" ON public.cloud_run_logs;