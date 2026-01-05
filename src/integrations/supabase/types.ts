export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  // Allows to automatically instantiate createClient with right options
  // instead of createClient<Database, { PostgrestVersion: 'XX' }>(URL, KEY)
  __InternalSupabase: {
    PostgrestVersion: "13.0.5"
  }
  public: {
    Tables: {
      admin_audit: {
        Row: {
          action: string
          admin_email: string
          admin_user_id: string
          after_value: Json | null
          before_value: Json | null
          created_at: string | null
          id: string
          ip_address: unknown
          reason: string | null
          target_id: string | null
          target_type: string | null
          user_agent: string | null
        }
        Insert: {
          action: string
          admin_email: string
          admin_user_id: string
          after_value?: Json | null
          before_value?: Json | null
          created_at?: string | null
          id?: string
          ip_address?: unknown
          reason?: string | null
          target_id?: string | null
          target_type?: string | null
          user_agent?: string | null
        }
        Update: {
          action?: string
          admin_email?: string
          admin_user_id?: string
          after_value?: Json | null
          before_value?: Json | null
          created_at?: string | null
          id?: string
          ip_address?: unknown
          reason?: string | null
          target_id?: string | null
          target_type?: string | null
          user_agent?: string | null
        }
        Relationships: []
      }
      admin_notifications: {
        Row: {
          category: string
          created_at: string | null
          dedup_key: string
          description: string | null
          id: string
          is_seen: boolean | null
          link: string | null
          metadata: Json | null
          min_role: Database["public"]["Enums"]["admin_role"]
          seen_at: string | null
          seen_by: string | null
          severity: string
          title: string
        }
        Insert: {
          category: string
          created_at?: string | null
          dedup_key: string
          description?: string | null
          id?: string
          is_seen?: boolean | null
          link?: string | null
          metadata?: Json | null
          min_role?: Database["public"]["Enums"]["admin_role"]
          seen_at?: string | null
          seen_by?: string | null
          severity: string
          title: string
        }
        Update: {
          category?: string
          created_at?: string | null
          dedup_key?: string
          description?: string | null
          id?: string
          is_seen?: boolean | null
          link?: string | null
          metadata?: Json | null
          min_role?: Database["public"]["Enums"]["admin_role"]
          seen_at?: string | null
          seen_by?: string | null
          severity?: string
          title?: string
        }
        Relationships: []
      }
      admin_roles: {
        Row: {
          created_at: string | null
          email: string
          granted_at: string | null
          granted_by: string | null
          id: string
          role: Database["public"]["Enums"]["admin_role"]
          user_id: string
        }
        Insert: {
          created_at?: string | null
          email: string
          granted_at?: string | null
          granted_by?: string | null
          id?: string
          role?: Database["public"]["Enums"]["admin_role"]
          user_id: string
        }
        Update: {
          created_at?: string | null
          email?: string
          granted_at?: string | null
          granted_by?: string | null
          id?: string
          role?: Database["public"]["Enums"]["admin_role"]
          user_id?: string
        }
        Relationships: []
      }
      advisor_events: {
        Row: {
          created_at: string | null
          id: string
          metrics_snapshot: Json
          notification_sent: boolean | null
          recommendations: Json
          severity: string
        }
        Insert: {
          created_at?: string | null
          id?: string
          metrics_snapshot: Json
          notification_sent?: boolean | null
          recommendations: Json
          severity: string
        }
        Update: {
          created_at?: string | null
          id?: string
          metrics_snapshot?: Json
          notification_sent?: boolean | null
          recommendations?: Json
          severity?: string
        }
        Relationships: []
      }
      brand_profiles: {
        Row: {
          brand_category: string | null
          brand_data: Json
          created_at: string
          error_message: string | null
          extraction_mode: string | null
          id: string
          pages_used: string[] | null
          raw_extraction: Json | null
          source_input: string | null
          source_type: string
          source_url: string | null
          status: string
          updated_at: string
          user_id: string
        }
        Insert: {
          brand_category?: string | null
          brand_data?: Json
          created_at?: string
          error_message?: string | null
          extraction_mode?: string | null
          id?: string
          pages_used?: string[] | null
          raw_extraction?: Json | null
          source_input?: string | null
          source_type: string
          source_url?: string | null
          status?: string
          updated_at?: string
          user_id: string
        }
        Update: {
          brand_category?: string | null
          brand_data?: Json
          created_at?: string
          error_message?: string | null
          extraction_mode?: string | null
          id?: string
          pages_used?: string[] | null
          raw_extraction?: Json | null
          source_input?: string | null
          source_type?: string
          source_url?: string | null
          status?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      clip_analysis: {
        Row: {
          analysis_json: Json | null
          analysis_version: string | null
          clip_id: string
          corrected_gcs_uri: string | null
          created_at: string
          id: string
          updated_at: string | null
        }
        Insert: {
          analysis_json?: Json | null
          analysis_version?: string | null
          clip_id: string
          corrected_gcs_uri?: string | null
          created_at?: string
          id?: string
          updated_at?: string | null
        }
        Update: {
          analysis_json?: Json | null
          analysis_version?: string | null
          clip_id?: string
          corrected_gcs_uri?: string | null
          created_at?: string
          id?: string
          updated_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "clip_analysis_clip_id_fkey"
            columns: ["clip_id"]
            isOneToOne: true
            referencedRelation: "clips"
            referencedColumns: ["id"]
          },
        ]
      }
      clips: {
        Row: {
          cancelled_at: string | null
          created_at: string
          error_message: string | null
          file_size_bytes: number | null
          gcs_uri: string | null
          gcs_uri_noaudio: string | null
          id: string
          next_retry_at: string | null
          noaudio_error_message: string | null
          noaudio_status: string | null
          original_filename: string
          processing_attempt: number | null
          processing_heartbeat_at: string | null
          processing_started_at: string | null
          processing_worker_id: string | null
          project_id: string
          queued_at: string | null
          status: string
        }
        Insert: {
          cancelled_at?: string | null
          created_at?: string
          error_message?: string | null
          file_size_bytes?: number | null
          gcs_uri?: string | null
          gcs_uri_noaudio?: string | null
          id?: string
          next_retry_at?: string | null
          noaudio_error_message?: string | null
          noaudio_status?: string | null
          original_filename: string
          processing_attempt?: number | null
          processing_heartbeat_at?: string | null
          processing_started_at?: string | null
          processing_worker_id?: string | null
          project_id: string
          queued_at?: string | null
          status?: string
        }
        Update: {
          cancelled_at?: string | null
          created_at?: string
          error_message?: string | null
          file_size_bytes?: number | null
          gcs_uri?: string | null
          gcs_uri_noaudio?: string | null
          id?: string
          next_retry_at?: string | null
          noaudio_error_message?: string | null
          noaudio_status?: string | null
          original_filename?: string
          processing_attempt?: number | null
          processing_heartbeat_at?: string | null
          processing_started_at?: string | null
          processing_worker_id?: string | null
          project_id?: string
          queued_at?: string | null
          status?: string
        }
        Relationships: [
          {
            foreignKeyName: "clips_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "projects"
            referencedColumns: ["id"]
          },
        ]
      }
      cloud_run_logs: {
        Row: {
          clip_id: string | null
          created_at: string
          duration_ms: number | null
          id: string
          level: string
          message: string
          metadata: Json | null
          operation: string
          project_id: string | null
          worker_id: string | null
        }
        Insert: {
          clip_id?: string | null
          created_at?: string
          duration_ms?: number | null
          id?: string
          level?: string
          message: string
          metadata?: Json | null
          operation: string
          project_id?: string | null
          worker_id?: string | null
        }
        Update: {
          clip_id?: string | null
          created_at?: string
          duration_ms?: number | null
          id?: string
          level?: string
          message?: string
          metadata?: Json | null
          operation?: string
          project_id?: string | null
          worker_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "cloud_run_logs_clip_id_fkey"
            columns: ["clip_id"]
            isOneToOne: false
            referencedRelation: "clips"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "cloud_run_logs_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "projects"
            referencedColumns: ["id"]
          },
        ]
      }
      cost_tracking: {
        Row: {
          cost_usd: number
          created_at: string | null
          id: string
          metadata: Json | null
          operation: string
          reference_id: string | null
          reference_type: string | null
          service: string
          user_id: string | null
        }
        Insert: {
          cost_usd: number
          created_at?: string | null
          id?: string
          metadata?: Json | null
          operation: string
          reference_id?: string | null
          reference_type?: string | null
          service: string
          user_id?: string | null
        }
        Update: {
          cost_usd?: number
          created_at?: string | null
          id?: string
          metadata?: Json | null
          operation?: string
          reference_id?: string | null
          reference_type?: string | null
          service?: string
          user_id?: string | null
        }
        Relationships: []
      }
      credit_packages: {
        Row: {
          billing_period: string | null
          created_at: string | null
          credits: number
          id: string
          is_active: boolean | null
          is_subscription: boolean | null
          name: string
          price_cents: number
          sort_order: number | null
        }
        Insert: {
          billing_period?: string | null
          created_at?: string | null
          credits: number
          id?: string
          is_active?: boolean | null
          is_subscription?: boolean | null
          name: string
          price_cents: number
          sort_order?: number | null
        }
        Update: {
          billing_period?: string | null
          created_at?: string | null
          credits?: number
          id?: string
          is_active?: boolean | null
          is_subscription?: boolean | null
          name?: string
          price_cents?: number
          sort_order?: number | null
        }
        Relationships: []
      }
      credit_transactions: {
        Row: {
          amount: number
          balance_after: number
          created_at: string | null
          description: string | null
          id: string
          reference_id: string | null
          reference_type: string | null
          transaction_type: string
          user_id: string
        }
        Insert: {
          amount: number
          balance_after: number
          created_at?: string | null
          description?: string | null
          id?: string
          reference_id?: string | null
          reference_type?: string | null
          transaction_type: string
          user_id: string
        }
        Update: {
          amount?: number
          balance_after?: number
          created_at?: string | null
          description?: string | null
          id?: string
          reference_id?: string | null
          reference_type?: string | null
          transaction_type?: string
          user_id?: string
        }
        Relationships: []
      }
      edit_plans: {
        Row: {
          created_at: string
          edit_plan_json: Json | null
          id: string
          project_id: string
          variant_label: string | null
        }
        Insert: {
          created_at?: string
          edit_plan_json?: Json | null
          id?: string
          project_id: string
          variant_label?: string | null
        }
        Update: {
          created_at?: string
          edit_plan_json?: Json | null
          id?: string
          project_id?: string
          variant_label?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "edit_plans_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "projects"
            referencedColumns: ["id"]
          },
        ]
      }
      feature_flags: {
        Row: {
          created_at: string | null
          description: string | null
          id: string
          is_public_safe: boolean | null
          key: string
          scope: string
          scope_id: string | null
          updated_at: string | null
          value: Json
        }
        Insert: {
          created_at?: string | null
          description?: string | null
          id?: string
          is_public_safe?: boolean | null
          key: string
          scope?: string
          scope_id?: string | null
          updated_at?: string | null
          value?: Json
        }
        Update: {
          created_at?: string | null
          description?: string | null
          id?: string
          is_public_safe?: boolean | null
          key?: string
          scope?: string
          scope_id?: string | null
          updated_at?: string | null
          value?: Json
        }
        Relationships: []
      }
      infra_metrics_cache: {
        Row: {
          advisor_state: Json | null
          fetched_at: string
          id: string
          metrics_data: Json
          updated_at: string | null
        }
        Insert: {
          advisor_state?: Json | null
          fetched_at: string
          id?: string
          metrics_data: Json
          updated_at?: string | null
        }
        Update: {
          advisor_state?: Json | null
          fetched_at?: string
          id?: string
          metrics_data?: Json
          updated_at?: string | null
        }
        Relationships: []
      }
      jobs: {
        Row: {
          coherence_overridden_at: string | null
          coherence_overridden_by: string | null
          coherence_override_reason: string | null
          coherence_result: Json | null
          created_at: string
          error: string | null
          id: string
          project_id: string | null
          status: string
          type: string
          updated_at: string
        }
        Insert: {
          coherence_overridden_at?: string | null
          coherence_overridden_by?: string | null
          coherence_override_reason?: string | null
          coherence_result?: Json | null
          created_at?: string
          error?: string | null
          id?: string
          project_id?: string | null
          status?: string
          type: string
          updated_at?: string
        }
        Update: {
          coherence_overridden_at?: string | null
          coherence_overridden_by?: string | null
          coherence_override_reason?: string | null
          coherence_result?: Json | null
          created_at?: string
          error?: string | null
          id?: string
          project_id?: string | null
          status?: string
          type?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "jobs_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "projects"
            referencedColumns: ["id"]
          },
        ]
      }
      logic_set_versions: {
        Row: {
          created_at: string
          created_by: string | null
          id: string
          logic_set_id: string
          processed_logic: Json | null
          raw_logic: string
          version: number
        }
        Insert: {
          created_at?: string
          created_by?: string | null
          id?: string
          logic_set_id: string
          processed_logic?: Json | null
          raw_logic: string
          version: number
        }
        Update: {
          created_at?: string
          created_by?: string | null
          id?: string
          logic_set_id?: string
          processed_logic?: Json | null
          raw_logic?: string
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "logic_set_versions_logic_set_id_fkey"
            columns: ["logic_set_id"]
            isOneToOne: false
            referencedRelation: "logic_sets"
            referencedColumns: ["id"]
          },
        ]
      }
      logic_sets: {
        Row: {
          created_at: string
          created_by: string | null
          description: string | null
          id: string
          is_active: boolean
          is_default: boolean
          name: string
          needs_review: boolean
          processed_logic: Json | null
          processing_error: string | null
          processing_status: string
          raw_logic: string
          slug: string
          updated_at: string
          version: number
        }
        Insert: {
          created_at?: string
          created_by?: string | null
          description?: string | null
          id?: string
          is_active?: boolean
          is_default?: boolean
          name: string
          needs_review?: boolean
          processed_logic?: Json | null
          processing_error?: string | null
          processing_status?: string
          raw_logic: string
          slug: string
          updated_at?: string
          version?: number
        }
        Update: {
          created_at?: string
          created_by?: string | null
          description?: string | null
          id?: string
          is_active?: boolean
          is_default?: boolean
          name?: string
          needs_review?: boolean
          processed_logic?: Json | null
          processing_error?: string | null
          processing_status?: string
          raw_logic?: string
          slug?: string
          updated_at?: string
          version?: number
        }
        Relationships: []
      }
      outputs: {
        Row: {
          cancelled_at: string | null
          compositor_heartbeat_at: string | null
          created_at: string
          edit_plan_id: string
          error_message: string | null
          id: string
          render_engine: string
          render_id: string | null
          rendered_url: string | null
          status: string
          thumbnail_url: string | null
          updated_at: string
        }
        Insert: {
          cancelled_at?: string | null
          compositor_heartbeat_at?: string | null
          created_at?: string
          edit_plan_id: string
          error_message?: string | null
          id?: string
          render_engine?: string
          render_id?: string | null
          rendered_url?: string | null
          status?: string
          thumbnail_url?: string | null
          updated_at?: string
        }
        Update: {
          cancelled_at?: string | null
          compositor_heartbeat_at?: string | null
          created_at?: string
          edit_plan_id?: string
          error_message?: string | null
          id?: string
          render_engine?: string
          render_id?: string | null
          rendered_url?: string | null
          status?: string
          thumbnail_url?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "outputs_edit_plan_id_fkey"
            columns: ["edit_plan_id"]
            isOneToOne: false
            referencedRelation: "edit_plans"
            referencedColumns: ["id"]
          },
        ]
      }
      projects: {
        Row: {
          auto_balance_brightness: boolean
          brand_profile_id: string | null
          brief_mode: string | null
          call_to_action: string | null
          created_at: string
          golden_brief: Json | null
          id: string
          logic_set_id: string | null
          name: string
          num_variants: number | null
          requires_brief_review: boolean | null
          subtitle_settings: Json | null
          target_duration_seconds: number | null
          target_platform: string | null
          tone: string | null
          updated_at: string
          user_id: string
          video_type: string | null
        }
        Insert: {
          auto_balance_brightness?: boolean
          brand_profile_id?: string | null
          brief_mode?: string | null
          call_to_action?: string | null
          created_at?: string
          golden_brief?: Json | null
          id?: string
          logic_set_id?: string | null
          name: string
          num_variants?: number | null
          requires_brief_review?: boolean | null
          subtitle_settings?: Json | null
          target_duration_seconds?: number | null
          target_platform?: string | null
          tone?: string | null
          updated_at?: string
          user_id: string
          video_type?: string | null
        }
        Update: {
          auto_balance_brightness?: boolean
          brand_profile_id?: string | null
          brief_mode?: string | null
          call_to_action?: string | null
          created_at?: string
          golden_brief?: Json | null
          id?: string
          logic_set_id?: string | null
          name?: string
          num_variants?: number | null
          requires_brief_review?: boolean | null
          subtitle_settings?: Json | null
          target_duration_seconds?: number | null
          target_platform?: string | null
          tone?: string | null
          updated_at?: string
          user_id?: string
          video_type?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "projects_brand_profile_id_fkey"
            columns: ["brand_profile_id"]
            isOneToOne: false
            referencedRelation: "brand_profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "projects_logic_set_id_fkey"
            columns: ["logic_set_id"]
            isOneToOne: false
            referencedRelation: "logic_sets"
            referencedColumns: ["id"]
          },
        ]
      }
      prompt_registry: {
        Row: {
          created_at: string | null
          description: string | null
          id: string
          is_active: boolean | null
          key: string
          model_hint: string | null
          prompt_text: string
          updated_at: string | null
          version: number | null
        }
        Insert: {
          created_at?: string | null
          description?: string | null
          id?: string
          is_active?: boolean | null
          key: string
          model_hint?: string | null
          prompt_text: string
          updated_at?: string | null
          version?: number | null
        }
        Update: {
          created_at?: string | null
          description?: string | null
          id?: string
          is_active?: boolean | null
          key?: string
          model_hint?: string | null
          prompt_text?: string
          updated_at?: string | null
          version?: number | null
        }
        Relationships: []
      }
      render_queue: {
        Row: {
          attempts: number | null
          claimed_at: string | null
          completed_at: string | null
          created_at: string
          edit_plan_id: string
          id: string
          job_id: string | null
          last_error: string | null
          max_attempts: number | null
          next_retry_at: string | null
          output_id: string
          priority: number | null
          project_id: string
          started_at: string | null
          status: string
          user_id: string
        }
        Insert: {
          attempts?: number | null
          claimed_at?: string | null
          completed_at?: string | null
          created_at?: string
          edit_plan_id: string
          id?: string
          job_id?: string | null
          last_error?: string | null
          max_attempts?: number | null
          next_retry_at?: string | null
          output_id: string
          priority?: number | null
          project_id: string
          started_at?: string | null
          status?: string
          user_id: string
        }
        Update: {
          attempts?: number | null
          claimed_at?: string | null
          completed_at?: string | null
          created_at?: string
          edit_plan_id?: string
          id?: string
          job_id?: string | null
          last_error?: string | null
          max_attempts?: number | null
          next_retry_at?: string | null
          output_id?: string
          priority?: number | null
          project_id?: string
          started_at?: string | null
          status?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "render_queue_edit_plan_id_fkey"
            columns: ["edit_plan_id"]
            isOneToOne: false
            referencedRelation: "edit_plans"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "render_queue_job_id_fkey"
            columns: ["job_id"]
            isOneToOne: false
            referencedRelation: "jobs"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "render_queue_output_id_fkey"
            columns: ["output_id"]
            isOneToOne: true
            referencedRelation: "outputs"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "render_queue_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "projects"
            referencedColumns: ["id"]
          },
        ]
      }
      telemetry_events: {
        Row: {
          created_at: string | null
          device_info: Json | null
          error_message: string | null
          error_stack: string | null
          event_data: Json | null
          event_name: string
          event_type: string
          id: string
          ip_address: unknown
          page_url: string | null
          session_id: string | null
          severity: string | null
          terminal_key: string | null
          user_id: string | null
        }
        Insert: {
          created_at?: string | null
          device_info?: Json | null
          error_message?: string | null
          error_stack?: string | null
          event_data?: Json | null
          event_name: string
          event_type: string
          id?: string
          ip_address?: unknown
          page_url?: string | null
          session_id?: string | null
          severity?: string | null
          terminal_key?: string | null
          user_id?: string | null
        }
        Update: {
          created_at?: string | null
          device_info?: Json | null
          error_message?: string | null
          error_stack?: string | null
          event_data?: Json | null
          event_name?: string
          event_type?: string
          id?: string
          ip_address?: unknown
          page_url?: string | null
          session_id?: string | null
          severity?: string | null
          terminal_key?: string | null
          user_id?: string | null
        }
        Relationships: []
      }
      user_credits: {
        Row: {
          balance: number
          created_at: string | null
          id: string
          lifetime_purchased: number | null
          lifetime_used: number | null
          updated_at: string | null
          user_id: string
        }
        Insert: {
          balance?: number
          created_at?: string | null
          id?: string
          lifetime_purchased?: number | null
          lifetime_used?: number | null
          updated_at?: string | null
          user_id: string
        }
        Update: {
          balance?: number
          created_at?: string | null
          id?: string
          lifetime_purchased?: number | null
          lifetime_used?: number | null
          updated_at?: string | null
          user_id?: string
        }
        Relationships: []
      }
      user_settings: {
        Row: {
          allow_project_subtitle_overrides: boolean
          cached_brief_data: Json | null
          created_at: string
          id: string
          max_concurrent_renders: number
          project_priority_mode: string
          remember_brief_enabled: boolean
          stage2_model: string | null
          subtitle_settings: Json
          updated_at: string
          user_id: string
        }
        Insert: {
          allow_project_subtitle_overrides?: boolean
          cached_brief_data?: Json | null
          created_at?: string
          id?: string
          max_concurrent_renders?: number
          project_priority_mode?: string
          remember_brief_enabled?: boolean
          stage2_model?: string | null
          subtitle_settings?: Json
          updated_at?: string
          user_id: string
        }
        Update: {
          allow_project_subtitle_overrides?: boolean
          cached_brief_data?: Json | null
          created_at?: string
          id?: string
          max_concurrent_renders?: number
          project_priority_mode?: string
          remember_brief_enabled?: boolean
          stage2_model?: string | null
          subtitle_settings?: Json
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      claim_render_jobs: {
        Args: { max_jobs: number; processor_id?: string }
        Returns: {
          attempts: number | null
          claimed_at: string | null
          completed_at: string | null
          created_at: string
          edit_plan_id: string
          id: string
          job_id: string | null
          last_error: string | null
          max_attempts: number | null
          next_retry_at: string | null
          output_id: string
          priority: number | null
          project_id: string
          started_at: string | null
          status: string
          user_id: string
        }[]
        SetofOptions: {
          from: "*"
          to: "render_queue"
          isOneToOne: false
          isSetofReturn: true
        }
      }
      get_pipeline_webhook_secret: { Args: never; Returns: string }
      has_admin_role: {
        Args: {
          _min_role?: Database["public"]["Enums"]["admin_role"]
          _user_id: string
        }
        Returns: boolean
      }
    }
    Enums: {
      admin_role: "viewer" | "admin" | "super_admin"
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] &
        DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] &
        DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R
      }
      ? R
      : never
    : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I
      }
      ? I
      : never
    : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U
      }
      ? U
      : never
    : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  public: {
    Enums: {
      admin_role: ["viewer", "admin", "super_admin"],
    },
  },
} as const
