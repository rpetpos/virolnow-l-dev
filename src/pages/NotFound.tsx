/**
 * @fileoverview 404 Not Found Page
 * 
 * Displays a user-friendly error page when users navigate to non-existent routes.
 * Mobile-optimized with consistent design language.
 */

import { useLocation, useNavigate } from "react-router-dom";
import { useEffect } from "react";
import { Button } from "@/components/ui/button";
import { Home, AlertCircle } from "lucide-react";

export default function NotFound() {
  const location = useLocation();
  const navigate = useNavigate();

  useEffect(() => {
    console.error("404 Error: User attempted to access non-existent route:", location.pathname);
  }, [location.pathname]);

  return (
    <div className="min-h-dvh flex flex-col items-center justify-center bg-background px-4 safe-top safe-bottom relative overflow-hidden">
      {/* Decorative orb - matches Dashboard styling */}
      <div className="absolute -top-32 -right-32 w-96 h-96 bg-gradient-to-br from-primary/15 to-accent-vibrant/10 rounded-full blur-3xl pointer-events-none" />
      
      <div className="text-center max-w-sm mx-auto animate-fade-in-up relative">
        {/* Icon */}
        <div className="h-16 w-16 rounded-2xl bg-destructive/10 flex items-center justify-center mx-auto mb-6">
          <AlertCircle className="h-8 w-8 text-destructive" />
        </div>
        
        {/* Error Code */}
        <h1 className="text-6xl font-bold text-foreground mb-2">404</h1>
        
        {/* Message */}
        <p className="text-lg text-muted-foreground mb-8">
          Page not found
        </p>
        
        {/* Action */}
        <Button 
          size="lg" 
          onClick={() => navigate('/')}
          className="w-full sm:w-auto h-11 font-semibold gradient-vibrant animate-gradient text-white shadow-glow hover:shadow-glow-lg hover:scale-[1.02] active:scale-[0.98] transition-all duration-200 btn-glow"
        >
          <Home className="h-4 w-4" />
          <span className="ml-2">Go Home</span>
        </Button>
      </div>
    </div>
  );
}
