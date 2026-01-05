-- Phase 2: Enterprise Monitoring and Human-in-the-Loop Scaling Advisor
-- Creates 3 tables: infra_metrics_cache, advisor_events, admin_notifications

-- ============================================================================
-- 1. infra_metrics_cache - Singleton cache row for GCP metrics (60s TTL)
-- ============================================================================
CREATE TABLE public.infra_metrics_cache (
  id text PRIMARY KEY DEFAULT 'singleton',
  fetched_at timestamptz NOT NULL,
  metrics_data jsonb NOT NULL,
  advisor_state jsonb DEFAULT NULL,
  updated_at timestamptz DEFAULT now(),
  CONSTRAINT single_cache_row CHECK (id = 'singleton')
);

-- Enable RLS
ALTER TABLE public.infra_metrics_cache ENABLE ROW LEVEL SECURITY;

-- Service role can SELECT and UPSERT (required for caching to work)
CREATE POLICY "Service role can read cache" ON public.infra_metrics_cache
  FOR SELECT USING (auth.role() = 'service_role');

CREATE POLICY "Service role can insert cache" ON public.infra_metrics_cache
  FOR INSERT WITH CHECK (auth.role() = 'service_role');

CREATE POLICY "Service role can update cache" ON public.infra_metrics_cache
  FOR UPDATE USING (auth.role() = 'service_role');

-- ============================================================================
-- 2. advisor_events - Audit trail for scaling advisor recommendations
-- ============================================================================
CREATE TABLE public.advisor_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at timestamptz DEFAULT now(),
  severity text NOT NULL CHECK (severity IN ('healthy', 'degraded', 'critical')),
  metrics_snapshot jsonb NOT NULL,
  recommendations jsonb NOT NULL,
  notification_sent boolean DEFAULT false
);

-- Index for time-series queries and cleanup
CREATE INDEX idx_advisor_events_created_at ON public.advisor_events(created_at DESC);

-- Enable RLS
ALTER TABLE public.advisor_events ENABLE ROW LEVEL SECURITY;

-- Admins (viewer+) can read audit trail
CREATE POLICY "Admins can view advisor events" ON public.advisor_events
  FOR SELECT USING (has_admin_role(auth.uid(), 'viewer'::admin_role));

-- Service role can insert events (called from admin-api edge function)
CREATE POLICY "Service role can insert advisor events" ON public.advisor_events
  FOR INSERT WITH CHECK (auth.role() = 'service_role');

-- ============================================================================
-- 3. admin_notifications - Persistent super-admin notifications
-- ============================================================================
CREATE TABLE public.admin_notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at timestamptz DEFAULT now(),
  min_role admin_role NOT NULL DEFAULT 'super_admin',
  title text NOT NULL,
  description text,
  severity text NOT NULL CHECK (severity IN ('info', 'warn', 'critical')),
  category text NOT NULL,
  dedup_key text NOT NULL,
  link text,
  metadata jsonb,
  is_seen boolean DEFAULT false,
  seen_at timestamptz,
  seen_by uuid
);

-- Index for dedup_key + created_at lookups (for 30-min cooldown check)
CREATE INDEX idx_admin_notifications_dedup_created ON public.admin_notifications(dedup_key, created_at DESC);

-- Index for role-filtered queries
CREATE INDEX idx_admin_notifications_role_created ON public.admin_notifications(min_role, created_at DESC);

-- Enable RLS
ALTER TABLE public.admin_notifications ENABLE ROW LEVEL SECURITY;

-- Super admins can view notifications matching their role level
CREATE POLICY "Admins can view notifications" ON public.admin_notifications
  FOR SELECT USING (has_admin_role(auth.uid(), min_role));

-- Super admins can update seen status
CREATE POLICY "Admins can update seen status" ON public.admin_notifications
  FOR UPDATE USING (has_admin_role(auth.uid(), min_role));

-- Service role can manage all notifications (insert from admin-api)
CREATE POLICY "Service role can manage notifications" ON public.admin_notifications
  FOR ALL USING (auth.role() = 'service_role');