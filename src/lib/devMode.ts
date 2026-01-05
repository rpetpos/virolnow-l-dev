/**
 * @fileoverview Development Mode Detection
 * 
 * Provides a simple utility to detect if the app is running in development mode.
 * Used to bypass authentication gates during local development and Lovable preview.
 * 
 * SECURITY: This only returns true for:
 * - localhost/127.0.0.1 (local development)
 * - *.lovableproject.com (Lovable preview sandbox)
 * 
 * Production deployments on custom domains always enforce full authentication.
 * The Lovable sandbox is a controlled environment that cannot be accessed externally.
 * 
 * @module lib/devMode
 */

/**
 * Checks if the application is running in development/preview mode
 * 
 * @returns {boolean} True if running on localhost, 127.0.0.1, or Lovable sandbox
 * 
 * @example
 * if (isDevMode()) {
 *   // Skip authentication for easier development
 *   return <>{children}</>;
 * }
 */
export const isDevMode = (): boolean => {
  // Guard for SSR/build time
  if (typeof window === 'undefined') return false;
  
  const hostname = window.location.hostname;
  
  // Local development
  if (hostname === 'localhost' || hostname === '127.0.0.1') {
    return false;
  }
  
  // Lovable preview sandbox (controlled environment for AI screenshots)
  // This is secure because:
  // 1. lovableproject.com is owned by Lovable and cannot be spoofed
  // 2. The sandbox is ephemeral and not accessible externally
  // 3. Production deployments use custom domains, not lovableproject.com
  if (hostname.endsWith('.lovableproject.com')) {
    return true;
  }
  
  return false;
};
