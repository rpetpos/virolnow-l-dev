/**
 * @fileoverview Admin API Hook
 * 
 * Provides a consistent interface for calling admin-api edge function.
 * Handles auth, errors, and loading states.
 */

import { useState, useCallback } from "react";
import { supabase } from "@/integrations/supabase/client";

export interface AdminApiResponse<T = unknown> {
  data: T | null;
  error: string | null;
}

interface UseAdminApiResult {
  loading: boolean;
  call: <T = unknown>(action: string, body?: Record<string, unknown>) => Promise<AdminApiResponse<T>>;
}

export function useAdminApi(): UseAdminApiResult {
  const [loading, setLoading] = useState(false);

  const call = useCallback(async <T = unknown>(
    action: string,
    body: Record<string, unknown> = {}
  ): Promise<AdminApiResponse<T>> => {
    setLoading(true);
    try {
      const { data, error } = await supabase.functions.invoke("admin-api", {
        body: { action, ...body },
      });

      if (error) {
        // Handle 404 as "not admin" or "not found"
        if (error.message?.includes("404") || (error as { context?: { status?: number } }).context?.status === 404) {
          return { data: null, error: "Not found" };
        }
        return { data: null, error: error.message || "Unknown error" };
      }

      // Strict check: only treat data.error as an error if it's a string
      // This catches admin-api returning HTTP 200 with { error: "not_authorized" }
      if (data && typeof data === 'object' && 'error' in data) {
        const errorValue = (data as Record<string, unknown>).error;
        if (typeof errorValue === 'string') {
          return { data: null, error: errorValue };
        }
      }

      return { data: data as T, error: null };
    } catch (err) {
      console.error(`[useAdminApi] ${action} failed:`, err);
      return { data: null, error: err instanceof Error ? err.message : "Request failed" };
    } finally {
      setLoading(false);
    }
  }, []);

  return { loading, call };
}
