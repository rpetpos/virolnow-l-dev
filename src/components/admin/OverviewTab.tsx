/**
 * @fileoverview Admin Overview Tab
 * 
 * Shows platform health metrics and recent activity.
 */

import { useEffect, useState, useCallback } from "react";
import { useAdminApi } from "@/hooks/useAdminApi";
import { Video, Film, Clock, AlertTriangle, CheckCircle2, Activity } from "lucide-react";
import { LoadingScreen } from "@/components/LoadingScreen";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { formatDistanceToNow } from "date-fns";

interface OverviewData {
  clips: {
    pending: number;
    analyzing: number;
    analyzed: number;
    failed: number;
    total: number;
  };
  renders: {
    pending: number;
    processing: number;
    ready: number;
    failed: number;
    total: number;
  };
}

interface TelemetryEvent {
  id: string;
  created_at: string;
  event_type: string;
  event_name: string;
  event_data: Record<string, unknown> | null;
  severity: string | null;
  error_message: string | null;
}

interface PerformanceMetrics {
  analyzeP50: number | null;
  analyzeP95: number | null;
  composeP50: number | null;
  composeP95: number | null;
}

function StatCard({ 
  title, 
  value, 
  subtitle, 
  icon: Icon, 
  variant = "default" 
}: { 
  title: string; 
  value: string | number; 
  subtitle?: string; 
  icon: React.ComponentType<{ className?: string }>;
  variant?: "default" | "success" | "warning" | "danger";
}) {
  const variantClasses = {
    default: "text-primary",
    success: "text-green-500",
    warning: "text-yellow-500",
    danger: "text-red-500",
  };

  return (
    <Card className="overflow-hidden">
      <CardHeader className="flex flex-row items-center justify-between pb-1.5 sm:pb-2 p-3 sm:p-4">
        <CardTitle className="text-xs sm:text-sm font-medium text-muted-foreground">{title}</CardTitle>
        <Icon className={`h-3.5 w-3.5 sm:h-4 sm:w-4 ${variantClasses[variant]}`} />
      </CardHeader>
      <CardContent className="p-3 sm:p-4 pt-0">
        <div className="text-xl sm:text-2xl font-bold tabular-nums">{value}</div>
        {subtitle && <p className="text-[10px] sm:text-xs text-muted-foreground mt-0.5 sm:mt-1">{subtitle}</p>}
      </CardContent>
    </Card>
  );
}

function calculatePercentiles(values: number[]): { p50: number | null; p95: number | null } {
  if (values.length === 0) return { p50: null, p95: null };
  const sorted = [...values].sort((a, b) => a - b);
  const p50Index = Math.floor(sorted.length * 0.5);
  const p95Index = Math.floor(sorted.length * 0.95);
  return {
    p50: sorted[p50Index] ?? null,
    p95: sorted[p95Index] ?? null,
  };
}

export function OverviewTab() {
  const { call } = useAdminApi();
  const [loading, setLoading] = useState(true);
  const [overview, setOverview] = useState<OverviewData | null>(null);
  const [telemetry, setTelemetry] = useState<TelemetryEvent[]>([]);
  const [metrics, setMetrics] = useState<PerformanceMetrics>({ analyzeP50: null, analyzeP95: null, composeP50: null, composeP95: null });
  const [error, setError] = useState<string | null>(null);

  const fetchData = useCallback(async () => {
    setLoading(true);
    setError(null);

    const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();

    const [overviewRes, telemetryRes] = await Promise.all([
      call<OverviewData>("get_overview"),
      call<{ telemetry: TelemetryEvent[] }>("get_telemetry", { limit: 50, since }),
    ]);

    if (overviewRes.error) {
      setError(overviewRes.error);
    } else if (overviewRes.data) {
      setOverview(overviewRes.data);
    }

    if (telemetryRes.data?.telemetry) {
      setTelemetry(telemetryRes.data.telemetry);

      // Calculate p50/p95 for analyze and compose tasks
      const analyzeDurations: number[] = [];
      const composeDurations: number[] = [];

      for (const evt of telemetryRes.data.telemetry) {
        const duration = (evt.event_data as { duration_ms?: number } | null)?.duration_ms;
        if (typeof duration === "number") {
          if (evt.event_name?.toLowerCase().includes("analyze")) {
            analyzeDurations.push(duration);
          } else if (evt.event_name?.toLowerCase().includes("compose") || evt.event_name?.toLowerCase().includes("render")) {
            composeDurations.push(duration);
          }
        }
      }

      const analyzePerc = calculatePercentiles(analyzeDurations);
      const composePerc = calculatePercentiles(composeDurations);

      setMetrics({
        analyzeP50: analyzePerc.p50,
        analyzeP95: analyzePerc.p95,
        composeP50: composePerc.p50,
        composeP95: composePerc.p95,
      });
    }

    setLoading(false);
  }, [call]);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  if (loading) {
    return <LoadingScreen showLogo={false} fullPage={false} />;
  }

  if (error) {
    return (
      <Card className="border-destructive/50">
        <CardContent className="pt-6">
          <div className="flex items-center gap-2 text-destructive">
            <AlertTriangle className="h-5 w-5" />
            <span>Failed to load overview: {error}</span>
          </div>
        </CardContent>
      </Card>
    );
  }

  const formatMs = (ms: number | null) => {
    if (ms === null) return "—";
    if (ms < 1000) return `${Math.round(ms)}ms`;
    return `${(ms / 1000).toFixed(1)}s`;
  };

  return (
    <div className="space-y-4 sm:space-y-6">
      {/* Health Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2 sm:gap-4">
        <StatCard
          title="Clips Pending"
          value={overview?.clips.pending ?? 0}
          icon={Video}
          variant={overview?.clips.pending ? "warning" : "default"}
        />
        <StatCard
          title="Clips Analyzing"
          value={overview?.clips.analyzing ?? 0}
          icon={Activity}
          variant="default"
        />
        <StatCard
          title="Clips Analyzed"
          value={overview?.clips.analyzed ?? 0}
          icon={CheckCircle2}
          variant="success"
        />
        <StatCard
          title="Renders Pending"
          value={overview?.renders.pending ?? 0}
          icon={Film}
          variant={overview?.renders.pending ? "warning" : "default"}
        />
        <StatCard
          title="Renders Ready"
          value={overview?.renders.ready ?? 0}
          icon={CheckCircle2}
          variant="success"
        />
        <StatCard
          title="Failed"
          value={(overview?.clips.failed ?? 0) + (overview?.renders.failed ?? 0)}
          subtitle="Clips + Renders"
          icon={AlertTriangle}
          variant={(overview?.clips.failed ?? 0) + (overview?.renders.failed ?? 0) > 0 ? "danger" : "default"}
        />
      </div>

      {/* Performance Metrics */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 sm:gap-4">
        <StatCard
          title="Analyze p50"
          value={formatMs(metrics.analyzeP50)}
          subtitle="Last 24h"
          icon={Clock}
        />
        <StatCard
          title="Analyze p95"
          value={formatMs(metrics.analyzeP95)}
          subtitle="Last 24h"
          icon={Clock}
        />
        <StatCard
          title="Compose p50"
          value={formatMs(metrics.composeP50)}
          subtitle="Last 24h"
          icon={Clock}
        />
        <StatCard
          title="Compose p95"
          value={formatMs(metrics.composeP95)}
          subtitle="Last 24h"
          icon={Clock}
        />
      </div>

      {/* Recent Activity */}
      <Card>
        <CardHeader className="pb-2 sm:pb-3">
          <CardTitle className="text-base sm:text-lg">Recent Activity</CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          {telemetry.length === 0 ? (
            <div className="p-4 sm:p-6 text-center text-muted-foreground text-sm">
              No telemetry events in the last 24 hours
            </div>
          ) : (
            <>
              {/* Mobile: Cards */}
              <div className="sm:hidden p-3 space-y-2">
                {telemetry.slice(0, 10).map((evt) => {
                  const duration = (evt.event_data as { duration_ms?: number } | null)?.duration_ms;
                  const success = (evt.event_data as { success?: boolean } | null)?.success;
                  const hasError = evt.error_message || evt.severity === "error" || success === false;

                  return (
                    <div key={evt.id} className="p-2.5 rounded-lg bg-muted/30">
                      <div className="flex items-center justify-between gap-2 mb-1">
                        <Badge variant="outline" className="text-[10px]">{evt.event_type}</Badge>
                        {hasError ? (
                          <Badge variant="destructive" className="text-[10px]">Failed</Badge>
                        ) : (
                          <Badge variant="secondary" className="text-[10px]">OK</Badge>
                        )}
                      </div>
                      <div className="font-medium text-xs">{evt.event_name}</div>
                      <div className="flex justify-between text-[10px] text-muted-foreground mt-1">
                        <span>{formatDistanceToNow(new Date(evt.created_at), { addSuffix: true })}</span>
                        <span>{typeof duration === "number" ? formatMs(duration) : "—"}</span>
                      </div>
                    </div>
                  );
                })}
              </div>
              {/* Desktop: Table */}
              <div className="hidden sm:block overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead className="text-xs">Time</TableHead>
                      <TableHead className="text-xs">Type</TableHead>
                      <TableHead className="text-xs">Event</TableHead>
                      <TableHead className="text-xs">Status</TableHead>
                      <TableHead className="text-xs">Duration</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {telemetry.slice(0, 50).map((evt) => {
                      const duration = (evt.event_data as { duration_ms?: number } | null)?.duration_ms;
                      const success = (evt.event_data as { success?: boolean } | null)?.success;
                      const hasError = evt.error_message || evt.severity === "error" || success === false;

                      return (
                        <TableRow key={evt.id}>
                          <TableCell className="text-muted-foreground text-xs whitespace-nowrap">
                            {formatDistanceToNow(new Date(evt.created_at), { addSuffix: true })}
                          </TableCell>
                          <TableCell>
                            <Badge variant="outline" className="text-xs">
                              {evt.event_type}
                            </Badge>
                          </TableCell>
                          <TableCell className="font-medium text-sm">{evt.event_name}</TableCell>
                          <TableCell>
                            {hasError ? (
                              <Badge variant="destructive" className="text-xs">Failed</Badge>
                            ) : (
                              <Badge variant="secondary" className="text-xs">OK</Badge>
                            )}
                          </TableCell>
                          <TableCell className="text-muted-foreground text-sm">
                            {typeof duration === "number" ? formatMs(duration) : "—"}
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </div>
            </>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
