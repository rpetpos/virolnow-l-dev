/**
 * WarmupMetricsCard - Displays warm-up success rates and cold start metrics
 * Used in the Admin Telemetry Tab
 */

import { cn } from "@/lib/utils";

interface WarmupMetricCardProps {
  label: string;
  value: number | null | undefined;
  format?: 'percent' | 'number' | 'ms';
  unit?: string;
  thresholds?: { warn: number; critical: number };
  subtitle?: string;
  inverted?: boolean; // If true, lower is worse (e.g., success rate)
}

export function WarmupMetricCard({
  label,
  value,
  format = 'number',
  unit,
  thresholds,
  subtitle,
  inverted = false,
}: WarmupMetricCardProps) {
  const displayValue = value === null || value === undefined ? '—' : 
    format === 'percent' ? `${Math.round(value)}%` :
    format === 'ms' ? `${Math.round(value)}` :
    value.toLocaleString();

  // Determine status color based on thresholds
  let statusColor = 'text-foreground';
  if (thresholds && value !== null && value !== undefined) {
    if (inverted) {
      // For inverted metrics (like success rate), lower is worse
      if (value < thresholds.critical) {
        statusColor = 'text-red-600 dark:text-red-400';
      } else if (value < thresholds.warn) {
        statusColor = 'text-yellow-600 dark:text-yellow-400';
      } else {
        statusColor = 'text-green-600 dark:text-green-400';
      }
    } else {
      // For normal metrics (like response time), higher is worse
      if (value >= thresholds.critical) {
        statusColor = 'text-red-600 dark:text-red-400';
      } else if (value >= thresholds.warn) {
        statusColor = 'text-yellow-600 dark:text-yellow-400';
      } else {
        statusColor = 'text-green-600 dark:text-green-400';
      }
    }
  }

  return (
    <div className="bg-muted/30 rounded-lg p-3 space-y-1">
      <p className="text-xs text-muted-foreground truncate">{label}</p>
      <div className="flex items-baseline gap-1">
        <p className={cn("text-lg font-semibold tabular-nums", statusColor)}>
          {displayValue}
        </p>
        {unit && value !== null && value !== undefined && (
          <span className="text-xs text-muted-foreground">{unit}</span>
        )}
      </div>
      {subtitle && (
        <p className="text-[10px] text-muted-foreground truncate">{subtitle}</p>
      )}
    </div>
  );
}