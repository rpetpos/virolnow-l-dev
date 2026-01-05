-- Drop constraints only if tables exist
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'admin_audit') THEN
    ALTER TABLE "public"."admin_audit" DROP CONSTRAINT IF EXISTS "admin_audit_admin_user_id_fkey";
  END IF;
  
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'admin_roles') THEN
    ALTER TABLE "public"."admin_roles" DROP CONSTRAINT IF EXISTS "admin_roles_granted_by_fkey";
    ALTER TABLE "public"."admin_roles" DROP CONSTRAINT IF EXISTS "admin_roles_user_id_fkey";
  END IF;
END $$;

DROP FUNCTION IF EXISTS "public"."has_admin_role"(user_id uuid, required_role public.admin_role);


  CREATE TABLE IF NOT EXISTS "public"."cost_tracking" (
    "id" uuid not null default gen_random_uuid(),
    "created_at" timestamp with time zone default now(),
    "service" text not null,
    "operation" text not null,
    "cost_usd" numeric(10,6) not null,
    "reference_type" text,
    "reference_id" uuid,
    "user_id" uuid,
    "metadata" jsonb
      );


alter table "public"."cost_tracking" enable row level security;


  CREATE TABLE IF NOT EXISTS "public"."credit_packages" (
    "id" uuid not null default gen_random_uuid(),
    "name" text not null,
    "credits" integer not null,
    "price_cents" integer not null,
    "is_subscription" boolean default false,
    "billing_period" text,
    "is_active" boolean default true,
    "sort_order" integer default 0,
    "created_at" timestamp with time zone default now()
      );


alter table "public"."credit_packages" enable row level security;


  CREATE TABLE IF NOT EXISTS "public"."credit_transactions" (
    "id" uuid not null default gen_random_uuid(),
    "user_id" uuid not null,
    "amount" integer not null,
    "balance_after" integer not null,
    "transaction_type" text not null,
    "description" text,
    "reference_type" text,
    "reference_id" uuid,
    "created_at" timestamp with time zone default now()
      );


alter table "public"."credit_transactions" enable row level security;


  CREATE TABLE IF NOT EXISTS "public"."logic_set_versions" (
    "id" uuid not null default gen_random_uuid(),
    "logic_set_id" uuid not null,
    "version" integer not null,
    "raw_logic" text not null,
    "processed_logic" jsonb,
    "created_by" uuid,
    "created_at" timestamp with time zone not null default now()
      );


alter table "public"."logic_set_versions" enable row level security;


  CREATE TABLE IF NOT EXISTS "public"."logic_sets" (
    "id" uuid not null default gen_random_uuid(),
    "name" text not null,
    "slug" text not null,
    "description" text,
    "raw_logic" text not null,
    "processed_logic" jsonb,
    "processing_status" text not null default 'draft'::text,
    "processing_error" text,
    "is_active" boolean not null default false,
    "is_default" boolean not null default false,
    "version" integer not null default 1,
    "needs_review" boolean not null default false,
    "created_by" uuid,
    "created_at" timestamp with time zone not null default now(),
    "updated_at" timestamp with time zone not null default now()
      );


alter table "public"."logic_sets" enable row level security;


  CREATE TABLE IF NOT EXISTS "public"."telemetry_events" (
    "id" uuid not null default gen_random_uuid(),
    "created_at" timestamp with time zone default now(),
    "user_id" uuid,
    "session_id" text,
    "event_type" text not null,
    "event_name" text not null,
    "event_data" jsonb,
    "page_url" text,
    "error_message" text,
    "error_stack" text,
    "severity" text default 'info'::text,
    "device_info" jsonb,
    "ip_address" inet,
    "terminal_key" text
      );


alter table "public"."telemetry_events" enable row level security;


  CREATE TABLE IF NOT EXISTS "public"."user_credits" (
    "id" uuid not null default gen_random_uuid(),
    "user_id" uuid not null,
    "balance" integer not null default 0,
    "lifetime_purchased" integer default 0,
    "lifetime_used" integer default 0,
    "updated_at" timestamp with time zone default now(),
    "created_at" timestamp with time zone default now()
      );


alter table "public"."user_credits" enable row level security;


  CREATE TABLE IF NOT EXISTS "public"."user_settings" (
    "id" uuid not null default gen_random_uuid(),
    "user_id" uuid not null,
    "subtitle_settings" jsonb not null default '{"size": "medium", "position": "bottom", "energy_level": 6, "motion_level": "soft", "style_preset": "bold_viral", "emphasis_mode": "highlight_keywords", "highlight_color": "yellow", "auto_adjust_per_platform": true}'::jsonb,
    "created_at" timestamp with time zone not null default now(),
    "updated_at" timestamp with time zone not null default now(),
    "allow_project_subtitle_overrides" boolean not null default false,
    "remember_brief_enabled" boolean not null default false,
    "cached_brief_data" jsonb,
    "stage2_model" text default 'gemini-2.5-flash'::text,
    "project_priority_mode" text not null default 'fifo'::text,
    "max_concurrent_renders" integer not null default 3
      );


alter table "public"."user_settings" enable row level security;

-- Add logic_set_id column to projects if table exists
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'projects') THEN
    ALTER TABLE "public"."projects" ADD COLUMN IF NOT EXISTS "logic_set_id" uuid;
  END IF;
END $$;

-- Create indexes only if tables exist
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'cost_tracking') THEN
    CREATE UNIQUE INDEX IF NOT EXISTS cost_tracking_pkey ON public.cost_tracking USING btree (id);
  END IF;
  
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'credit_packages') THEN
    CREATE UNIQUE INDEX IF NOT EXISTS credit_packages_pkey ON public.credit_packages USING btree (id);
  END IF;
  
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'credit_transactions') THEN
    CREATE UNIQUE INDEX IF NOT EXISTS credit_transactions_pkey ON public.credit_transactions USING btree (id);
  END IF;
END $$;

-- Create indexes on admin_audit only if table exists
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'admin_audit') THEN
    CREATE INDEX IF NOT EXISTS idx_admin_audit_admin_user_id ON public.admin_audit USING btree (admin_user_id);
    CREATE INDEX IF NOT EXISTS idx_admin_audit_created_at ON public.admin_audit USING btree (created_at DESC);
  END IF;
END $$;

-- Create index on admin_roles only if table exists
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'admin_roles') THEN
    CREATE INDEX IF NOT EXISTS idx_admin_roles_user_id ON public.admin_roles USING btree (user_id);
  END IF;
END $$;

-- Create indexes on cost_tracking and credit_transactions only if tables exist
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'cost_tracking') THEN
    CREATE INDEX IF NOT EXISTS idx_cost_tracking_created_at ON public.cost_tracking USING btree (created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_cost_tracking_service ON public.cost_tracking USING btree (service);
  END IF;
  
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'credit_transactions') THEN
    CREATE INDEX IF NOT EXISTS idx_credit_transactions_created_at ON public.credit_transactions USING btree (created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_credit_transactions_user_id ON public.credit_transactions USING btree (user_id);
  END IF;
END $$;

-- Create indexes on feature_flags only if table exists
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'feature_flags') THEN
    CREATE INDEX IF NOT EXISTS idx_feature_flags_key ON public.feature_flags USING btree (key);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_feature_flags_unique_key ON public.feature_flags USING btree (key, scope, scope_id) WHERE (scope_id IS NOT NULL);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_feature_flags_unique_key_global ON public.feature_flags USING btree (key, scope) WHERE (scope_id IS NULL);
  END IF;
END $$;

-- Create indexes on logic_sets and logic_set_versions only if tables exist
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'logic_set_versions') THEN
    CREATE INDEX IF NOT EXISTS idx_logic_set_versions_logic_set_id ON public.logic_set_versions USING btree (logic_set_id);
  END IF;
  
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'logic_sets') THEN
    CREATE INDEX IF NOT EXISTS idx_logic_sets_is_active ON public.logic_sets USING btree (is_active) WHERE (is_active = true);
    CREATE INDEX IF NOT EXISTS idx_logic_sets_is_default ON public.logic_sets USING btree (is_default) WHERE (is_default = true);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_logic_sets_single_default ON public.logic_sets USING btree (is_default) WHERE (is_default = true);
  END IF;
END $$;

-- Create indexes on projects and prompt_registry only if tables exist
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'projects') THEN
    CREATE INDEX IF NOT EXISTS idx_projects_logic_set_id ON public.projects USING btree (logic_set_id);
  END IF;
  
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'prompt_registry') THEN
    CREATE INDEX IF NOT EXISTS idx_prompt_registry_key ON public.prompt_registry USING btree (key);
  END IF;
END $$;

-- Create indexes on telemetry_events only if table exists
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'telemetry_events') THEN
    CREATE INDEX IF NOT EXISTS idx_telemetry_composition_instance ON public.telemetry_events USING btree (event_name, created_at DESC) WHERE (event_name = 'composition_instance_state'::text);
    CREATE INDEX IF NOT EXISTS idx_telemetry_compositor_warmup ON public.telemetry_events USING btree (event_name, created_at DESC) WHERE (event_name = 'compositor_warmup'::text);
    CREATE INDEX IF NOT EXISTS idx_telemetry_correlation ON public.telemetry_events USING btree (((event_data ->> 'correlation_id'::text)), ((event_data ->> 'correlation_type'::text)));
    CREATE INDEX IF NOT EXISTS idx_telemetry_events_created_at ON public.telemetry_events USING btree (created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_telemetry_events_event_type ON public.telemetry_events USING btree (event_type);
    CREATE INDEX IF NOT EXISTS idx_telemetry_events_severity ON public.telemetry_events USING btree (severity);
    CREATE INDEX IF NOT EXISTS idx_telemetry_events_user_id ON public.telemetry_events USING btree (user_id);
    CREATE INDEX IF NOT EXISTS idx_telemetry_subtitle_render ON public.telemetry_events USING btree (event_name, created_at DESC) WHERE (event_name = 'subtitle_render_timing'::text);
    CREATE INDEX IF NOT EXISTS idx_telemetry_terminal_reason ON public.telemetry_events USING btree (((event_data ->> 'terminal_reason'::text))) WHERE ((event_data ->> 'is_terminal'::text) = 'true'::text);
  END IF;
END $$;

-- Create indexes on user_credits and user_settings only if tables exist
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'user_credits') THEN
    CREATE INDEX IF NOT EXISTS idx_user_credits_user_id ON public.user_credits USING btree (user_id);
    CREATE UNIQUE INDEX IF NOT EXISTS user_credits_pkey ON public.user_credits USING btree (id);
    CREATE UNIQUE INDEX IF NOT EXISTS user_credits_user_id_key ON public.user_credits USING btree (user_id);
  END IF;
  
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'user_settings') THEN
    CREATE INDEX IF NOT EXISTS idx_user_settings_user_id ON public.user_settings USING btree (user_id);
    CREATE UNIQUE INDEX IF NOT EXISTS user_settings_pkey ON public.user_settings USING btree (id);
    CREATE UNIQUE INDEX IF NOT EXISTS user_settings_user_id_key ON public.user_settings USING btree (user_id);
  END IF;
  
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'logic_set_versions') THEN
    CREATE UNIQUE INDEX IF NOT EXISTS logic_set_versions_logic_set_id_version_key ON public.logic_set_versions USING btree (logic_set_id, version);
    CREATE UNIQUE INDEX IF NOT EXISTS logic_set_versions_pkey ON public.logic_set_versions USING btree (id);
  END IF;
  
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'logic_sets') THEN
    CREATE UNIQUE INDEX IF NOT EXISTS logic_sets_pkey ON public.logic_sets USING btree (id);
    CREATE UNIQUE INDEX IF NOT EXISTS logic_sets_slug_key ON public.logic_sets USING btree (slug);
  END IF;
  
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'telemetry_events') THEN
    CREATE UNIQUE INDEX IF NOT EXISTS telemetry_events_pkey ON public.telemetry_events USING btree (id);
    CREATE UNIQUE INDEX IF NOT EXISTS telemetry_events_terminal_key_unique ON public.telemetry_events USING btree (terminal_key);
  END IF;
END $$;

alter table "public"."cost_tracking" add constraint "cost_tracking_pkey" PRIMARY KEY using index "cost_tracking_pkey";

alter table "public"."credit_packages" add constraint "credit_packages_pkey" PRIMARY KEY using index "credit_packages_pkey";

alter table "public"."credit_transactions" add constraint "credit_transactions_pkey" PRIMARY KEY using index "credit_transactions_pkey";

alter table "public"."logic_set_versions" add constraint "logic_set_versions_pkey" PRIMARY KEY using index "logic_set_versions_pkey";

alter table "public"."logic_sets" add constraint "logic_sets_pkey" PRIMARY KEY using index "logic_sets_pkey";

alter table "public"."telemetry_events" add constraint "telemetry_events_pkey" PRIMARY KEY using index "telemetry_events_pkey";

alter table "public"."user_credits" add constraint "user_credits_pkey" PRIMARY KEY using index "user_credits_pkey";

alter table "public"."user_settings" add constraint "user_settings_pkey" PRIMARY KEY using index "user_settings_pkey";

-- Add foreign key constraint only if both tables exist
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'logic_set_versions')
     AND EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'logic_sets') THEN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'logic_set_versions_logic_set_id_fkey') THEN
      ALTER TABLE "public"."logic_set_versions" ADD CONSTRAINT "logic_set_versions_logic_set_id_fkey" FOREIGN KEY (logic_set_id) REFERENCES public.logic_sets(id) ON DELETE CASCADE NOT VALID;
      ALTER TABLE "public"."logic_set_versions" VALIDATE CONSTRAINT "logic_set_versions_logic_set_id_fkey";
    END IF;
  END IF;
END $$;

alter table "public"."logic_set_versions" add constraint "logic_set_versions_logic_set_id_version_key" UNIQUE using index "logic_set_versions_logic_set_id_version_key";

alter table "public"."logic_sets" add constraint "logic_sets_processing_status_check" CHECK ((processing_status = ANY (ARRAY['draft'::text, 'processing'::text, 'ready'::text, 'ready_with_warnings'::text, 'failed'::text]))) not valid;

alter table "public"."logic_sets" validate constraint "logic_sets_processing_status_check";

alter table "public"."logic_sets" add constraint "logic_sets_slug_key" UNIQUE using index "logic_sets_slug_key";

-- Add foreign key constraint only if both tables exist
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'projects')
     AND EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'logic_sets') THEN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'projects_logic_set_id_fkey') THEN
      ALTER TABLE "public"."projects" ADD CONSTRAINT "projects_logic_set_id_fkey" FOREIGN KEY (logic_set_id) REFERENCES public.logic_sets(id) NOT VALID;
      ALTER TABLE "public"."projects" VALIDATE CONSTRAINT "projects_logic_set_id_fkey";
    END IF;
  END IF;
END $$;

alter table "public"."telemetry_events" add constraint "telemetry_events_terminal_key_unique" UNIQUE using index "telemetry_events_terminal_key_unique";

alter table "public"."user_credits" add constraint "user_credits_user_id_key" UNIQUE using index "user_credits_user_id_key";

alter table "public"."user_settings" add constraint "user_settings_user_id_key" UNIQUE using index "user_settings_user_id_key";

set check_function_bodies = off;

CREATE OR REPLACE FUNCTION public.has_admin_role(_user_id uuid, _min_role public.admin_role DEFAULT 'viewer'::public.admin_role)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM admin_roles
    WHERE user_id = _user_id
    AND (
      (_min_role = 'viewer') OR
      (_min_role = 'admin' AND role IN ('admin', 'super_admin')) OR
      (_min_role = 'super_admin' AND role = 'super_admin')
    )
  )
$function$
;

CREATE OR REPLACE FUNCTION public.sync_output_status_to_queue()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
BEGIN
  -- Only sync on status changes
  IF OLD.status IS DISTINCT FROM NEW.status THEN
    -- Map output status to queue status and update
    IF NEW.status = 'ready' THEN
      UPDATE public.render_queue 
      SET status = 'complete',  -- Fixed: was 'completed', must be 'complete' to match CHECK constraint
          completed_at = COALESCE(NEW.updated_at, now()),
          last_error = NULL
      WHERE output_id = NEW.id;
    ELSIF NEW.status = 'failed' THEN
      UPDATE public.render_queue 
      SET status = 'failed', 
          completed_at = COALESCE(NEW.updated_at, now()),
          last_error = COALESCE(NEW.error_message, 'Unknown error')
      WHERE output_id = NEW.id;
    ELSIF NEW.status = 'rendering' THEN
      UPDATE public.render_queue 
      SET status = 'processing', 
          started_at = COALESCE(NEW.updated_at, now())
      WHERE output_id = NEW.id;
    ELSIF NEW.status = 'cancelled' THEN
      UPDATE public.render_queue 
      SET status = 'failed', 
          completed_at = COALESCE(NEW.updated_at, now()),
          last_error = 'Cancelled by user'
      WHERE output_id = NEW.id;
    END IF;
  END IF;
  
  RETURN NEW;
END;
$function$
;

grant delete on table "public"."cost_tracking" to "anon";

grant insert on table "public"."cost_tracking" to "anon";

grant references on table "public"."cost_tracking" to "anon";

grant select on table "public"."cost_tracking" to "anon";

grant trigger on table "public"."cost_tracking" to "anon";

grant truncate on table "public"."cost_tracking" to "anon";

grant update on table "public"."cost_tracking" to "anon";

grant delete on table "public"."cost_tracking" to "authenticated";

grant insert on table "public"."cost_tracking" to "authenticated";

grant references on table "public"."cost_tracking" to "authenticated";

grant select on table "public"."cost_tracking" to "authenticated";

grant trigger on table "public"."cost_tracking" to "authenticated";

grant truncate on table "public"."cost_tracking" to "authenticated";

grant update on table "public"."cost_tracking" to "authenticated";

grant delete on table "public"."cost_tracking" to "service_role";

grant insert on table "public"."cost_tracking" to "service_role";

grant references on table "public"."cost_tracking" to "service_role";

grant select on table "public"."cost_tracking" to "service_role";

grant trigger on table "public"."cost_tracking" to "service_role";

grant truncate on table "public"."cost_tracking" to "service_role";

grant update on table "public"."cost_tracking" to "service_role";

grant delete on table "public"."credit_packages" to "anon";

grant insert on table "public"."credit_packages" to "anon";

grant references on table "public"."credit_packages" to "anon";

grant select on table "public"."credit_packages" to "anon";

grant trigger on table "public"."credit_packages" to "anon";

grant truncate on table "public"."credit_packages" to "anon";

grant update on table "public"."credit_packages" to "anon";

grant delete on table "public"."credit_packages" to "authenticated";

grant insert on table "public"."credit_packages" to "authenticated";

grant references on table "public"."credit_packages" to "authenticated";

grant select on table "public"."credit_packages" to "authenticated";

grant trigger on table "public"."credit_packages" to "authenticated";

grant truncate on table "public"."credit_packages" to "authenticated";

grant update on table "public"."credit_packages" to "authenticated";

grant delete on table "public"."credit_packages" to "service_role";

grant insert on table "public"."credit_packages" to "service_role";

grant references on table "public"."credit_packages" to "service_role";

grant select on table "public"."credit_packages" to "service_role";

grant trigger on table "public"."credit_packages" to "service_role";

grant truncate on table "public"."credit_packages" to "service_role";

grant update on table "public"."credit_packages" to "service_role";

grant delete on table "public"."credit_transactions" to "anon";

grant insert on table "public"."credit_transactions" to "anon";

grant references on table "public"."credit_transactions" to "anon";

grant select on table "public"."credit_transactions" to "anon";

grant trigger on table "public"."credit_transactions" to "anon";

grant truncate on table "public"."credit_transactions" to "anon";

grant update on table "public"."credit_transactions" to "anon";

grant delete on table "public"."credit_transactions" to "authenticated";

grant insert on table "public"."credit_transactions" to "authenticated";

grant references on table "public"."credit_transactions" to "authenticated";

grant select on table "public"."credit_transactions" to "authenticated";

grant trigger on table "public"."credit_transactions" to "authenticated";

grant truncate on table "public"."credit_transactions" to "authenticated";

grant update on table "public"."credit_transactions" to "authenticated";

grant delete on table "public"."credit_transactions" to "service_role";

grant insert on table "public"."credit_transactions" to "service_role";

grant references on table "public"."credit_transactions" to "service_role";

grant select on table "public"."credit_transactions" to "service_role";

grant trigger on table "public"."credit_transactions" to "service_role";

grant truncate on table "public"."credit_transactions" to "service_role";

grant update on table "public"."credit_transactions" to "service_role";

grant delete on table "public"."logic_set_versions" to "anon";

grant insert on table "public"."logic_set_versions" to "anon";

grant references on table "public"."logic_set_versions" to "anon";

grant select on table "public"."logic_set_versions" to "anon";

grant trigger on table "public"."logic_set_versions" to "anon";

grant truncate on table "public"."logic_set_versions" to "anon";

grant update on table "public"."logic_set_versions" to "anon";

grant delete on table "public"."logic_set_versions" to "authenticated";

grant insert on table "public"."logic_set_versions" to "authenticated";

grant references on table "public"."logic_set_versions" to "authenticated";

grant select on table "public"."logic_set_versions" to "authenticated";

grant trigger on table "public"."logic_set_versions" to "authenticated";

grant truncate on table "public"."logic_set_versions" to "authenticated";

grant update on table "public"."logic_set_versions" to "authenticated";

grant delete on table "public"."logic_set_versions" to "service_role";

grant insert on table "public"."logic_set_versions" to "service_role";

grant references on table "public"."logic_set_versions" to "service_role";

grant select on table "public"."logic_set_versions" to "service_role";

grant trigger on table "public"."logic_set_versions" to "service_role";

grant truncate on table "public"."logic_set_versions" to "service_role";

grant update on table "public"."logic_set_versions" to "service_role";

grant delete on table "public"."logic_sets" to "anon";

grant insert on table "public"."logic_sets" to "anon";

grant references on table "public"."logic_sets" to "anon";

grant select on table "public"."logic_sets" to "anon";

grant trigger on table "public"."logic_sets" to "anon";

grant truncate on table "public"."logic_sets" to "anon";

grant update on table "public"."logic_sets" to "anon";

grant delete on table "public"."logic_sets" to "authenticated";

grant insert on table "public"."logic_sets" to "authenticated";

grant references on table "public"."logic_sets" to "authenticated";

grant select on table "public"."logic_sets" to "authenticated";

grant trigger on table "public"."logic_sets" to "authenticated";

grant truncate on table "public"."logic_sets" to "authenticated";

grant update on table "public"."logic_sets" to "authenticated";

grant delete on table "public"."logic_sets" to "service_role";

grant insert on table "public"."logic_sets" to "service_role";

grant references on table "public"."logic_sets" to "service_role";

grant select on table "public"."logic_sets" to "service_role";

grant trigger on table "public"."logic_sets" to "service_role";

grant truncate on table "public"."logic_sets" to "service_role";

grant update on table "public"."logic_sets" to "service_role";

grant delete on table "public"."telemetry_events" to "anon";

grant insert on table "public"."telemetry_events" to "anon";

grant references on table "public"."telemetry_events" to "anon";

grant select on table "public"."telemetry_events" to "anon";

grant trigger on table "public"."telemetry_events" to "anon";

grant truncate on table "public"."telemetry_events" to "anon";

grant update on table "public"."telemetry_events" to "anon";

grant delete on table "public"."telemetry_events" to "authenticated";

grant insert on table "public"."telemetry_events" to "authenticated";

grant references on table "public"."telemetry_events" to "authenticated";

grant select on table "public"."telemetry_events" to "authenticated";

grant trigger on table "public"."telemetry_events" to "authenticated";

grant truncate on table "public"."telemetry_events" to "authenticated";

grant update on table "public"."telemetry_events" to "authenticated";

grant delete on table "public"."telemetry_events" to "service_role";

grant insert on table "public"."telemetry_events" to "service_role";

grant references on table "public"."telemetry_events" to "service_role";

grant select on table "public"."telemetry_events" to "service_role";

grant trigger on table "public"."telemetry_events" to "service_role";

grant truncate on table "public"."telemetry_events" to "service_role";

grant update on table "public"."telemetry_events" to "service_role";

grant delete on table "public"."user_credits" to "anon";

grant insert on table "public"."user_credits" to "anon";

grant references on table "public"."user_credits" to "anon";

grant select on table "public"."user_credits" to "anon";

grant trigger on table "public"."user_credits" to "anon";

grant truncate on table "public"."user_credits" to "anon";

grant update on table "public"."user_credits" to "anon";

grant delete on table "public"."user_credits" to "authenticated";

grant insert on table "public"."user_credits" to "authenticated";

grant references on table "public"."user_credits" to "authenticated";

grant select on table "public"."user_credits" to "authenticated";

grant trigger on table "public"."user_credits" to "authenticated";

grant truncate on table "public"."user_credits" to "authenticated";

grant update on table "public"."user_credits" to "authenticated";

grant delete on table "public"."user_credits" to "service_role";

grant insert on table "public"."user_credits" to "service_role";

grant references on table "public"."user_credits" to "service_role";

grant select on table "public"."user_credits" to "service_role";

grant trigger on table "public"."user_credits" to "service_role";

grant truncate on table "public"."user_credits" to "service_role";

grant update on table "public"."user_credits" to "service_role";

grant delete on table "public"."user_settings" to "anon";

grant insert on table "public"."user_settings" to "anon";

grant references on table "public"."user_settings" to "anon";

grant select on table "public"."user_settings" to "anon";

grant trigger on table "public"."user_settings" to "anon";

grant truncate on table "public"."user_settings" to "anon";

grant update on table "public"."user_settings" to "anon";

grant delete on table "public"."user_settings" to "authenticated";

grant insert on table "public"."user_settings" to "authenticated";

grant references on table "public"."user_settings" to "authenticated";

grant select on table "public"."user_settings" to "authenticated";

grant trigger on table "public"."user_settings" to "authenticated";

grant truncate on table "public"."user_settings" to "authenticated";

grant update on table "public"."user_settings" to "authenticated";

grant delete on table "public"."user_settings" to "service_role";

grant insert on table "public"."user_settings" to "service_role";

grant references on table "public"."user_settings" to "service_role";

grant select on table "public"."user_settings" to "service_role";

grant trigger on table "public"."user_settings" to "service_role";

grant truncate on table "public"."user_settings" to "service_role";

grant update on table "public"."user_settings" to "service_role";


  create policy "Admins can view costs"
  on "public"."cost_tracking"
  as permissive
  for select
  to authenticated
using (public.has_admin_role(auth.uid(), 'viewer'::public.admin_role));



  create policy "Service role can insert costs"
  on "public"."cost_tracking"
  as permissive
  for insert
  to public
with check ((auth.role() = 'service_role'::text));



  create policy "Admins can manage credit packages"
  on "public"."credit_packages"
  as permissive
  for all
  to authenticated
using (public.has_admin_role(auth.uid(), 'admin'::public.admin_role))
with check (public.has_admin_role(auth.uid(), 'admin'::public.admin_role));



  create policy "Anyone can view active packages"
  on "public"."credit_packages"
  as permissive
  for select
  to public
using ((is_active = true));



  create policy "Admins can view all transactions"
  on "public"."credit_transactions"
  as permissive
  for select
  to authenticated
using (public.has_admin_role(auth.uid(), 'viewer'::public.admin_role));



  create policy "Service role can insert transactions"
  on "public"."credit_transactions"
  as permissive
  for insert
  to public
with check ((auth.role() = 'service_role'::text));



  create policy "Users can view own transactions"
  on "public"."credit_transactions"
  as permissive
  for select
  to authenticated
using ((auth.uid() = user_id));



  create policy "Service role can manage cache"
  on "public"."infra_metrics_cache"
  as permissive
  for all
  to public
using ((auth.role() = 'service_role'::text))
with check ((auth.role() = 'service_role'::text));



  create policy "Admins can view logic set versions"
  on "public"."logic_set_versions"
  as permissive
  for select
  to public
using (public.has_admin_role(auth.uid(), 'viewer'::public.admin_role));



  create policy "Super admins can manage logic set versions"
  on "public"."logic_set_versions"
  as permissive
  for all
  to public
using (public.has_admin_role(auth.uid(), 'super_admin'::public.admin_role))
with check (public.has_admin_role(auth.uid(), 'super_admin'::public.admin_role));



  create policy "Admins can view logic sets"
  on "public"."logic_sets"
  as permissive
  for select
  to public
using (public.has_admin_role(auth.uid(), 'viewer'::public.admin_role));



  create policy "Super admins can manage logic sets"
  on "public"."logic_sets"
  as permissive
  for all
  to public
using (public.has_admin_role(auth.uid(), 'super_admin'::public.admin_role))
with check (public.has_admin_role(auth.uid(), 'super_admin'::public.admin_role));



  create policy "Users can view active logic sets"
  on "public"."logic_sets"
  as permissive
  for select
  to public
using (((is_active = true) AND (auth.uid() IS NOT NULL)));



  create policy "Admins can view telemetry"
  on "public"."telemetry_events"
  as permissive
  for select
  to authenticated
using (public.has_admin_role(auth.uid(), 'viewer'::public.admin_role));



  create policy "Anyone can insert telemetry"
  on "public"."telemetry_events"
  as permissive
  for insert
  to public
with check (true);



  create policy "Admins can view all credits"
  on "public"."user_credits"
  as permissive
  for select
  to authenticated
using (public.has_admin_role(auth.uid(), 'viewer'::public.admin_role));



  create policy "Service role can manage credits"
  on "public"."user_credits"
  as permissive
  for all
  to public
using ((auth.role() = 'service_role'::text))
with check ((auth.role() = 'service_role'::text));



  create policy "Users can view own credits"
  on "public"."user_credits"
  as permissive
  for select
  to authenticated
using ((auth.uid() = user_id));



  create policy "Users can create their own settings"
  on "public"."user_settings"
  as permissive
  for insert
  to public
with check ((auth.uid() = user_id));



  create policy "Users can delete their own settings"
  on "public"."user_settings"
  as permissive
  for delete
  to public
using ((auth.uid() = user_id));



  create policy "Users can update their own settings"
  on "public"."user_settings"
  as permissive
  for update
  to public
using ((auth.uid() = user_id));



  create policy "Users can view their own settings"
  on "public"."user_settings"
  as permissive
  for select
  to public
using ((auth.uid() = user_id));


CREATE TRIGGER update_feature_flags_updated_at BEFORE UPDATE ON public.feature_flags FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

CREATE TRIGGER update_logic_sets_updated_at BEFORE UPDATE ON public.logic_sets FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

CREATE TRIGGER update_prompt_registry_updated_at BEFORE UPDATE ON public.prompt_registry FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

CREATE TRIGGER update_user_credits_updated_at BEFORE UPDATE ON public.user_credits FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

CREATE TRIGGER update_user_settings_updated_at BEFORE UPDATE ON public.user_settings FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();


