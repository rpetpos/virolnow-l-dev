import { ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { ArrowLeft } from "lucide-react";
import { Button } from "@/components/ui/button";
import { NotificationCenter } from "@/components/NotificationCenter";
import viralnowLogo from "@/assets/viralnow-logo.png";

interface PageHeaderProps {
  /** Title displayed next to the logo */
  title?: string;
  /** Optional badge text (e.g., "SUPER ADMIN") - displayed after title with divider */
  badge?: string;
  /** Custom logo element - defaults to ViralNow logo */
  logo?: ReactNode;
  /** Show back button - navigates to this path when clicked */
  backTo?: string;
  /** Hide the notification center */
  hideNotifications?: boolean;
  /** Additional action buttons rendered after notifications */
  actions?: ReactNode;
  /** Additional elements rendered in the right section before notifications */
  rightContent?: ReactNode;
}

/**
 * Unified page header component with consistent styling across the app.
 * 
 * Features:
 * - Optional back button with consistent styling
 * - Logo + title with optical alignment
 * - Optional role/status badge
 * - Notification center
 * - Customizable action buttons
 */
export function PageHeader({
  title,
  badge,
  logo,
  backTo,
  hideNotifications = false,
  actions,
  rightContent,
}: PageHeaderProps) {
  const navigate = useNavigate();

  return (
    <header className="sticky top-0 z-40 border-b border-border/30 bg-background/80 backdrop-blur-xl safe-top">
      <div className="container-mobile h-14 flex items-center gap-3">
        {/* Back button */}
        {backTo && (
          <Button
            variant="ghost"
            size="icon"
            onClick={() => navigate(backTo)}
            className="h-9 w-9 flex-shrink-0 rounded-lg touch-manipulation text-muted-foreground hover:text-foreground hover:bg-muted/50 transition-colors"
          >
            <ArrowLeft className="h-[18px] w-[18px]" />
          </Button>
        )}

        {/* Logo + Title group */}
        <div className="flex items-center gap-3 min-w-0 flex-1">
          {/* Logo */}
          {logo || (
            <img
              src={viralnowLogo}
              alt="ViralNow"
              className="h-[18px] w-auto object-contain flex-shrink-0 -translate-y-[3.5px]"
            />
          )}

          {/* Title + Badge */}
          {title && (
            <div className="flex items-center gap-2.5 -translate-y-[1px]">
              <h1 className="text-base font-semibold tracking-tight text-foreground truncate">
                {title}
              </h1>
              {badge && (
                <>
                  <div className="h-3.5 w-px bg-border/60" />
                  <span className="text-[11px] font-medium uppercase tracking-wider text-primary/80 translate-y-[0.5px]">
                    {badge}
                  </span>
                </>
              )}
            </div>
          )}
        </div>

        {/* Right section */}
        <div className="flex items-center gap-0.5">
          {rightContent}
          {!hideNotifications && <NotificationCenter />}
          {actions}
        </div>
      </div>
    </header>
  );
}
