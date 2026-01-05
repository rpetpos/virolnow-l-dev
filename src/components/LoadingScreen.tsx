import viralNowLogo from "@/assets/viralnow-logo.png";

interface LoadingScreenProps {
  /** Optional message (not displayed in minimal design, kept for API compatibility) */
  message?: string;
  /** Whether to show the logo (default: true for full-page, false for inline) */
  showLogo?: boolean;
  /** Size variant */
  size?: "sm" | "md" | "lg";
  /** Full page mode with min-height */
  fullPage?: boolean;
}

/**
 * Universal minimal loading component
 * 
 * Use cases:
 * - fullPage + showLogo: Page-level loading (auth, admin, etc.)
 * - inline (no fullPage): Section/component loading
 */
export function LoadingScreen({ 
  showLogo = true, 
  size = "md",
  fullPage = true 
}: LoadingScreenProps) {
  const dotSize = {
    sm: "h-1 w-1",
    md: "h-1 w-1",
    lg: "h-1.5 w-1.5",
  }[size];
  
  const logoSize = {
    sm: "h-6",
    md: "h-8",
    lg: "h-10",
  }[size];
  
  const gap = {
    sm: "mt-5",
    md: "mt-8",
    lg: "mt-10",
  }[size];

  const content = (
    <>
      {showLogo && (
        <div className="animate-fade-in">
          <img
            src={viralNowLogo}
            alt="ViralNow"
            className={`${logoSize} w-auto object-contain opacity-80`}
          />
        </div>
      )}
      
      <div className={`flex gap-1.5 animate-fade-in ${showLogo ? gap : ''}`} style={{ animationDelay: '100ms' }}>
        <span className={`${dotSize} rounded-full bg-foreground/30 animate-pulse`} style={{ animationDelay: '0ms' }} />
        <span className={`${dotSize} rounded-full bg-foreground/30 animate-pulse`} style={{ animationDelay: '150ms' }} />
        <span className={`${dotSize} rounded-full bg-foreground/30 animate-pulse`} style={{ animationDelay: '300ms' }} />
      </div>
    </>
  );

  if (fullPage) {
    return (
      <div className="min-h-dvh bg-background flex flex-col items-center justify-center">
        {content}
      </div>
    );
  }

  return (
    <div className="flex flex-col items-center justify-center py-12">
      {content}
    </div>
  );
}

/** @deprecated Use LoadingScreen instead */
export const AdminLoadingScreen = LoadingScreen;
