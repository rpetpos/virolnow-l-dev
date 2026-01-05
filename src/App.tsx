/**
 * @fileoverview Main Application Component for ViralNow
 * 
 * This is the root component that sets up:
 * - React Query client for data fetching and caching
 * - Tooltip provider for UI components
 * - Toast notifications (both Toaster and Sonner)
 * - Client-side routing with protected routes
 * 
 * Route Structure:
 * - / - Redirects to /dashboard
 * - /auth - Authentication page (sign in/up)
 * - /dashboard - Protected: Project list
 * - /project/:id - Protected: Project detail page
 * - * - 404 Not Found page
 * 
 * @module App
 * @requires @tanstack/react-query - Data fetching and caching
 * @requires react-router-dom - Client-side routing
 * @requires @/components/ProtectedRoute - Auth protection wrapper
 */

import { Toaster } from "@/components/ui/toaster";
import { Toaster as Sonner } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BrowserRouter, Routes, Route, Navigate } from "react-router-dom";
import { ProtectedRoute } from "@/components/ProtectedRoute";
import { SitePasswordGate } from "@/components/SitePasswordGate";
import { useGlobalRenderListener } from "@/hooks/useGlobalRenderListener";
import Auth from "./pages/Auth";
import Dashboard from "./pages/Dashboard";
import Project from "./pages/Project";
import Settings from "./pages/Settings";
import Admin from "./pages/Admin";
import NotFound from "./pages/NotFound";
import { AdminRoute } from "./components/admin/AdminRoute";

/**
 * Component that initializes global listeners
 * Must be inside QueryClientProvider to access queryClient
 * Should only run for authenticated users
 */
function GlobalListeners() {
  useGlobalRenderListener();
  return null;
}

/**
 * React Query Client Configuration
 * 
 * Default configuration is used. For production at scale, consider:
 * - Setting staleTime for appropriate data freshness
 * - Configuring retry logic for failed queries
 * - Setting up error boundaries for query errors
 */
const queryClient = new QueryClient();

/**
 * Main Application Component
 * 
 * Provides the root structure and providers for the entire application.
 * All routes and global providers are configured here.
 * 
 * @component
 * @returns {JSX.Element} The complete application
 */
const App = () => (
  <QueryClientProvider client={queryClient}>
    <TooltipProvider>
      <Toaster />
      <Sonner />
      <SitePasswordGate>
        <BrowserRouter>
          <GlobalListeners />
          <Routes>
            <Route path="/" element={<Navigate to="/dashboard" replace />} />
            <Route path="/auth" element={<Auth />} />
            <Route
              path="/dashboard"
              element={
                <ProtectedRoute>
                  <Dashboard />
                </ProtectedRoute>
              }
            />
            <Route
              path="/project/:id"
              element={
                <ProtectedRoute>
                  <Project />
                </ProtectedRoute>
              }
            />
            <Route
              path="/settings"
              element={
                <ProtectedRoute>
                  <Settings />
                </ProtectedRoute>
              }
            />
            <Route
              path="/admin/*"
              element={
                <ProtectedRoute>
                  <AdminRoute>
                    <Admin />
                  </AdminRoute>
                </ProtectedRoute>
              }
            />
            <Route path="*" element={<NotFound />} />
          </Routes>
        </BrowserRouter>
      </SitePasswordGate>
    </TooltipProvider>
  </QueryClientProvider>
);

export default App;
