/**
 * @fileoverview Scaling Advisor Card
 * 
 * Displays infrastructure scaling advisor severity and recommendations.
 * Part of the Phase 2 Enterprise Monitoring system.
 */

import { AlertTriangle, CheckCircle2, AlertCircle, Server } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";

export interface ScalingRecommendation {
  id: string;
  title: string;
  why: string;
  when: string;
  severity: "info" | "warn" | "critical";
  hasCommands: boolean;
}

export interface AdvisorResult {
  severity: "healthy" | "degraded" | "critical";
  explanation: string;
  recommendations: ScalingRecommendation[];
}

interface ScalingAdvisorCardProps {
  advisor: AdvisorResult | null;
  isLoading?: boolean;
  onViewCommands?: () => void;
}

export function ScalingAdvisorCard({
  advisor,
  isLoading = false,
  onViewCommands,
}: ScalingAdvisorCardProps) {
  if (isLoading) {
    return (
      <div className="mt-4 p-4 rounded-xl border border-border/50 bg-muted/20 animate-pulse">
        <div className="flex items-center gap-3">
          <div className="h-10 w-10 rounded-lg bg-muted/50" />
          <div className="flex-1 space-y-2">
            <div className="h-4 w-32 bg-muted/50 rounded" />
            <div className="h-3 w-48 bg-muted/50 rounded" />
          </div>
        </div>
      </div>
    );
  }

  if (!advisor) {
    return (
      <div className="mt-4 p-4 rounded-xl border border-border/50 bg-muted/20">
        <div className="flex items-center gap-3 text-muted-foreground">
          <Server className="h-5 w-5" />
          <span className="text-sm">Infrastructure metrics unavailable</span>
        </div>
      </div>
    );
  }

  const config = {
    healthy: {
      icon: CheckCircle2,
      color: "text-green-500",
      bg: "bg-green-500/10",
      border: "border-green-500/30",
      badgeClass: "bg-green-500/10 text-green-600 border-0",
    },
    degraded: {
      icon: AlertCircle,
      color: "text-yellow-500",
      bg: "bg-yellow-500/10",
      border: "border-yellow-500/30",
      badgeClass: "bg-yellow-500/10 text-yellow-600 border-0",
    },
    critical: {
      icon: AlertTriangle,
      color: "text-destructive",
      bg: "bg-destructive/10",
      border: "border-destructive/30",
      badgeClass: "bg-destructive/10 text-destructive border-0",
    },
  };

  const { icon: StatusIcon, color, bg, border, badgeClass } = config[advisor.severity];

  const hasActionableRecommendations = advisor.recommendations.some((r) => r.hasCommands);

  return (
    <div className={cn("mt-4 p-4 rounded-xl border", border, bg)}>
      {/* Header */}
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-3 min-w-0 flex-1">
          <div className={cn("p-2 rounded-lg", bg)}>
            <StatusIcon className={cn("h-5 w-5", color)} />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-semibold text-sm sm:text-base">Scaling Advisor</span>
              <Badge className={badgeClass}>
                {advisor.severity.charAt(0).toUpperCase() + advisor.severity.slice(1)}
              </Badge>
            </div>
            <p className="text-xs sm:text-sm text-muted-foreground mt-0.5">
              {advisor.explanation}
            </p>
          </div>
        </div>
      </div>

      {/* Recommendations */}
      {advisor.recommendations.length > 0 && (
        <div className="mt-3 space-y-2">
          {advisor.recommendations.slice(0, 3).map((rec) => (
            <div
              key={rec.id}
              className={cn(
                "p-2.5 rounded-lg text-xs sm:text-sm",
                rec.severity === "critical" ? "bg-destructive/5" :
                rec.severity === "warn" ? "bg-yellow-500/5" : "bg-muted/30"
              )}
            >
              <div className="font-medium">{rec.title}</div>
              <div className="text-muted-foreground mt-0.5">{rec.why}</div>
            </div>
          ))}
        </div>
      )}

      {/* View Commands Button */}
      {hasActionableRecommendations && onViewCommands && (
        <button
          onClick={onViewCommands}
          className={cn(
            "mt-3 w-full py-2 px-3 rounded-lg text-xs sm:text-sm font-medium transition-colors",
            "bg-primary/10 hover:bg-primary/20 text-primary"
          )}
        >
          View Scaling Commands →
        </button>
      )}
    </div>
  );
}
