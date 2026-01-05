/**
 * @fileoverview Protected Route Component
 * 
 * This component provides route-level authentication protection.
 * It wraps page components that require the user to be authenticated.
 * 
 * Behavior:
 * - Shows loading spinner while checking auth state
 * - Redirects to /auth if user is not authenticated
 * - Renders children if user is authenticated
 * 
 * @module components/ProtectedRoute
 * @requires react - React types
 * @requires react-router-dom - Navigation utilities
 * @requires @/hooks/useAuth - Authentication hook
 * 
 * @security Prevents unauthorized access to protected pages
 * @security Uses redirect instead of conditional render for security
 */

import { Navigate } from 'react-router-dom';
import { useAuth } from '@/hooks/useAuth';
import { isDevMode } from '@/lib/devMode';
import { LoadingScreen } from '@/components/LoadingScreen';

/**
 * Props for the ProtectedRoute component
 * 
 * @interface ProtectedRouteProps
 * @property {React.ReactNode} children - The protected page content to render
 */
interface ProtectedRouteProps {
  children: React.ReactNode;
}

/**
 * Protected Route Component
 * 
 * Wraps page components that require authentication.
 * Should be used in the router configuration.
 * 
 * @component
 * @param {ProtectedRouteProps} props - Component props
 * @returns {JSX.Element} Loading spinner, redirect to auth, or protected content
 * 
 * @example
 * // In App.tsx router configuration
 * <Route
 *   path="/dashboard"
 *   element={
 *     <ProtectedRoute>
 *       <Dashboard />
 *     </ProtectedRoute>
 *   }
 * />
 */
export function ProtectedRoute({ children }: ProtectedRouteProps) {
  // Bypass auth check entirely in development mode (localhost)
  if (isDevMode()) {
    return <>{children}</>;
  }

  // Get current auth state
  const { user, loading } = useAuth();

  /**
   * Loading State
   * 
   * Shows a centered loading spinner while the auth state is being determined.
   * This prevents flash of redirect or unauthorized content.
   */
  if (loading) {
    return <LoadingScreen />;
  }

  /**
   * Unauthenticated State
   * 
   * If no user is authenticated, redirect to the auth page.
   * Using `replace` prevents the protected route from appearing in browser history.
   */
  if (!user) {
    // SECURITY: Preserve intended destination for post-login redirect
    const returnTo = encodeURIComponent(window.location.pathname + window.location.search);
    return <Navigate to={`/auth?returnTo=${returnTo}`} replace />;
  }

  /**
   * Authenticated State
   * 
   * User is authenticated, render the protected content.
   * Fragment is used to avoid adding extra DOM elements.
   */
  return <>{children}</>;
}
