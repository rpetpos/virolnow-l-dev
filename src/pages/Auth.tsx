/**
 * @fileoverview Authentication Page Component
 * 
 * This page handles user authentication for ViralNow, providing:
 * - Sign in with email and password
 * - Sign up with email and password
 * - Automatic redirect to dashboard if already authenticated
 * - Loading state during auth check
 * 
 * @module pages/Auth
 * @requires react - Core React hooks
 * @requires react-router-dom - For navigation redirect
 * @requires @/hooks/useAuth - Authentication hook
 * @requires @/integrations/supabase/client - Supabase client
 * 
 * @security Uses Supabase Auth for secure authentication
 * @security Passwords are never stored in client-side state long-term
 * @security Session tokens are stored in localStorage by Supabase client
 */

import { useState, useEffect } from 'react';
import { Navigate } from 'react-router-dom';
import { z } from 'zod';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/hooks/useAuth';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { PasswordInput } from '@/components/ui/password-input';
import { Label } from '@/components/ui/label';
import { Checkbox } from '@/components/ui/checkbox';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useToast } from '@/hooks/use-toast';
import { LoadingScreen } from '@/components/LoadingScreen';
import viralnowLogo from '@/assets/viralnow-logo.png';

const AUTH_REMEMBER_ME_KEY = 'auth_remember_me';

// Authentication input validation schema
const authSchema = z.object({
  email: z.string()
    .trim()
    .email('Please enter a valid email address')
    .max(255, 'Email must be less than 255 characters'),
  password: z.string()
    .min(8, 'Password must be at least 8 characters')
    .max(72, 'Password must be less than 72 characters') // bcrypt limit
    .regex(/[a-z]/, 'Password must contain at least one lowercase letter')
    .regex(/[A-Z]/, 'Password must contain at least one uppercase letter')
    .regex(/[0-9]/, 'Password must contain at least one number')
});

// Simplified schema for sign in (don't enforce complexity on existing accounts)
const signInSchema = z.object({
  email: z.string().trim().email('Please enter a valid email address'),
  password: z.string().min(1, 'Password is required')
});

/**
 * Authentication Page Component
 * 
 * Renders a tabbed interface for sign in and sign up functionality.
 * Automatically redirects authenticated users to the dashboard.
 * 
 * @component
 * @returns {JSX.Element} The authentication page UI
 * 
 * @example
 * // Route: /auth
 * <Route path="/auth" element={<Auth />} />
 */
export default function Auth() {
  // =============================================
  // AUTHENTICATION STATE
  // =============================================
  
  /** Current user and loading state from auth hook */
  const { user, loading: authLoading } = useAuth();
  
  /** Toast notification hook for user feedback */
  const { toast } = useToast();
  
  // =============================================
  // LOCAL STATE
  // =============================================
  
  /** Whether an auth operation (sign in/up) is in progress */
  const [loading, setLoading] = useState(false);
  
  /** Email input value */
  const [email, setEmail] = useState('');
  
  /** Password input value */
  const [password, setPassword] = useState('');
  
  /** Remember me checkbox state */
  const [rememberMe, setRememberMe] = useState(() => {
    return localStorage.getItem(AUTH_REMEMBER_ME_KEY) !== 'false';
  });
  
  // Update localStorage when rememberMe changes
  useEffect(() => {
    localStorage.setItem(AUTH_REMEMBER_ME_KEY, rememberMe ? 'true' : 'false');
  }, [rememberMe]);

  // =============================================
  // LOADING STATE - AUTH CHECK
  // =============================================
  
  /**
   * Shows loading spinner while checking if user is already authenticated
   * This prevents flash of auth form before redirect
   */
  if (authLoading) {
    return <LoadingScreen />;
  }

  // =============================================
  // REDIRECT IF AUTHENTICATED
  // =============================================
  
  /**
   * If user is already authenticated, redirect to dashboard
   * Uses React Router's Navigate component for declarative redirect
   */
  if (user) {
    // SECURITY: Handle returnTo parameter with validation to prevent open redirect attacks
    const searchParams = new URLSearchParams(window.location.search);
    const returnTo = searchParams.get('returnTo');
    
    // Validate: Must be relative path, not protocol-relative (//evil.com), no external URLs
    const isValidReturnUrl = returnTo && 
      returnTo.startsWith('/') && 
      !returnTo.startsWith('//') &&
      !returnTo.includes('://');
      
    const destination = isValidReturnUrl 
      ? decodeURIComponent(returnTo) 
      : '/dashboard';
      
    return <Navigate to={destination} replace />;
  }

  // =============================================
  // AUTH HANDLERS
  // =============================================
  
  /**
   * Handles user sign up with email and password
   * Creates a new account in Supabase Auth
   * Shows success message prompting email confirmation
   * 
   * @param {React.FormEvent} e - Form submission event
   */
  const handleSignUp = async (e: React.FormEvent) => {
    e.preventDefault();
    
    // Validate input with Zod schema (strict validation for new accounts)
    const validation = authSchema.safeParse({ email, password });
    if (!validation.success) {
      const firstError = validation.error.errors[0];
      toast({ title: 'Validation Error', description: firstError.message, variant: 'destructive' });
      return;
    }
    
    setLoading(true);
    
    // Get redirect URL for email confirmation
    const redirectUrl = `${window.location.origin}/`;
    
    const { error } = await supabase.auth.signUp({ 
      email: validation.data.email, 
      password: validation.data.password,
      options: {
        emailRedirectTo: redirectUrl
      }
    });
    setLoading(false);
    
    if (error) {
      // Handle specific error cases
      if (error.message.includes('already registered')) {
        toast({ title: 'Account Exists', description: 'This email is already registered. Please sign in instead.', variant: 'destructive' });
      } else {
        toast({ title: 'Error', description: error.message, variant: 'destructive' });
      }
    } else {
      toast({ title: 'Success', description: 'Check your email to confirm your account.' });
    }
  };

  /**
   * Handles user sign in with email and password
   * Authenticates existing user via Supabase Auth
   * On success, useAuth hook will detect session change and redirect
   * 
   * @param {React.FormEvent} e - Form submission event
   */
  const handleSignIn = async (e: React.FormEvent) => {
    e.preventDefault();
    
    // Use simplified schema for sign in (don't enforce complexity on existing passwords)
    const validation = signInSchema.safeParse({ email, password });
    if (!validation.success) {
      const firstError = validation.error.errors[0];
      toast({ title: 'Validation Error', description: firstError.message, variant: 'destructive' });
      return;
    }
    
    setLoading(true);
    const { error } = await supabase.auth.signInWithPassword({ 
      email: validation.data.email, 
      password: validation.data.password 
    });
    setLoading(false);
    
    if (error) {
      // Use generic message to prevent user enumeration
      toast({ title: 'Error', description: 'Invalid email or password', variant: 'destructive' });
    }
    // On success, useAuth hook will detect the session and component will redirect
  };

  // =============================================
  // RENDER
  // =============================================
  
  return (
    <div className="min-h-dvh flex flex-col bg-background safe-top safe-bottom">
      {/* Ambient gradient orbs - scale up for larger screens */}
      <div className="fixed inset-0 overflow-hidden pointer-events-none">
        <div className="absolute -top-32 -right-32 w-80 h-80 md:w-[500px] md:h-[500px] lg:w-[700px] lg:h-[700px] xl:w-[900px] xl:h-[900px] bg-gradient-to-br from-primary/10 to-primary/5 rounded-full blur-3xl" />
        <div className="absolute top-1/3 left-1/2 -translate-x-1/2 w-[400px] h-[400px] md:w-[700px] md:h-[700px] lg:w-[1000px] lg:h-[1000px] xl:w-[1400px] xl:h-[1400px] bg-primary/5 rounded-full blur-3xl" />
        <div className="hidden md:block absolute bottom-0 left-0 w-[400px] h-[400px] lg:w-[600px] lg:h-[600px] xl:w-[800px] xl:h-[800px] bg-gradient-to-tr from-primary/8 to-transparent rounded-full blur-3xl" />
      </div>

      {/* Centered Content */}
      <div className="relative flex-1 flex flex-col items-center justify-center px-6 py-6 md:py-8 lg:py-10">
        <div className="w-full max-w-[340px] md:max-w-[380px] lg:max-w-[420px] xl:max-w-[460px]">
          {/* Logo - compact but prominent */}
          <div className="text-center mb-5 md:mb-6 lg:mb-8">
            <div className="flex justify-center mb-3 md:mb-4 lg:mb-5">
              <img src={viralnowLogo} alt="ViralNow" className="h-12 md:h-14 lg:h-16 xl:h-18 w-auto object-contain" />
            </div>
            <p className="text-sm md:text-base lg:text-lg text-muted-foreground font-light tracking-wide">AI-powered video editing</p>
          </div>

          {/* Auth Card - premium shadow and spacing */}
          <div className="bg-card/80 backdrop-blur-sm rounded-2xl md:rounded-3xl shadow-xl shadow-black/5 md:shadow-2xl md:shadow-black/10 overflow-hidden border border-border/40">
            <Tabs defaultValue="signin" className="w-full">
              {/* Tab Navigation */}
              <div className="px-5 pt-5 md:px-6 md:pt-6 lg:px-8 lg:pt-8">
                <TabsList className="grid w-full grid-cols-2 h-10 md:h-11 lg:h-12 p-1 md:p-1.5 bg-secondary/40 rounded-xl md:rounded-2xl gap-1">
                  <TabsTrigger 
                    value="signin" 
                    className="h-8 md:h-8 lg:h-9 text-sm md:text-sm lg:text-base font-medium data-[state=active]:bg-background data-[state=active]:shadow-md rounded-lg md:rounded-xl transition-all duration-200"
                  >
                    Sign In
                  </TabsTrigger>
                  <TabsTrigger 
                    value="signup" 
                    className="h-8 md:h-8 lg:h-9 text-sm md:text-sm lg:text-base font-medium data-[state=active]:bg-background data-[state=active]:shadow-md rounded-lg md:rounded-xl transition-all duration-200"
                  >
                    Sign Up
                  </TabsTrigger>
                </TabsList>
              </div>

              {/* Sign In Form */}
              <TabsContent value="signin" className="mt-0 p-5 pt-4 md:p-6 md:pt-5 lg:p-8 lg:pt-6">
                <form onSubmit={handleSignIn} className="space-y-3.5 md:space-y-4 lg:space-y-5">
                  <div className="space-y-1.5">
                    <Label htmlFor="signin-email" className="text-xs md:text-sm font-medium text-muted-foreground/80 pl-1">
                      Email
                    </Label>
                    <Input
                      id="signin-email"
                      type="email"
                      inputMode="email"
                      autoComplete="email"
                      placeholder="you@example.com"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      required
                      className="h-11 md:h-12 lg:h-12 bg-secondary/40 border-0 text-base rounded-xl focus:ring-2 focus:ring-primary/20 transition-shadow placeholder:text-muted-foreground/50"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="signin-password" className="text-xs md:text-sm font-medium text-muted-foreground/80 pl-1">
                      Password
                    </Label>
                    <PasswordInput
                      id="signin-password"
                      autoComplete="current-password"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      required
                      className="h-11 md:h-12 lg:h-12 bg-secondary/40 border-0 text-base rounded-xl focus:ring-2 focus:ring-primary/20 transition-shadow"
                    />
                    <button
                      type="button"
                      onClick={() => {/* TODO: Implement forgot password */}}
                      className="text-xs text-primary/70 hover:text-primary transition-colors ml-auto"
                    >
                      Forgot password?
                    </button>
                  </div>
                  <div className="flex items-center gap-2.5 pt-0.5">
                    <Checkbox 
                      id="signin-remember-me" 
                      checked={rememberMe}
                      onCheckedChange={(checked) => setRememberMe(checked === true)}
                      className="h-4 w-4 md:h-[18px] md:w-[18px] rounded-md"
                    />
                    <Label 
                      htmlFor="signin-remember-me" 
                      className="text-sm text-muted-foreground/80 cursor-pointer font-normal"
                    >
                      Remember me
                    </Label>
                  </div>
                  <Button 
                    type="submit" 
                    className="w-full h-11 md:h-12 lg:h-12 text-base font-semibold mt-1 rounded-xl shadow-lg shadow-primary/20 hover:shadow-xl hover:shadow-primary/30 transition-all duration-200" 
                    disabled={loading}
                  >
                    {loading ? (
                      <span className="flex items-center gap-2">
                        <div className="h-4 w-4 animate-spin rounded-full border-2 border-primary-foreground/30 border-t-primary-foreground" />
                        Signing in
                      </span>
                    ) : (
                      'Sign In'
                    )}
                  </Button>
                </form>
              </TabsContent>

              {/* Sign Up Form */}
              <TabsContent value="signup" className="mt-0 p-5 pt-4 md:p-6 md:pt-5 lg:p-8 lg:pt-6">
                <form onSubmit={handleSignUp} className="space-y-3.5 md:space-y-4 lg:space-y-5">
                  <div className="space-y-1.5">
                    <Label htmlFor="signup-email" className="text-xs md:text-sm font-medium text-muted-foreground/80 pl-1">
                      Email
                    </Label>
                    <Input
                      id="signup-email"
                      type="email"
                      inputMode="email"
                      autoComplete="email"
                      placeholder="you@example.com"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      required
                      className="h-11 md:h-12 lg:h-12 bg-secondary/40 border-0 text-base rounded-xl focus:ring-2 focus:ring-primary/20 transition-shadow placeholder:text-muted-foreground/50"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="signup-password" className="text-xs md:text-sm font-medium text-muted-foreground/80 pl-1">
                      Password
                    </Label>
                    <PasswordInput
                      id="signup-password"
                      autoComplete="new-password"
                      placeholder="Min 8 characters"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      required
                      minLength={8}
                      maxLength={72}
                      className="h-11 md:h-12 lg:h-12 bg-secondary/40 border-0 text-base rounded-xl focus:ring-2 focus:ring-primary/20 transition-shadow placeholder:text-muted-foreground/50"
                    />
                    <p className="text-xs md:text-sm text-muted-foreground/60 pl-1">
                      Include uppercase, lowercase & number
                    </p>
                  </div>
                  <div className="flex items-center gap-2.5 pt-0.5">
                    <Checkbox 
                      id="signup-remember-me" 
                      checked={rememberMe}
                      onCheckedChange={(checked) => setRememberMe(checked === true)}
                      className="h-4 w-4 md:h-[18px] md:w-[18px] rounded-md"
                    />
                    <Label 
                      htmlFor="signup-remember-me" 
                      className="text-sm text-muted-foreground/80 cursor-pointer font-normal"
                    >
                      Remember me
                    </Label>
                  </div>
                  <Button 
                    type="submit" 
                    className="w-full h-11 md:h-12 lg:h-12 text-base font-semibold mt-1 rounded-xl shadow-lg shadow-primary/20 hover:shadow-xl hover:shadow-primary/30 transition-all duration-200" 
                    disabled={loading}
                  >
                    {loading ? (
                      <span className="flex items-center gap-2">
                        <div className="h-4 w-4 animate-spin rounded-full border-2 border-primary-foreground/30 border-t-primary-foreground" />
                        Creating account
                      </span>
                    ) : (
                      'Create Account'
                    )}
                  </Button>
                </form>
              </TabsContent>
            </Tabs>
          </div>

          {/* Terms Footer */}
          <p className="text-center text-xs md:text-sm text-muted-foreground/60 mt-8 md:mt-10">
            By continuing, you agree to our Terms of Service
          </p>
        </div>
      </div>
    </div>
  );
}
