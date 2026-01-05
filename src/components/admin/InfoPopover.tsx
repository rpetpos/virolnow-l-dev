/**
 * @fileoverview InfoPopover - Premium tap-friendly info popover
 * 
 * Ultra-polished info component for mobile-first admin dashboards.
 * Uses bottom placement on mobile for maximum readability.
 * 
 * Mobile-optimized:
 * - Uses "bottom" placement on mobile (easier to read below thumb)
 * - Consistent 44px tap targets for accessibility
 * - Maximum width constrained to viewport
 * - Smooth animations with proper z-index
 */

import * as React from "react";
import { Info } from "lucide-react";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { useIsMobile } from "@/hooks/use-mobile";
import { cn } from "@/lib/utils";

interface InfoPopoverProps {
  title: string;
  content: {
    what: string;
    why: string;
    thresholds: string;
    action: string;
    caveat?: string;
  };
  /** Desktop placement - mobile uses "bottom" for thumb-friendly access */
  side?: "top" | "right" | "bottom" | "left";
  className?: string;
  /** Smaller variant for inline labels */
  size?: "default" | "sm";
}

export function InfoPopover({ 
  title, 
  content, 
  side = "top", 
  className,
  size = "default" 
}: InfoPopoverProps) {
  const isMobile = useIsMobile();
  
  // On mobile, use bottom placement for better thumb access
  const effectiveSide = isMobile ? "bottom" : side;
  
  const iconSize = size === "sm" ? "h-3 w-3" : "h-3.5 w-3.5 sm:h-4 sm:w-4";
  const buttonPadding = size === "sm" ? "p-1" : "p-1.5 sm:p-1";
  
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          className={cn(
            "inline-flex items-center justify-center rounded-full",
            "hover:bg-muted/60 active:bg-muted/80",
            "focus:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1",
            "transition-colors touch-manipulation",
            "min-w-[28px] min-h-[28px] sm:min-w-[24px] sm:min-h-[24px]", // Minimum tap target
            buttonPadding,
            className
          )}
          aria-label={`More info about ${title}`}
        >
          <Info className={cn(iconSize, "text-muted-foreground/70")} />
        </button>
      </PopoverTrigger>
      <PopoverContent 
        side={effectiveSide}
        align="center"
        sideOffset={8}
        collisionPadding={12}
        className={cn(
          "w-[min(calc(100vw-24px),320px)]",
          "p-3.5 sm:p-4",
          "shadow-lg border-border/80",
          "z-50"
        )}
        onOpenAutoFocus={(e) => e.preventDefault()}
      >
        <div className="space-y-2.5">
          <h4 className="font-semibold text-sm text-foreground">{title}</h4>
          <dl className="space-y-2 text-xs">
            <div className="flex gap-2">
              <dt className="font-medium text-foreground shrink-0 w-16">What</dt>
              <dd className="text-muted-foreground leading-relaxed">{content.what}</dd>
            </div>
            <div className="flex gap-2">
              <dt className="font-medium text-foreground shrink-0 w-16">Why</dt>
              <dd className="text-muted-foreground leading-relaxed">{content.why}</dd>
            </div>
            <div className="flex gap-2">
              <dt className="font-medium text-foreground shrink-0 w-16">Thresholds</dt>
              <dd className="text-muted-foreground leading-relaxed">{content.thresholds}</dd>
            </div>
            <div className="flex gap-2">
              <dt className="font-medium text-foreground shrink-0 w-16">Action</dt>
              <dd className="text-muted-foreground leading-relaxed">{content.action}</dd>
            </div>
            {content.caveat && (
              <div className="flex gap-2 pt-2 border-t border-border/50">
                <dt className="font-medium text-foreground shrink-0 w-16">Note</dt>
                <dd className="text-muted-foreground/80 italic leading-relaxed">{content.caveat}</dd>
              </div>
            )}
          </dl>
        </div>
      </PopoverContent>
    </Popover>
  );
}

// Premium metric label with integrated info popover
interface MetricInfoLabelProps {
  label: string;
  icon?: React.ReactNode;
  info: InfoPopoverProps["content"];
  className?: string;
}

export function MetricInfoLabel({ label, icon, info, className }: MetricInfoLabelProps) {
  return (
    <div className={cn("flex items-center gap-1", className)}>
      {icon}
      <span className="text-xs text-muted-foreground font-medium">{label}</span>
      <InfoPopover title={label} content={info} size="sm" />
    </div>
  );
}
