import { useState, useEffect, useCallback } from "react";
import { supabase } from "@/integrations/supabase/client";

export type AdminRole = "viewer" | "admin" | "super_admin";

interface UseAdminRoleResult {
  role: AdminRole | null;
  email: string | null;
  canAccessAdminConsole: boolean;
  canWriteAdmin: boolean;
  isSuperAdmin: boolean;
  isLoading: boolean;
  error: Error | null;
  refetch: () => void;
}

export function useAdminRole(): UseAdminRoleResult {
  const [role, setRole] = useState<AdminRole | null>(null);
  const [email, setEmail] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<Error | null>(null);

  const fetchRole = useCallback(async () => {
    setIsLoading(true);
    setError(null);

    try {
      const { data: sessionData } = await supabase.auth.getSession();
      if (!sessionData?.session) {
        setRole(null);
        setEmail(null);
        setIsLoading(false);
        return;
      }

      // Call admin-api - gracefully handle ALL errors since this is not critical
      let data: { role?: string; email?: string; error?: string } | null = null;
      let fnError: Error | null = null;
      
      try {
        const result = await supabase.functions.invoke("admin-api", {
          body: { action: "get_my_role" },
        });
        data = result.data;
        fnError = result.error;
      } catch (invokeError) {
        // Network error or other issue - treat as not admin
        console.log("[useAdminRole] Function invoke failed:", invokeError);
        setRole(null);
        setEmail(null);
        setIsLoading(false);
        return;
      }

      // Handle function errors (including 404)
      if (fnError) {
        // Any error from admin-api means not admin or session invalid
        console.log("[useAdminRole] Function returned error:", fnError);
        setRole(null);
        setEmail(null);
        setIsLoading(false);
        return;
      }

      // Check if response body indicates not found/not admin
      if (!data || data.error || !data.role) {
        setRole(null);
        setEmail(null);
        setIsLoading(false);
        return;
      }

      setRole(data.role as AdminRole);
      setEmail(data.email || null);
    } catch (err) {
      // Catch-all: any unexpected error means we can't determine admin status
      console.log("[useAdminRole] Unexpected error:", err);
      setRole(null);
      setEmail(null);
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchRole();
  }, [fetchRole]);

  return {
    role,
    email,
    canAccessAdminConsole: role !== null,
    canWriteAdmin: role === "admin" || role === "super_admin",
    isSuperAdmin: role === "super_admin",
    isLoading,
    error,
    refetch: fetchRole,
  };
}
