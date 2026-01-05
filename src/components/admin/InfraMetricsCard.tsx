/**
 * @fileoverview Infrastructure Metrics Card
 * 
 * Reusable metric card with threshold-based coloring for GCP infrastructure metrics.
 * Shows queue depth and task delay p99 from Cloud Monitoring.
 */

import { cn } from "@/lib/utils";
import { Loader2 } from "lucide-react";

interface InfraMetricsCardProps {
  label: string;
  value: number | null | undefined;
  unit?: string;
  thresholds?: {
    warn: number;
    critical: number;
  };
  isLoading?: boolean;
  subtitle?: string;
  unavailable?: boolean;
}

export function InfraMetricsCard({
  label,
  value,
  unit = "",
  thresholds,
  isLoading = false,
  subtitle,
  unavailable = false,
}: InfraMetricsCardProps) {
  // Determine color based on thresholds
  const getColor = () => {
    if (unavailable || value === null || value === undefined) {
      return "text-muted-foreground";
    }
    if (!thresholds) return "text-foreground";
    
    if (value >= thresholds.critical) return "text-destructive";
    if (value >= thresholds.warn) return "text-yellow-500";
    return "text-green-500";
  };

  // Format display value
  const displayValue = () => {
    if (isLoading) return <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />;
    if (unavailable) return "—";
    if (value === null || value === undefined) return "—";
    
    // Format based on unit
    if (unit === "s" && value >= 60) {
      const mins = Math.floor(value / 60);
      const secs = Math.round(value % 60);
      return secs > 0 ? `${mins}m ${secs}s` : `${mins}m`;
    }
    
    return `${Math.round(value)}${unit}`;
  };

  return (
    <div className="p-3 rounded-xl bg-muted/40 space-y-1">
      <div className="text-[10px] sm:text-xs font-medium text-muted-foreground uppercase tracking-wide">
        {label}
      </div>
      <div className={cn("text-xl sm:text-2xl font-bold tabular-nums tracking-tight", getColor())}>
        {displayValue()}
      </div>
      {subtitle && (
        <div className="text-[10px] sm:text-xs text-muted-foreground/80 leading-snug truncate">
          {subtitle}
        </div>
      )}
    </div>
  );
}
