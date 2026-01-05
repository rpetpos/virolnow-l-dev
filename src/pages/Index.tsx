/**
 * @fileoverview Landing/Index Page Component
 * 
 * Redirects authenticated users to dashboard, otherwise shows a simple landing.
 * This page serves as the entry point for the application.
 */

import { Navigate } from 'react-router-dom';
import { useAuth } from '@/hooks/useAuth';
import { Button } from '@/components/ui/button';
import { Loader2, ArrowRight } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import viralnowLogo from '@/assets/viralnow-logo.png';

export default function Index() {
  const { user, loading } = useAuth();
  const navigate = useNavigate();

  // Loading state
  if (loading) {
    return (
      <div className="min-h-dvh flex flex-col items-center justify-center bg-background gap-3">
        <img src={viralnowLogo} alt="ViralNow" className="h-12 w-auto object-contain animate-pulse" />
        <Loader2 className="h-5 w-5 animate-spin text-primary" />
      </div>
    );
  }

  // Redirect authenticated users to dashboard
  if (user) {
    return <Navigate to="/dashboard" replace />;
  }

  // Landing page for unauthenticated users
  return (
    <div className="min-h-dvh bg-background flex flex-col safe-top safe-bottom relative overflow-hidden">
      {/* Decorative orb - matches Dashboard styling */}
      <div className="absolute -top-32 -right-32 w-96 h-96 bg-gradient-to-br from-primary/15 to-accent-vibrant/10 rounded-full blur-3xl pointer-events-none" />
      <div className="absolute bottom-0 -left-32 w-80 h-80 bg-gradient-to-tr from-accent-vibrant/8 to-primary/5 rounded-full blur-3xl pointer-events-none" />
      
      {/* Header */}
      <header className="relative container-mobile h-14 flex items-center justify-between">
        <img 
          src={viralnowLogo} 
          alt="ViralNow" 
          className="h-[18px] w-auto object-contain flex-shrink-0 -translate-y-[3.5px]"
        />
        <Button 
          variant="ghost" 
          size="sm"
          onClick={() => navigate('/auth')}
          className="h-9 font-medium hover:bg-primary/10 hover:text-primary transition-colors"
        >
          Sign In
        </Button>
      </header>

      {/* Hero Section */}
      <main className="relative flex-1 flex items-center justify-center container-mobile py-8">
        <div className="text-center max-w-lg mx-auto animate-fade-in-up">
          {/* Logo */}
          <img src={viralnowLogo} alt="ViralNow" className="h-14 w-auto object-contain mx-auto mb-4" />
          
          {/* Headline */}
          <h1 className="text-3xl sm:text-4xl font-bold tracking-tight mb-3">
            AI-Powered Video Editing
          </h1>
          
          {/* Subheadline */}
          <p className="text-muted-foreground text-base sm:text-lg mb-8 max-w-md mx-auto">
            Upload clips, let AI analyze and generate edit plans, then render viral-ready videos in minutes.
          </p>
          
          {/* CTA */}
          <Button 
            size="lg" 
            onClick={() => navigate('/auth')}
            className="h-12 px-8 text-base font-semibold gradient-vibrant animate-gradient text-white shadow-glow hover:shadow-glow-lg hover:scale-[1.02] active:scale-[0.98] transition-all duration-200 btn-glow"
          >
            Get Started
            <ArrowRight className="h-4 w-4 ml-2" />
          </Button>
        </div>
      </main>

      {/* Footer */}
      <footer className="container-mobile py-4 text-center">
        <p className="text-xs text-muted-foreground">
          © 2024 ViralNow. All rights reserved.
        </p>
      </footer>
    </div>
  );
}
