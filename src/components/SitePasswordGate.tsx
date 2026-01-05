/**
 * @fileoverview Temporary Site Password Gate
 * 
 * A simple password protection layer that gates access to the entire site.
 * This is for temporary use during development/beta phases.
 * 
 * Password is validated server-side via Supabase Edge Function.
 * To change the password, update the SITE_PASSWORD secret in Supabase.
 * To remove this protection, simply remove the SitePasswordGate wrapper from App.tsx.
 */

import { useState, useEffect } from 'react';
import { Button } from '@/components/ui/button';
import { PasswordInput } from '@/components/ui/password-input';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Label } from '@/components/ui/label';
import { supabase } from '@/integrations/supabase/client';
import { isDevMode } from '@/lib/devMode';
import viralnowLogo from '@/assets/viralnow-logo.png';

const STORAGE_KEY = 'site_access_granted';
const STORAGE_TIMESTAMP_KEY = 'site_access_granted_at';
const REMEMBER_ME_KEY = 'site_remember_me';
const SESSION_DURATION_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

interface SitePasswordGateProps {
  children: React.ReactNode;
}

export function SitePasswordGate({ children }: SitePasswordGateProps) {
  // Bypass password gate entirely in development mode (localhost)
  if (isDevMode()) {
    return <>{children}</>;
  }

  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [isLoading, setIsLoading] = useState(true);
  const [rememberMe, setRememberMe] = useState(true);

  useEffect(() => {
    // Check if already authenticated using localStorage for persistence
    const granted = localStorage.getItem(STORAGE_KEY);
    const grantedAt = localStorage.getItem(STORAGE_TIMESTAMP_KEY);
    
    // If granted and timestamp exist, check validity (don't require REMEMBER_ME_KEY)
    if (granted === 'true' && grantedAt) {
      const timestamp = parseInt(grantedAt, 10);
      const now = Date.now();
      
      // Check if session is still valid (within 30 days)
      if (now - timestamp < SESSION_DURATION_MS) {
        setIsAuthenticated(true);
      } else {
        // Session expired, clear storage
        localStorage.removeItem(STORAGE_KEY);
        localStorage.removeItem(STORAGE_TIMESTAMP_KEY);
        localStorage.removeItem(REMEMBER_ME_KEY);
      }
    }
    setIsLoading(false);
  }, []);

  const [isSubmitting, setIsSubmitting] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setIsSubmitting(true);

    try {
      const { data, error: fnError } = await supabase.functions.invoke('verify-site-password', {
        body: { password }
      });

      if (fnError) {
        console.error('Error verifying password:', fnError);
        setError('Server error. Please try again.');
        setPassword('');
        return;
      }

      if (data?.valid) {
        // Use localStorage for persistent session (survives browser close)
        localStorage.setItem(STORAGE_KEY, 'true');
        localStorage.setItem(STORAGE_TIMESTAMP_KEY, Date.now().toString());
        localStorage.setItem(REMEMBER_ME_KEY, rememberMe ? 'true' : 'false');
        setIsAuthenticated(true);
      } else {
        setError('Incorrect password');
        setPassword('');
      }
    } catch (err) {
      console.error('Error verifying password:', err);
      setError('Connection error. Please try again.');
      setPassword('');
    } finally {
      setIsSubmitting(false);
    }
  };

  if (isLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background">
        {/* Ambient glow */}
        <div className="fixed inset-0 overflow-hidden pointer-events-none">
          <div className="absolute top-1/3 left-1/2 -translate-x-1/2 w-[400px] h-[400px] md:w-[800px] md:h-[800px] lg:w-[1000px] lg:h-[1000px] bg-primary/5 rounded-full blur-3xl" />
        </div>
        <div className="relative flex flex-col items-center gap-8 md:gap-10 lg:gap-12">
          <img 
            src={viralnowLogo} 
            alt="ViralNow" 
            className="h-12 md:h-14 lg:h-16 xl:h-18 w-auto object-contain" 
          />
          <div className="h-5 w-5 md:h-6 md:w-6 lg:h-7 lg:w-7 animate-spin rounded-full border-2 border-primary/30 border-t-primary" />
        </div>
      </div>
    );
  }

  if (isAuthenticated) {
    return <>{children}</>;
  }

  return (
    <div className="min-h-screen flex items-center justify-center bg-background p-6">
      {/* Ambient gradient orbs - scale up for larger screens */}
      <div className="fixed inset-0 overflow-hidden pointer-events-none">
        <div className="absolute -top-32 -right-32 w-80 h-80 md:w-[600px] md:h-[600px] lg:w-[800px] lg:h-[800px] bg-gradient-to-br from-primary/10 to-primary/5 rounded-full blur-3xl" />
        <div className="absolute top-1/3 left-1/2 -translate-x-1/2 w-[400px] h-[400px] md:w-[900px] md:h-[900px] lg:w-[1200px] lg:h-[1200px] bg-primary/5 rounded-full blur-3xl" />
        <div className="hidden md:block absolute bottom-0 left-0 w-[500px] h-[500px] lg:w-[700px] lg:h-[700px] bg-gradient-to-tr from-primary/8 to-transparent rounded-full blur-3xl" />
      </div>
      
      <div className="relative w-full max-w-[360px] md:max-w-[460px] lg:max-w-[520px]">
        {/* Logo - large and prominent for brand visibility */}
        <div className="flex justify-center mb-10 md:mb-12 lg:mb-14">
          <img 
            src={viralnowLogo} 
            alt="ViralNow" 
            className="h-12 md:h-14 lg:h-16 xl:h-18 w-auto object-contain" 
          />
        </div>

        {/* Card - premium shadow and spacing */}
        <div className="bg-card/80 backdrop-blur-sm rounded-2xl md:rounded-3xl shadow-xl shadow-black/5 md:shadow-2xl md:shadow-black/10 overflow-hidden border border-border/40">
          <div className="text-center pt-8 pb-2 px-8 md:pt-10 md:pb-3 md:px-10 lg:pt-12 lg:pb-4 lg:px-12">
            <h1 className="text-xl md:text-2xl lg:text-3xl font-semibold tracking-tight">
              Welcome back
            </h1>
            <p className="text-sm md:text-base lg:text-lg text-muted-foreground mt-1.5 md:mt-2 font-light">
              Enter your access password to continue
            </p>
          </div>
          <div className="px-8 pb-8 pt-4 md:px-10 md:pb-10 md:pt-5 lg:px-12 lg:pb-12 lg:pt-6">
            <form onSubmit={handleSubmit} className="space-y-5 md:space-y-6">
              <div className="space-y-2">
                <PasswordInput
                  placeholder="Password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className={`h-12 md:h-12 lg:h-14 bg-secondary/40 border-0 text-base md:text-base lg:text-lg rounded-xl md:rounded-xl lg:rounded-2xl focus:ring-2 focus:ring-primary/20 transition-shadow ${error ? 'ring-2 ring-destructive/50' : ''}`}
                  autoFocus
                />
                {error && (
                  <p className="text-sm md:text-base text-destructive pl-1">{error}</p>
                )}
              </div>
              <div className="flex items-center gap-2.5 md:gap-3">
                <Checkbox 
                  id="site-remember-me" 
                  checked={rememberMe}
                  onCheckedChange={(checked) => setRememberMe(checked === true)}
                  className="h-4 w-4 md:h-[18px] md:w-[18px] lg:h-5 lg:w-5 rounded-md"
                />
                <Label 
                  htmlFor="site-remember-me" 
                  className="text-sm md:text-sm lg:text-base text-muted-foreground cursor-pointer font-normal"
                >
                  Remember for 30 days
                </Label>
              </div>
              <Button 
                type="submit" 
                className="w-full h-12 md:h-12 lg:h-14 text-base md:text-base lg:text-lg font-semibold rounded-xl md:rounded-xl lg:rounded-2xl shadow-lg shadow-primary/20 hover:shadow-xl hover:shadow-primary/30 transition-all duration-200" 
                disabled={isSubmitting}
              >
                {isSubmitting ? (
                  <span className="flex items-center gap-2">
                    <div className="h-4 w-4 md:h-5 md:w-5 animate-spin rounded-full border-2 border-primary-foreground/30 border-t-primary-foreground" />
                    Verifying
                  </span>
                ) : (
                  'Continue'
                )}
              </Button>
            </form>
          </div>
        </div>

        {/* Beta notice */}
        <p className="text-center text-xs md:text-sm text-muted-foreground/60 mt-8 md:mt-10">
          Private beta access
        </p>
      </div>
    </div>
  );
}
