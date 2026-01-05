/**
 * @fileoverview Admin Route Protection Component
 * 
 * Provides route-level protection for admin pages based on user role.
 * Uses the admin_roles table to check permissions server-side.
 * 
 * SECURITY: Role checks are performed via Supabase RPC (security definer function)
 * to prevent client-side manipulation. The role hierarchy is enforced server-side.
 * 
 * @module components/admin/AdminRoute
 */

import { Navigate } from "react-router-dom";
import { LoadingScreen } from "@/components/LoadingScreen";
import { useAdminRole, AdminRole } from "@/hooks/useAdminRole";
import { useAuth } from "@/hooks/useAuth";
import { isDevMode } from "@/lib/devMode";

interface AdminRouteProps {
  children: React.ReactNode;
  minRole?: AdminRole;
}

const ROLE_HIERARCHY: Record<AdminRole, number> = {
  viewer: 1,
  admin: 2,
  super_admin: 3,
};

export function AdminRoute({ children, minRole = "viewer" }: AdminRouteProps) {
  // Bypass admin check in dev mode for screenshot access
  // SECURITY: isDevMode() only returns true for localhost or lovableproject.com sandbox
  if (isDevMode()) {
    return <>{children}</>;
  }

  // DEFENSE IN DEPTH: Check auth independently, don't rely on ProtectedRoute
  const { user, loading: authLoading } = useAuth();
  const { role, canAccessAdminConsole, isLoading: roleLoading } = useAdminRole();

  // Wait for BOTH auth and role checks to complete
  if (authLoading || roleLoading) {
    return <LoadingScreen />;
  }

  // SECURITY: Explicit redirect to auth if not authenticated
  // This is redundant with ProtectedRoute by design (defense in depth)
  if (!user) {
    const returnTo = encodeURIComponent(window.location.pathname + window.location.search);
    return <Navigate to={`/auth?returnTo=${returnTo}`} replace />;
  }

  // Authenticated but not admin - show 404 (security through obscurity)
  if (!role || !canAccessAdminConsole) {
    return <Navigate to="/not-found" replace />;
  }

  const userLevel = ROLE_HIERARCHY[role];
  const requiredLevel = ROLE_HIERARCHY[minRole];

  if (userLevel < requiredLevel) {
    return <Navigate to="/not-found" replace />;
  }

  return <>{children}</>;
}
