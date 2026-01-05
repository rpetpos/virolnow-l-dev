-- ============================================================
-- COMMIT 1: Admin Console Schema Migration
-- Creates admin roles, audit, feature flags, prompts, credits
-- ============================================================

-- 1. Create admin_role enum type
DO $$ BEGIN
  CREATE TYPE public.admin_role AS ENUM ('viewer', 'admin', 'super_admin');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

-- 2. Create admin_roles table
CREATE TABLE IF NOT EXISTS public.admin_roles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL UNIQUE REFERENCES auth.users(id) ON DELETE CASCADE,
  email text NOT NULL,
  role public.admin_role NOT NULL DEFAULT 'viewer',
  granted_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  granted_at timestamptz DEFAULT now(),
  created_at timestamptz DEFAULT now()
);

ALTER TABLE public.admin_roles ENABLE ROW LEVEL SECURITY;

-- 2.5. Create has_admin_role function (needed for RLS policies)
-- Must be created after admin_roles table exists
CREATE OR REPLACE FUNCTION public.has_admin_role(
  user_id uuid,
  required_role public.admin_role
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
STABLE
AS $$
DECLARE
  user_role public.admin_role;
BEGIN
  -- Service role bypasses all checks
  IF auth.role() = 'service_role' THEN
    RETURN true;
  END IF;
  
  -- Get user's admin role
  SELECT role INTO user_role
  FROM public.admin_roles
  WHERE admin_roles.user_id = has_admin_role.user_id;
  
  -- If no role found, return false
  IF user_role IS NULL THEN
    RETURN false;
  END IF;
  
  -- Check role hierarchy: super_admin > admin > viewer
  CASE required_role
    WHEN 'viewer' THEN
      RETURN true; -- All roles can view
    WHEN 'admin' THEN
      RETURN user_role IN ('admin', 'super_admin');
    WHEN 'super_admin' THEN
      RETURN user_role = 'super_admin';
    ELSE
      RETURN false;
  END CASE;
END;
$$;

-- Drop existing policies if they exist
DO $$ BEGIN
  DROP POLICY IF EXISTS "Admins can view roles" ON public.admin_roles;
  DROP POLICY IF EXISTS "Super admins can manage roles" ON public.admin_roles;
EXCEPTION WHEN undefined_object THEN NULL;
END $$;

CREATE POLICY "Admins can view roles"
  ON public.admin_roles FOR SELECT
  USING (public.has_admin_role(auth.uid(), 'viewer'));

CREATE POLICY "Super admins can manage roles"
  ON public.admin_roles FOR ALL
  USING (public.has_admin_role(auth.uid(), 'super_admin'))
  WITH CHECK (public.has_admin_role(auth.uid(), 'super_admin'));

-- 3. Create admin_audit table
CREATE TABLE IF NOT EXISTS public.admin_audit (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  admin_user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  admin_email text NOT NULL,
  action text NOT NULL,
  target_type text,
  target_id text,
  before_value jsonb,
  after_value jsonb,
  reason text,
  ip_address inet,
  user_agent text,
  created_at timestamptz DEFAULT now()
);

ALTER TABLE public.admin_audit ENABLE ROW LEVEL SECURITY;

DO $$ BEGIN
  DROP POLICY IF EXISTS "Admins can view audit" ON public.admin_audit;
  DROP POLICY IF EXISTS "Admins can insert audit" ON public.admin_audit;
EXCEPTION WHEN undefined_object THEN NULL;
END $$;

CREATE POLICY "Admins can view audit"
  ON public.admin_audit FOR SELECT
  USING (public.has_admin_role(auth.uid(), 'viewer'));

CREATE POLICY "Admins can insert audit"
  ON public.admin_audit FOR INSERT
  WITH CHECK (public.has_admin_role(auth.uid(), 'viewer'));

-- 4. Create feature_flags table
CREATE TABLE IF NOT EXISTS public.feature_flags (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  key text NOT NULL,
  scope text NOT NULL DEFAULT 'global',
  scope_id uuid,
  value jsonb NOT NULL DEFAULT 'false'::jsonb,
  description text,
  is_public_safe boolean DEFAULT false,
  created_at timestamptz DEFAULT now(),
  updated_at timestamptz DEFAULT now()
);

ALTER TABLE public.feature_flags ENABLE ROW LEVEL SECURITY;

-- Partial unique indexes for proper NULL handling
CREATE UNIQUE INDEX IF NOT EXISTS uq_feature_flags_global_key
  ON public.feature_flags (key)
  WHERE scope = 'global' AND scope_id IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_feature_flags_scoped_key
  ON public.feature_flags (key, scope, scope_id)
  WHERE scope_id IS NOT NULL;

DO $$ BEGIN
  DROP POLICY IF EXISTS "Admins can manage feature flags" ON public.feature_flags;
  DROP POLICY IF EXISTS "Anyone can read public flags" ON public.feature_flags;
EXCEPTION WHEN undefined_object THEN NULL;
END $$;

CREATE POLICY "Admins can manage feature flags"
  ON public.feature_flags FOR ALL
  USING (public.has_admin_role(auth.uid(), 'admin'))
  WITH CHECK (public.has_admin_role(auth.uid(), 'admin'));

CREATE POLICY "Anyone can read public flags"
  ON public.feature_flags FOR SELECT
  USING (is_public_safe = true);

-- 5. Create prompt_registry table
CREATE TABLE IF NOT EXISTS public.prompt_registry (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  key text NOT NULL UNIQUE,
  prompt_text text NOT NULL,
  description text,
  model_hint text,
  version integer DEFAULT 1,
  is_active boolean DEFAULT true,
  created_at timestamptz DEFAULT now(),
  updated_at timestamptz DEFAULT now()
);

ALTER TABLE public.prompt_registry ENABLE ROW LEVEL SECURITY;

DO $$ BEGIN
  DROP POLICY IF EXISTS "Admins can manage prompts" ON public.prompt_registry;
  DROP POLICY IF EXISTS "Anyone can read active prompts" ON public.prompt_registry;
EXCEPTION WHEN undefined_object THEN NULL;
END $$;

CREATE POLICY "Admins can manage prompts"
  ON public.prompt_registry FOR ALL
  USING (public.has_admin_role(auth.uid(), 'admin'))
  WITH CHECK (public.has_admin_role(auth.uid(), 'admin'));

CREATE POLICY "Anyone can read active prompts"
  ON public.prompt_registry FOR SELECT
  USING (is_active = true);

-- 6. Service role read access for edge functions
DO $$ BEGIN
  DROP POLICY IF EXISTS "Service role can read flags" ON public.feature_flags;
  DROP POLICY IF EXISTS "Service role can read prompts" ON public.prompt_registry;
EXCEPTION WHEN undefined_object THEN NULL;
END $$;

CREATE POLICY "Service role can read flags"
  ON public.feature_flags FOR SELECT
  USING (auth.role() = 'service_role');

CREATE POLICY "Service role can read prompts"
  ON public.prompt_registry FOR SELECT
  USING (auth.role() = 'service_role');

-- 7. Seed super admin (safe: only inserts if user exists in auth.users)
INSERT INTO public.admin_roles (user_id, email, role, granted_by)
SELECT
  u.id,
  'Julian@centralpups.com',
  'super_admin'::public.admin_role,
  NULL
FROM auth.users u
WHERE u.id = 'b8d2ab51-6a9c-41d1-b1e8-a29ff84cd4a0'
ON CONFLICT (user_id) DO NOTHING;