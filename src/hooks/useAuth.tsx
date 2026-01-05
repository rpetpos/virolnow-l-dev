/**
 * @fileoverview Authentication Hook for ViralNow
 * 
 * This hook provides centralized authentication state management using Supabase Auth.
 * It handles:
 * - Initial session retrieval on app load
 * - Real-time auth state change subscriptions
 * - User and session state exposure
 * - Sign out functionality
 * 
 * @module hooks/useAuth
 * @requires react - React hooks
 * @requires @supabase/supabase-js - Supabase Auth types
 * @requires @/integrations/supabase/client - Configured Supabase client
 * 
 * @security Session tokens are managed by Supabase client
 * @security Auto-refresh of tokens is enabled
 * @security Sessions are persisted in localStorage
 */

import { useEffect, useState } from 'react';
import { User, Session } from '@supabase/supabase-js';
import { supabase } from '@/integrations/supabase/client';

/**
 * Return type for the useAuth hook
 * 
 * @interface UseAuthReturn
 * @property {User | null} user - The currently authenticated user, or null if not logged in
 * @property {Session | null} session - The current session with access token, or null
 * @property {boolean} loading - Whether the initial auth state is still being determined
 * @property {() => Promise<void>} signOut - Function to sign out the current user
 */

/**
 * Custom hook for managing authentication state
 * 
 * This hook should be used in components that need access to the current user
 * or need to check if the user is authenticated.
 * 
 * @returns {Object} Authentication state and methods
 * @returns {User | null} returns.user - Current authenticated user
 * @returns {Session | null} returns.session - Current auth session
 * @returns {boolean} returns.loading - Whether initial auth check is in progress
 * @returns {() => Promise<void>} returns.signOut - Sign out function
 * 
 * @example
 * // In a component
 * const { user, loading, signOut } = useAuth();
 * 
 * if (loading) return <Spinner />;
 * if (!user) return <LoginPrompt />;
 * 
 * return (
 *   <div>
 *     <p>Welcome, {user.email}</p>
 *     <button onClick={signOut}>Sign Out</button>
 *   </div>
 * );
 */
export function useAuth() {
  // =============================================
  // STATE
  // =============================================
  
  /** Current authenticated user object from Supabase */
  const [user, setUser] = useState<User | null>(null);
  
  /** Current session containing access token and refresh token */
  const [session, setSession] = useState<Session | null>(null);
  
  /** 
   * Loading state for initial auth check
   * Set to true initially and false once we know the auth state
   */
  const [loading, setLoading] = useState(true);

  // =============================================
  // EFFECTS - AUTH STATE SYNC
  // =============================================
  
  useEffect(() => {
    /**
     * Initial Session Check
     * 
     * On mount, retrieves any existing session from localStorage.
     * Supabase client automatically handles token refresh if needed.
     * Sets loading to false once we know the initial state.
     */
    supabase.auth.getSession().then(({ data: { session } }) => {
      setSession(session);
      setUser(session?.user ?? null);
      setLoading(false);
    });

    /**
     * Auth State Change Subscription
     * 
     * Listens for real-time auth events:
     * - SIGNED_IN: User logged in
     * - SIGNED_OUT: User logged out
     * - TOKEN_REFRESHED: Access token was refreshed
     * - USER_UPDATED: User profile was updated
     * 
     * This ensures the auth state is always in sync across browser tabs
     * and handles token refresh automatically.
     */
    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, session) => {
      setSession(session);
      setUser(session?.user ?? null);
      setLoading(false);
    });

    // Cleanup subscription on unmount
    return () => subscription.unsubscribe();
  }, []);

  // =============================================
  // METHODS
  // =============================================
  
  /**
   * Signs out the current user
   * 
   * Clears the session from Supabase and localStorage.
   * The onAuthStateChange listener will automatically update
   * the user and session state to null.
   * 
   * @async
   * @returns {Promise<void>}
   */
  const signOut = async () => {
    try {
      const { error } = await supabase.auth.signOut();
      if (error) {
        console.error('Sign out error:', error);
        // If session is already invalid, force clear everything
        if (error.message?.includes('Auth session missing') || error.name === 'AuthSessionMissingError') {
          // Force clear Supabase auth storage - derive key from URL dynamically
          const supabaseUrl = import.meta.env.VITE_SUPABASE_URL || '';
          if (supabaseUrl) {
            const projectId = supabaseUrl.match(/https:\/\/([^.]+)\.supabase\.co/)?.[1];
            if (projectId) {
              localStorage.removeItem(`sb-${projectId}-auth-token`);
            }
          }
        }
      }
    } catch (error) {
      console.error('Sign out failed:', error);
      // Force clear Supabase auth storage on any error - derive key from URL dynamically
      const supabaseUrl = import.meta.env.VITE_SUPABASE_URL || '';
      if (supabaseUrl) {
        const projectId = supabaseUrl.match(/https:\/\/([^.]+)\.supabase\.co/)?.[1];
        if (projectId) {
          localStorage.removeItem(`sb-${projectId}-auth-token`);
        }
      }
    }
    // Always clear local state
    setUser(null);
    setSession(null);
  };

  // =============================================
  // RETURN
  // =============================================
  
  return { user, session, loading, signOut };
}
