/**
 * @fileoverview Admin Telemetry Tab - Streamlined for Maximum Impact
 * 
 * Built around 4 Super Admin questions:
 * 1. Is the system healthy right now? (System Status Hero)
 * 2. Do I need to take action right now? (Required Actions)
 * 3. Are users getting results? (User Experience - DB-truth)
 * 4. Are we wasting money? (Cost & Waste - DB-truth)
 * 
 * Zero redundancy. All metrics from database-truth.
 */

import { useEffect, useState, useCallback, useMemo, useRef } from "react";
import { useAdminApi } from "@/hooks/useAdminApi";
import { useInfraMetrics } from "@/hooks/useInfraMetrics";
import { useWarmupMetrics } from "@/hooks/useWarmupMetrics";
import { 
  Loader2, AlertTriangle, Activity, XCircle, 
  TrendingUp, TrendingDown, Minus, Clock, Zap, Ban, 
  CheckCircle2, ChevronDown, ChevronRight, AlertCircle,
  CircleDot, RefreshCw, BrainCircuit, Server, Flame
} from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { formatDistanceToNow } from "date-fns";

// Tap-friendly components
import { InfoPopover, MetricInfoLabel } from "./InfoPopover";
import { StuckJobsSheet } from "./StuckJobsSheet";
import { ErrorPatternsSheet } from "./ErrorPatternsSheet";
import { QueueHealthSheet } from "./QueueHealthSheet";
import { OrphanedUploadsSheet } from "./OrphanedUploadsSheet";
import { TelemetryGapsSheet } from "./TelemetryGapsSheet";
import { HallucinationFlagsSheet } from "./HallucinationFlagsSheet";
import { DuplicatePlansSheet } from "./DuplicatePlansSheet";
import { InfraMetricsCard } from "./InfraMetricsCard";
import { ScalingAdvisorCard } from "./ScalingAdvisorCard";
import { ScalingCommandsSheet, type ScalingCommand } from "./ScalingCommandsSheet";
import { WarmupMetricCard } from "./WarmupMetricsCard";
import { WarmupDetailsSheet } from "./WarmupDetailsSheet";
import { DeploymentStatusCard } from "./DeploymentStatusCard";
import { SubtitlePerformanceCard } from "./SubtitlePerformanceCard";

// ============================================================================
// TYPES
// ============================================================================

interface TelemetryEvent {
  id: string;
  created_at: string;
  event_type: string;
  event_name: string;
  event_data: Record<string, unknown> | null;
  severity: string | null;
  error_message: string | null;
  terminal_key: string | null;
}

interface ErrorPattern {
  message: string;
  count: number;
  stage: string;
  lastSeen: Date;
  affectedIds: string[];
}

type SystemStatus = 'healthy' | 'degraded' | 'critical';

// ============================================================================
// TOOLTIP CONTENT SPECS (finalized copy)
// ============================================================================

const TOOLTIP_CONTENT = {
  systemStatus: {
    what: "Combined health score based on stuck jobs, error rate, and queue age.",
    why: "Tells you at a glance if the system needs attention.",
    thresholds: "Green = healthy, Yellow = watch (1+ stuck OR >5% errors OR >20m wait), Red = act now.",
    action: "If degraded or critical, check the Required Actions section below.",
  },
  activeJobs: {
    what: "Jobs currently being processed (clips + renders).",
    why: "Shows current system load and processing capacity usage.",
    thresholds: "0-20 is typical during peak hours. Higher isn't bad if queue stays short.",
    action: "If high but queue is growing, workers may be at capacity.",
  },
  queueDepth: {
    what: "Jobs ready to start: clips in pending/queued + fresh uploads (< 1 hour old).",
    why: "Shows work waiting to be processed. Excludes orphaned uploads (1+ hour old).",
    thresholds: "0-10 is normal. Higher values may indicate processing backup.",
    action: "If high, check worker capacity or processing bottlenecks.",
  },
  stuck: {
    what: "Jobs that started 15+ minutes ago with no terminal event AND stale heartbeat.",
    why: "Stuck jobs waste resources and block users. Needs manual investigation.",
    thresholds: "0 is good, 1-2 is watch, 3+ is critical.",
    action: "Click View to see stuck jobs. May need Cloud Run restart or DB status reset.",
    caveat: "Validated against DB status, not just telemetry.",
  },
  oldestPending: {
    what: "How long the oldest queued job has been waiting.",
    why: "Long waits hurt user experience. Indicates queue backup.",
    thresholds: "Good: <20m, Watch: 20-45m, Act: >45m.",
    action: "If high, check for stuck jobs blocking the queue or scale workers.",
  },
  orphanedUploads: {
    what: "Clips in 'uploaded' status for over 1 hour that never started analysis.",
    why: "Orphaned uploads indicate failed dispatch or lost jobs. Users are waiting.",
    thresholds: "0 is good. Any orphaned uploads need investigation.",
    action: "Check Cloud Run dispatcher logs and queue health. May need manual re-queue.",
  },
  successRate: {
    what: "Percentage of completed jobs that succeeded (excludes cancellations from denominator).",
    why: "Direct measure of whether users are getting results.",
    thresholds: "Good: ≥95%, Watch: 85-95%, Act: <85%.",
    action: "If low, check Error Patterns and review recent code changes.",
    caveat: "Shows '—' if no completed jobs to measure.",
  },
  retryRate: {
    what: "Percentage of jobs that required automatic retries.",
    why: "High retry rate indicates intermittent failures and wasted compute.",
    thresholds: "Good: ≤5%, Watch: 5-15%, Act: >15%.",
    action: "Check for transient errors (timeouts, rate limits) in logs.",
    caveat: "Requires 'attempt' field in telemetry.",
  },
  userCancellations: {
    what: "Count of jobs cancelled by users before completion.",
    why: "User choice, not system failure. High numbers might indicate long waits.",
    thresholds: "No threshold—this is informational.",
    action: "If suddenly high, check if wait times increased.",
  },
  medianWait: {
    what: "Median time from job start to completion.",
    why: "User-perceived performance. Affects satisfaction and cancellations.",
    thresholds: "Good: <5m for most jobs.",
    action: "If high, check for slow stages in Performance by Stage.",
    caveat: "Calculated from database timestamps.",
  },
  wastedCompute: {
    what: "Processing time spent on jobs that failed or were cancelled.",
    why: "Direct cost with no user value. Higher waste = more money burned.",
    thresholds: "Good: <10% of total, Watch: 10-20%, Act: >20%.",
    action: "Focus on reducing failure rate to cut waste.",
    caveat: "Calculated from database timestamps (updated_at - created_at).",
  },
  efficiency: {
    what: "Percentage of compute time that produced successful results.",
    why: "Higher efficiency = more value per dollar spent on infrastructure.",
    thresholds: "Good: ≥90%, Watch: 80-90%, Act: <80%.",
    action: "Reduce failures and retries to improve efficiency.",
    caveat: "Shows '—' if no completed jobs to measure.",
  },
  timing: {
    what: "P50 = median processing time, P95 = 95th percentile (slowest 5%).",
    why: "P95 shows worst-case user experience. Large gap between P50/P95 means inconsistent performance.",
    thresholds: "Compare P95 to P50. If P95 > 3x P50, investigate outliers.",
    action: "Optimize stages with highest P95 values for better consistency.",
  },
};

// ============================================================================
// MAIN COMPONENT
// ============================================================================

// DB-truth Live Health metrics (single source of truth for Active/Queue/Stuck)
interface LiveHealth {
  as_of: string;
  active_clips: number;
  active_renders: number;
  queued_clips: number;
  queued_renders: number;
  queued_total: number;
  oldest_pending_minutes: number | null;
  stuck_clips: number;
  stuck_renders: number;
  stuck_total: number;
  orphaned_uploads: number | null; // null when include_orphans=false
}

// DATABASE-TRUTH User Experience metrics with timing and cost
interface DbUserExperience {
  clips: { total: number; analyzed: number; failed: number; in_progress: number; retried: number };
  renders: { total: number; ready: number; failed: number; cancelled: number; in_progress: number };
  summary: {
    total_completed: number;
    total_success: number;
    total_failed: number;
    total_cancelled: number;
    total_in_progress: number;
    success_rate: number | null;
    failure_rate: number | null;
    retry_rate: number | null;
    retried_count: number;
    median_processing_ms: number | null;
  };
  timing: {
    analysis_p50_ms: number | null;
    analysis_p95_ms: number | null;
    render_p50_ms: number | null;
    render_p95_ms: number | null;
  };
  cost: {
    wasted_compute_ms: number;
    total_compute_ms: number;
    efficiency_percent: number | null;
    has_data: boolean;
  };
  time_range_hours: number;
  as_of: string;
  data_source: 'database';
}

export function TelemetryTab() {
  const { call } = useAdminApi();
  const [loading, setLoading] = useState(true);
  const [telemetry, setTelemetry] = useState<TelemetryEvent[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [diagnosticsOpen, setDiagnosticsOpen] = useState(false);
  
  // DB-truth Live Health state (source of truth for Active/Queue/Stuck)
  const [liveHealth, setLiveHealth] = useState<LiveHealth | null>(null);
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const pollingIntervalRef = useRef<NodeJS.Timeout | null>(null);
  
  // Sheet states
  const [stuckSheetOpen, setStuckSheetOpen] = useState(false);
  const [errorPatternsSheetOpen, setErrorPatternsSheetOpen] = useState(false);
  const [queueHealthSheetOpen, setQueueHealthSheetOpen] = useState(false);
  const [orphanedSheetOpen, setOrphanedSheetOpen] = useState(false);
  const [telemetryGapsSheetOpen, setTelemetryGapsSheetOpen] = useState(false);
  const [hallucinationSheetOpen, setHallucinationSheetOpen] = useState(false);
  const [duplicatePlansSheetOpen, setDuplicatePlansSheetOpen] = useState(false);
  const [scalingCommandsSheetOpen, setScalingCommandsSheetOpen] = useState(false);
  const [warmupSheetOpen, setWarmupSheetOpen] = useState(false);
  
  // Infrastructure metrics (GCP Cloud Monitoring)
  const { 
    data: infraMetrics, 
    isLoading: infraLoading, 
    error: infraError 
  } = useInfraMetrics(15000); // Poll every 15s, same as liveHealth
  
  // Warmup telemetry metrics
  const { 
    data: warmupMetrics, 
    isLoading: warmupLoading,
  } = useWarmupMetrics(30000); // Poll every 30s
  
  // Pipeline anomalies state
  const [anomalyCount, setAnomalyCount] = useState<number | null>(null);
  
  // Cached orphan count (persists between polls)
  const [cachedOrphanedUploads, setCachedOrphanedUploads] = useState<number | null>(null);

  // DATABASE-TRUTH User Experience metrics
  const [dbUserExperience, setDbUserExperience] = useState<DbUserExperience | null>(null);
  const [uxTimeRange, setUxTimeRange] = useState<24 | 168>(24); // 24h or 7d (168h)
  
  // Performance details expansion state
  const [perfDetailsOpen, setPerfDetailsOpen] = useState(false);

  // Fetch Live Health (DB-truth) - accepts includeOrphans param
  const fetchLiveHealth = useCallback(async (includeOrphans: boolean = false) => {
    const res = await call<LiveHealth>("get_live_health", { include_orphans: includeOrphans });
    if (res.data && !res.error) {
      setLiveHealth(res.data);
      setLastUpdated(new Date());
      // Cache orphan count when we get a real value
      if (res.data.orphaned_uploads !== null) {
        setCachedOrphanedUploads(res.data.orphaned_uploads);
      }
    }
  }, [call]);

  // Fetch telemetry (for error patterns only)
  const fetchTelemetry = useCallback(async () => {
    setLoading(true);
    setError(null);

    const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    const telemetryRes = await call<{ telemetry: TelemetryEvent[] }>("get_telemetry", { limit: 1000, since });

    if (telemetryRes.error) {
      setError(telemetryRes.error);
    } else if (telemetryRes.data?.telemetry) {
      setTelemetry(telemetryRes.data.telemetry);
    }

    setLoading(false);
  }, [call]);

  // Fetch DATABASE-TRUTH User Experience metrics
  const fetchUserExperience = useCallback(async (hours: number = 24) => {
    const res = await call<DbUserExperience>("get_user_experience_db", { hours });
    if (res.data && !res.error) {
      setDbUserExperience(res.data);
    }
  }, [call]);

  // Fetch pipeline anomalies (duplicate plans detection)
  const fetchAnomalies = useCallback(async () => {
    const res = await call<{ anomaly_count: number }>("get_pipeline_anomalies");
    if (res.data && !res.error) {
      setAnomalyCount(res.data.anomaly_count);
    }
  }, [call]);

  // Initial fetch
  useEffect(() => {
    fetchTelemetry();
    fetchLiveHealth(true); // include_orphans: true on initial load
    fetchUserExperience(uxTimeRange);
    fetchAnomalies(); // Check for duplicate plans on load
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fetchTelemetry, fetchLiveHealth, fetchUserExperience, fetchAnomalies]);
  
  // Handle time range changes separately (seamless switch, no full reload)
  useEffect(() => {
    fetchUserExperience(uxTimeRange);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [uxTimeRange]);

  // Polling for live health every 15 seconds, pause when hidden
  useEffect(() => {
    const startPolling = () => {
      if (pollingIntervalRef.current) clearInterval(pollingIntervalRef.current);
      // include_orphans: false for regular polling (fast path)
      pollingIntervalRef.current = setInterval(() => fetchLiveHealth(false), 15000);
    };
    
    const stopPolling = () => {
      if (pollingIntervalRef.current) {
        clearInterval(pollingIntervalRef.current);
        pollingIntervalRef.current = null;
      }
    };
    
    const handleVisibility = () => {
      if (document.hidden) {
        stopPolling();
      } else {
        // include_orphans: true when tab becomes visible
        fetchLiveHealth(true);
        startPolling();
      }
    };
    
    startPolling();
    document.addEventListener("visibilitychange", handleVisibility);
    
    return () => {
      stopPolling();
      document.removeEventListener("visibilitychange", handleVisibility);
    };
  }, [fetchLiveHealth]);

  // Manual refresh handler
  const handleManualRefresh = async () => {
    setRefreshing(true);
    await Promise.all([
      fetchLiveHealth(true),
      fetchUserExperience(uxTimeRange),
    ]);
    setRefreshing(false);
  };

  // ============================================================================
  // ERROR PATTERNS (grouped/deduped) - kept for diagnostics
  // ============================================================================

  const errorPatterns = useMemo((): ErrorPattern[] => {
    const patternMap = new Map<string, ErrorPattern>();
    
    for (const evt of telemetry) {
      if (!evt.error_message) continue;
      
      // Normalize error message (first 100 chars, trim whitespace)
      const normalizedMsg = evt.error_message.trim().slice(0, 100);
      const data = evt.event_data as { correlation_id?: string } | null;
      
      if (patternMap.has(normalizedMsg)) {
        const pattern = patternMap.get(normalizedMsg)!;
        pattern.count++;
        if (new Date(evt.created_at) > pattern.lastSeen) {
          pattern.lastSeen = new Date(evt.created_at);
        }
        if (data?.correlation_id && !pattern.affectedIds.includes(data.correlation_id)) {
          pattern.affectedIds.push(data.correlation_id);
        }
      } else {
        patternMap.set(normalizedMsg, {
          message: normalizedMsg,
          count: 1,
          stage: evt.event_type,
          lastSeen: new Date(evt.created_at),
          affectedIds: data?.correlation_id ? [data.correlation_id] : [],
        });
      }
    }
    
    return Array.from(patternMap.values())
      .sort((a, b) => b.count - a.count)
      .slice(0, 10);
  }, [telemetry]);

  // ============================================================================
  // SYSTEM STATUS DETERMINATION (uses DB-truth liveHealth + dbUserExperience)
  // ============================================================================

  const systemStatus = useMemo((): SystemStatus => {
    const totalStuck = liveHealth?.stuck_total ?? 0;
    const oldestPending = liveHealth?.oldest_pending_minutes ?? 0;
    const failureRate = dbUserExperience?.summary?.failure_rate ?? 0;
    
    // Critical: 3+ stuck OR >15% failure rate OR >45m oldest pending
    if (totalStuck >= 3 || failureRate > 15 || (liveHealth && oldestPending > 45)) {
      return 'critical';
    }
    
    // Degraded: 1-2 stuck OR 5-15% failure rate OR 20-45m oldest pending
    if (totalStuck >= 1 || failureRate > 5 || (liveHealth && oldestPending > 20)) {
      return 'degraded';
    }
    
    return 'healthy';
  }, [liveHealth, dbUserExperience]);

  // ============================================================================
  // TOP DRIVERS (for degraded/critical status)
  // ============================================================================

  const topDrivers = useMemo((): string[] => {
    if (systemStatus === 'healthy') return [];
    
    const drivers: string[] = [];
    const totalStuck = liveHealth?.stuck_total ?? 0;
    const oldestPending = liveHealth?.oldest_pending_minutes ?? 0;
    const failureRate = dbUserExperience?.summary?.failure_rate ?? 0;
    
    if (totalStuck > 0) {
      drivers.push(`${totalStuck} stuck job${totalStuck > 1 ? 's' : ''}`);
    }
    if (failureRate > 5) {
      drivers.push(`${failureRate}% failure rate`);
    }
    if (liveHealth && oldestPending > 20) {
      drivers.push(`${oldestPending}m queue wait`);
    }
    
    return drivers.slice(0, 3);
  }, [systemStatus, liveHealth, dbUserExperience]);

  // ============================================================================
  // REQUIRED ACTIONS
  // ============================================================================

  type ActionType = 'stuck' | 'error_rate' | 'queue' | 'orphaned' | 'duplicate_plans';
  
  // Compute displayed orphaned count (prefer live, fallback to cached)
  const displayedOrphanedUploads = liveHealth?.orphaned_uploads ?? cachedOrphanedUploads;
  
  const requiredActions = useMemo(() => {
    const actions: { label: string; severity: 'critical' | 'warning'; detail: string; type: ActionType }[] = [];
    
    const totalStuck = liveHealth?.stuck_total ?? 0;
    if (totalStuck > 0) {
      actions.push({
        label: `View ${totalStuck} stuck job${totalStuck > 1 ? 's' : ''}`,
        severity: 'critical',
        detail: 'DB-verified: jobs with stale heartbeat for 15+ minutes',
        type: 'stuck',
      });
    }
    
    const failureRate = dbUserExperience?.summary?.failure_rate ?? 0;
    if (failureRate > 15) {
      actions.push({
        label: 'Investigate high failure rate',
        severity: 'critical',
        detail: `${failureRate}% of jobs are failing`,
        type: 'error_rate',
      });
    } else if (failureRate > 5) {
      actions.push({
        label: 'Monitor failure rate',
        severity: 'warning',
        detail: `${failureRate}% failure rate - above 5% baseline`,
        type: 'error_rate',
      });
    }
    
    const oldestPending = liveHealth?.oldest_pending_minutes ?? 0;
    if (liveHealth && oldestPending > 45) {
      actions.push({
        label: 'Check queue health',
        severity: 'critical',
        detail: `Queue backup: oldest job waiting ${oldestPending}m`,
        type: 'queue',
      });
    }
    
    // Orphaned uploads action
    if (displayedOrphanedUploads !== null && displayedOrphanedUploads > 0) {
      actions.push({
        label: `Investigate ${displayedOrphanedUploads} orphaned upload${displayedOrphanedUploads > 1 ? 's' : ''}`,
        severity: 'warning',
        detail: 'Clips stuck in uploaded status for 1+ hour without analysis',
        type: 'orphaned',
      });
    }
    
    // Pipeline anomalies (duplicate plans) action
    if (anomalyCount !== null && anomalyCount > 0) {
      actions.push({
        label: `Investigate ${anomalyCount} pipeline anomal${anomalyCount > 1 ? 'ies' : 'y'}`,
        severity: 'warning',
        detail: 'Projects with duplicate plans or race conditions detected',
        type: 'duplicate_plans',
      });
    }
    
    return actions;
  }, [liveHealth, dbUserExperience, displayedOrphanedUploads, anomalyCount]);

  // Handle action button clicks
  const handleActionClick = (type: ActionType) => {
    switch (type) {
      case 'stuck':
        setStuckSheetOpen(true);
        break;
      case 'error_rate':
        setErrorPatternsSheetOpen(true);
        break;
      case 'queue':
        setQueueHealthSheetOpen(true);
        break;
      case 'orphaned':
        setOrphanedSheetOpen(true);
        break;
      case 'duplicate_plans':
        setDuplicatePlansSheetOpen(true);
        break;
    }
  };

  // ============================================================================
  // HELPERS
  // ============================================================================

  const formatMs = (ms: number | null) => {
    if (ms === null) return "—";
    if (ms < 1000) return `${Math.round(ms)}ms`;
    if (ms < 60000) return `${(ms / 1000).toFixed(1)}s`;
    return `${Math.round(ms / 60000)}m`;
  };

  const formatMinutes = (mins: number) => {
    if (mins < 60) return `${mins}m`;
    const hours = Math.floor(mins / 60);
    const remaining = mins % 60;
    return remaining > 0 ? `${hours}h ${remaining}m` : `${hours}h`;
  };

  // ============================================================================
  // RENDER
  // ============================================================================

  if (loading) {
    return (
      <div className="flex items-center justify-center py-12">
        <Loader2 className="h-6 w-6 animate-spin text-primary" />
      </div>
    );
  }

  if (error) {
    return (
      <Card className="border-destructive/50">
        <CardContent className="pt-6">
          <div className="flex items-center gap-2 text-destructive">
            <AlertTriangle className="h-5 w-5" />
            <span>Failed to load telemetry: {error}</span>
          </div>
        </CardContent>
      </Card>
    );
  }

  if (telemetry.length === 0 && !dbUserExperience) {
    return (
      <Card>
        <CardContent className="pt-6">
          <div className="flex flex-col items-center justify-center py-12 text-center">
            <Activity className="h-12 w-12 text-muted-foreground/50 mb-4" />
            <h3 className="text-lg font-medium">System Idle</h3>
            <p className="text-muted-foreground text-sm mt-1 max-w-sm">
              No activity in the last 24 hours. Telemetry events will appear here as users process videos.
            </p>
          </div>
        </CardContent>
      </Card>
    );
  }

  const statusConfig = {
    healthy: {
      color: 'text-green-500',
      bg: 'bg-green-500/10',
      border: 'border-green-500/30',
      icon: CheckCircle2,
      label: 'Healthy',
      guidance: 'All systems operating normally. No action needed.',
    },
    degraded: {
      color: 'text-yellow-500',
      bg: 'bg-yellow-500/10',
      border: 'border-yellow-500/30',
      icon: AlertCircle,
      label: 'Degraded',
      guidance: 'Some issues detected. Monitor over the next 30 minutes.',
    },
    critical: {
      color: 'text-destructive',
      bg: 'bg-destructive/10',
      border: 'border-destructive/30',
      icon: AlertTriangle,
      label: 'Critical',
      guidance: 'Immediate attention required. See required actions below.',
    },
  };

  const config = statusConfig[systemStatus];
  const StatusIcon = config.icon;

  return (
    <>
      {/* Drilldown Sheets */}
      <StuckJobsSheet open={stuckSheetOpen} onOpenChange={setStuckSheetOpen} />
      <ErrorPatternsSheet 
        open={errorPatternsSheetOpen} 
        onOpenChange={setErrorPatternsSheetOpen} 
        patterns={errorPatterns}
      />
      <ScalingCommandsSheet
        open={scalingCommandsSheetOpen}
        onOpenChange={setScalingCommandsSheetOpen}
        commands={infraMetrics?.commands || []}
        projectId="viralnow-458922"
      />
      <QueueHealthSheet 
        open={queueHealthSheetOpen} 
        onOpenChange={setQueueHealthSheetOpen}
        queuedClips={liveHealth?.queued_clips ?? 0}
        queuedRenders={liveHealth?.queued_renders ?? 0}
        oldestPendingMinutes={liveHealth?.oldest_pending_minutes ?? null}
        activeClips={liveHealth?.active_clips ?? 0}
        activeRenders={liveHealth?.active_renders ?? 0}
      />
      <OrphanedUploadsSheet open={orphanedSheetOpen} onOpenChange={setOrphanedSheetOpen} />
      <TelemetryGapsSheet open={telemetryGapsSheetOpen} onOpenChange={setTelemetryGapsSheetOpen} />
      <HallucinationFlagsSheet open={hallucinationSheetOpen} onOpenChange={setHallucinationSheetOpen} />
      <DuplicatePlansSheet open={duplicatePlansSheetOpen} onOpenChange={setDuplicatePlansSheetOpen} />
      <WarmupDetailsSheet open={warmupSheetOpen} onOpenChange={setWarmupSheetOpen} data={warmupMetrics} />

      <div className="space-y-4 sm:space-y-6">
        {/* ================================================================== */}
        {/* A) SYSTEM STATUS - HERO CARD */}
        {/* ================================================================== */}
        <Card className={`${config.border} border-2`}>
          <CardHeader className="pb-2 sm:pb-4">
            {/* Header row - clean responsive layout */}
            <div className="flex items-start justify-between gap-3">
              {/* Left: Status indicator + Title */}
              <div className="flex items-start gap-2.5 sm:gap-3 min-w-0 flex-1">
                <div className={`p-2 rounded-xl ${config.bg} shrink-0`}>
                  <StatusIcon className={`h-5 w-5 ${config.color}`} />
                </div>
                <div className="min-w-0 pt-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <CardTitle className="text-base sm:text-xl">System Status</CardTitle>
                    <Badge className={`${config.bg} ${config.color} border-0 font-semibold text-[10px] sm:text-xs`}>
                      {config.label}
                    </Badge>
                  </div>
                  <CardDescription className="mt-0.5 text-xs sm:text-sm leading-relaxed line-clamp-2">
                    {config.guidance}
                  </CardDescription>
                </div>
              </div>
              
              {/* Right: Info button + Refresh */}
              <div className="flex items-center gap-1 shrink-0">
                <button
                  onClick={handleManualRefresh}
                  disabled={refreshing}
                  className="p-2 rounded-lg hover:bg-muted/50 active:bg-muted/70 transition-colors disabled:opacity-50 touch-manipulation"
                  title="Refresh now"
                >
                  <RefreshCw className={`h-4 w-4 text-muted-foreground ${refreshing ? "animate-spin" : ""}`} />
                </button>
                <InfoPopover title="System Status" content={TOOLTIP_CONTENT.systemStatus} side="left" />
              </div>
            </div>
            
            {/* Last updated - subtle timestamp */}
            {lastUpdated && (
              <div className="mt-2 text-[10px] sm:text-xs text-muted-foreground/70 pl-[42px] sm:pl-[52px]">
                Updated {formatDistanceToNow(lastUpdated, { addSuffix: true })}
              </div>
            )}
          </CardHeader>
          
          <CardContent className="pt-0">
            {/* Top Drivers (only shown when degraded/critical) */}
            {topDrivers.length > 0 && (
              <div className={`mb-3 sm:mb-4 p-2.5 rounded-xl ${config.bg} flex flex-wrap items-center gap-1.5 sm:gap-2`}>
                <span className={`text-[11px] sm:text-xs font-semibold ${config.color}`}>Issues:</span>
                {topDrivers.map((driver, i) => (
                  <Badge key={i} variant="secondary" className="text-[10px] sm:text-xs font-medium">
                    {driver}
                  </Badge>
                ))}
              </div>
            )}
            
            {/* Metrics Grid - Premium mobile-first layout */}
            <div className="grid grid-cols-2 lg:grid-cols-5 gap-2 sm:gap-3">
              {/* Active Jobs */}
              <div className="p-3 rounded-xl bg-muted/40 space-y-1">
                <MetricInfoLabel 
                  label="Active"
                  info={TOOLTIP_CONTENT.activeJobs}
                  icon={<Activity className="h-3.5 w-3.5 text-muted-foreground/70" />}
                />
                <div className="text-xl sm:text-2xl font-bold tabular-nums tracking-tight">
                  {liveHealth 
                    ? (liveHealth.active_clips + liveHealth.active_renders)
                    : "—"}
                </div>
                <div className="text-[10px] sm:text-xs text-muted-foreground/80 leading-snug truncate">
                  {liveHealth 
                    ? `${liveHealth.active_clips}c · ${liveHealth.active_renders}r`
                    : "Loading..."}
                </div>
              </div>
              
              {/* Queue (ready to start) */}
              <div className="p-3 rounded-xl bg-muted/40 space-y-1">
                <MetricInfoLabel 
                  label="Queue"
                  info={TOOLTIP_CONTENT.queueDepth}
                  icon={<Clock className="h-3.5 w-3.5 text-muted-foreground/70" />}
                />
                <div className="text-xl sm:text-2xl font-bold tabular-nums tracking-tight">
                  {liveHealth ? liveHealth.queued_total : "—"}
                </div>
                <div className="text-[10px] sm:text-xs text-muted-foreground/80 leading-snug truncate">
                  {liveHealth 
                    ? liveHealth.queued_total === 0 
                      ? "No waiting"
                      : `${liveHealth.queued_clips}c · ${liveHealth.queued_renders}r`
                    : "Loading..."}
                </div>
              </div>
              
              {/* Stuck Jobs */}
              <div className="p-3 rounded-xl bg-muted/40 space-y-1">
                <MetricInfoLabel 
                  label="Stuck"
                  info={TOOLTIP_CONTENT.stuck}
                  icon={<Ban className="h-3.5 w-3.5 text-muted-foreground/70" />}
                />
                <div className={`text-xl sm:text-2xl font-bold tabular-nums tracking-tight ${
                  (liveHealth?.stuck_total ?? 0) > 0 
                    ? 'text-destructive' 
                    : 'text-green-500'
                }`}>
                  {liveHealth ? liveHealth.stuck_total : "—"}
                </div>
                {!liveHealth ? (
                  <div className="text-[10px] sm:text-xs text-muted-foreground/80">Loading...</div>
                ) : liveHealth.stuck_total === 0 ? (
                  <div className="text-[10px] sm:text-xs text-green-500/90">All OK</div>
                ) : (
                  <button 
                    onClick={() => setStuckSheetOpen(true)}
                    className="text-[10px] sm:text-xs text-destructive hover:underline active:opacity-70 touch-manipulation text-left leading-snug"
                  >
                    {liveHealth.stuck_clips > 0 && `${liveHealth.stuck_clips}c`}
                    {liveHealth.stuck_clips > 0 && liveHealth.stuck_renders > 0 && ' · '}
                    {liveHealth.stuck_renders > 0 && `${liveHealth.stuck_renders}r`}
                    {' → View'}
                  </button>
                )}
              </div>
              
              {/* Oldest Pending */}
              <div className="p-3 rounded-xl bg-muted/40 space-y-1">
                <MetricInfoLabel 
                  label="Wait"
                  info={TOOLTIP_CONTENT.oldestPending}
                  icon={<Clock className="h-3.5 w-3.5 text-muted-foreground/70" />}
                />
                <div className={`text-xl sm:text-2xl font-bold tabular-nums tracking-tight ${
                  !liveHealth ? '' :
                  liveHealth.oldest_pending_minutes === null ? 'text-muted-foreground' :
                  liveHealth.oldest_pending_minutes > 45 ? 'text-destructive' :
                  liveHealth.oldest_pending_minutes > 20 ? 'text-yellow-500' :
                  'text-green-500'
                }`}>
                  {!liveHealth 
                    ? '—'
                    : liveHealth.oldest_pending_minutes !== null 
                      ? formatMinutes(liveHealth.oldest_pending_minutes)
                      : '—'}
                </div>
                {!liveHealth ? (
                  <div className="text-[10px] sm:text-xs text-muted-foreground/80">Loading...</div>
                ) : liveHealth.oldest_pending_minutes === null ? (
                  <div className="text-[10px] sm:text-xs text-muted-foreground/80">No pending</div>
                ) : liveHealth.oldest_pending_minutes <= 20 ? (
                  <div className="text-[10px] sm:text-xs text-green-500/90">On target</div>
                ) : (
                  <button 
                    onClick={() => setQueueHealthSheetOpen(true)}
                    className="text-[10px] sm:text-xs text-yellow-500 hover:underline active:opacity-70 touch-manipulation text-left"
                  >
                    Above target →
                  </button>
                )}
              </div>
              
              {/* Orphaned Uploads - spans full width on mobile (5th item) */}
              <div className="col-span-2 lg:col-span-1 p-3 rounded-xl bg-muted/40">
                <div className="flex items-start justify-between gap-3 lg:flex-col lg:gap-1">
                  <div className="space-y-1">
                    <MetricInfoLabel 
                      label="Orphaned"
                      info={TOOLTIP_CONTENT.orphanedUploads}
                      icon={<AlertCircle className="h-3.5 w-3.5 text-muted-foreground/70" />}
                    />
                    <div className={`text-xl sm:text-2xl font-bold tabular-nums tracking-tight ${
                      displayedOrphanedUploads === null ? 'text-muted-foreground' :
                      displayedOrphanedUploads > 0 ? 'text-yellow-500' :
                      'text-green-500'
                    }`}>
                      {displayedOrphanedUploads !== null ? displayedOrphanedUploads : "—"}
                    </div>
                  </div>
                  <div className="pt-1 lg:pt-0">
                    {displayedOrphanedUploads === null ? (
                      <button 
                        onClick={() => handleManualRefresh()}
                        className="text-[10px] sm:text-xs text-muted-foreground hover:underline active:opacity-70 touch-manipulation"
                      >
                        Refresh to load
                      </button>
                    ) : displayedOrphanedUploads === 0 ? (
                      <div className="text-[10px] sm:text-xs text-green-500/90">All OK</div>
                    ) : (
                      <button 
                        onClick={() => setOrphanedSheetOpen(true)}
                        className="text-[10px] sm:text-xs text-yellow-500 hover:underline active:opacity-70 touch-manipulation text-left"
                      >
                        {liveHealth?.orphaned_uploads === null ? '(cached) ' : ''}View →
                      </button>
                    )}
                  </div>
                </div>
              </div>
            </div>
          </CardContent>
        </Card>

        {/* ================================================================== */}
        {/* B) REQUIRED ACTIONS */}
        {/* ================================================================== */}
        <Card>
          <CardHeader className="pb-2">
            <div className="flex items-center justify-between gap-2">
              <CardTitle className="text-sm sm:text-base font-semibold flex items-center gap-2">
                <Zap className="h-4 w-4 text-primary" />
                Required Actions
              </CardTitle>
            </div>
          </CardHeader>
          <CardContent className="pt-0">
            {requiredActions.length === 0 ? (
              <div className="flex items-center gap-2.5 p-3 rounded-xl bg-green-500/10 text-green-600">
                <CheckCircle2 className="h-4 w-4 shrink-0" />
                <div className="min-w-0">
                  <div className="font-medium text-xs sm:text-sm">All clear</div>
                  <div className="text-[10px] sm:text-xs text-green-600/80">System operating normally</div>
                </div>
              </div>
            ) : (
              <div className="space-y-2">
                {requiredActions.map((action, i) => (
                  <button 
                    key={i}
                    onClick={() => handleActionClick(action.type)}
                    className={`w-full flex items-center justify-between gap-2 p-2.5 sm:p-3 rounded-xl transition-colors touch-manipulation text-left ${
                      action.severity === 'critical' 
                        ? 'bg-destructive/10 hover:bg-destructive/15 active:bg-destructive/20 border border-destructive/20' 
                        : 'bg-yellow-500/10 hover:bg-yellow-500/15 active:bg-yellow-500/20 border border-yellow-500/20'
                    }`}
                  >
                    <div className="flex items-start gap-2.5 min-w-0 flex-1">
                      <CircleDot className={`h-3.5 w-3.5 shrink-0 mt-0.5 ${
                        action.severity === 'critical' ? 'text-destructive' : 'text-yellow-500'
                      }`} />
                      <div className="min-w-0">
                        <div className={`font-medium text-xs sm:text-sm ${
                          action.severity === 'critical' ? 'text-destructive' : 'text-yellow-600 dark:text-yellow-500'
                        }`}>
                          {action.label}
                        </div>
                        <div className="text-[10px] sm:text-xs text-muted-foreground leading-relaxed line-clamp-1">
                          {action.detail}
                        </div>
                      </div>
                    </div>
                    <ChevronRight className={`h-4 w-4 shrink-0 ${
                      action.severity === 'critical' ? 'text-destructive/60' : 'text-yellow-500/60'
                    }`} />
                  </button>
                ))}
              </div>
            )}
          </CardContent>
        </Card>

        {/* ================================================================== */}
        {/* B.5) INFRASTRUCTURE METRICS - GCP CLOUD MONITORING */}
        {/* ================================================================== */}
        <Card>
          <CardHeader className="pb-2">
            <div className="flex items-center justify-between gap-2 flex-wrap sm:flex-nowrap">
              <CardTitle className="text-sm sm:text-base font-semibold flex items-center gap-2">
                <Server className="h-4 w-4 text-primary" />
                Infrastructure Metrics
              </CardTitle>
              <div className="flex items-center gap-1.5 flex-shrink-0">
                {infraMetrics?.from_cache && (
                  <Badge variant="outline" className="text-[9px] h-4 px-1.5 whitespace-nowrap">
                    cached {infraMetrics.cache_age_seconds}s ago
                  </Badge>
                )}
                {infraMetrics?.available ? (
                  <Badge variant="outline" className="text-[9px] h-4 px-1.5 border-green-500/50 text-green-600 whitespace-nowrap">
                    ✓ GCP
                  </Badge>
                ) : (
                  <Badge variant="outline" className="text-[9px] h-4 px-1.5 border-muted-foreground/50 text-muted-foreground whitespace-nowrap">
                    unavailable
                  </Badge>
                )}
              </div>
            </div>
            <CardDescription className="text-xs">
              Cloud Tasks queue depth and task delay from Cloud Monitoring (60s cache)
            </CardDescription>
          </CardHeader>
          <CardContent className="pt-0">
            {/* Metrics Grid */}
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-2 sm:gap-3">
              {/* Renders Queue Delay (p99) */}
              <InfraMetricsCard
                label="Renders Delay"
                value={infraMetrics?.cloud_tasks?.renders?.delay_p99_seconds}
                unit="s"
                thresholds={{ warn: 60, critical: 180 }}
                isLoading={infraLoading}
                unavailable={!infraMetrics?.available}
                subtitle="p99 task delay"
              />
              
              {/* Renders Queue Depth */}
              <InfraMetricsCard
                label="Renders Depth"
                value={infraMetrics?.cloud_tasks?.renders?.depth}
                isLoading={infraLoading}
                unavailable={!infraMetrics?.available}
                subtitle="tasks in queue"
              />
              
              {/* Analysis Queue Delay (p99) */}
              <InfraMetricsCard
                label="Analysis Delay"
                value={infraMetrics?.cloud_tasks?.analysis?.delay_p99_seconds}
                unit="s"
                thresholds={{ warn: 120, critical: 300 }}
                isLoading={infraLoading}
                unavailable={!infraMetrics?.available}
                subtitle="p99 task delay"
              />
              
              {/* Analysis Queue Depth */}
              <InfraMetricsCard
                label="Analysis Depth"
                value={infraMetrics?.cloud_tasks?.analysis?.depth}
                isLoading={infraLoading}
                unavailable={!infraMetrics?.available}
                subtitle="tasks in queue"
              />
            </div>
            
            {/* Scaling Advisor */}
            <ScalingAdvisorCard
              advisor={infraMetrics?.advisor || null}
              isLoading={infraLoading}
              onViewCommands={() => setScalingCommandsSheetOpen(true)}
            />
            
            {/* Error message if unavailable */}
            {infraError && (
              <div className="mt-3 p-2 rounded-lg bg-destructive/10 text-destructive text-xs">
                {infraError}
              </div>
            )}
          </CardContent>
        </Card>

        {/* ================================================================== */}
        {/* B.6) SERVICE WARM-UP TELEMETRY */}
        {/* ================================================================== */}
        <Card>
          <CardHeader className="pb-2">
            <div className="flex items-center justify-between gap-2 flex-wrap sm:flex-nowrap">
              <CardTitle className="text-sm sm:text-base font-semibold flex items-center gap-2">
                <Flame className="h-4 w-4 text-primary" />
                Service Warm-up
              </CardTitle>
              <div className="flex items-center gap-1.5 flex-shrink-0">
                <Badge variant="outline" className="text-[9px] h-4 px-1.5 whitespace-nowrap">
                  Last 24h
                </Badge>
                {warmupMetrics && warmupMetrics.total_warmups > 0 && (
                  <Badge 
                    variant="outline" 
                    className={`text-[9px] h-4 px-1.5 whitespace-nowrap ${
                      warmupMetrics.success_rate >= 95 ? 'border-green-500/50 text-green-600' :
                      warmupMetrics.success_rate >= 80 ? 'border-yellow-500/50 text-yellow-600' :
                      'border-red-500/50 text-red-600'
                    }`}
                  >
                    {Math.round(warmupMetrics.success_rate)}% success
                  </Badge>
                )}
              </div>
            </div>
            <CardDescription className="text-xs">
              Cloud Run service warm-up success rates and cold start indicators
            </CardDescription>
          </CardHeader>
          <CardContent className="pt-0">
            {warmupLoading ? (
              <div className="flex items-center justify-center py-4">
                <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
              </div>
            ) : !warmupMetrics || (warmupMetrics.total_warmups === 0 && warmupMetrics.total_skipped === 0) ? (
              <div className="text-center py-4 text-muted-foreground text-sm">
                No warm-up events in the last 24 hours
              </div>
            ) : (
              <>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 sm:gap-3">
                  <WarmupMetricCard
                    label="Success Rate"
                    value={warmupMetrics.success_rate}
                    format="percent"
                    thresholds={{ warn: 95, critical: 80 }}
                    inverted={true}
                  />
                  <WarmupMetricCard
                    label="Avg Response"
                    value={warmupMetrics.avg_response_ms}
                    format="ms"
                    unit="ms"
                    thresholds={{ warn: 300, critical: 800 }}
                    subtitle={warmupMetrics.avg_response_ms && warmupMetrics.avg_response_ms > 500 
                      ? "Cold starts likely" 
                      : warmupMetrics.avg_response_ms 
                        ? "Services warm" 
                        : undefined}
                  />
                  <WarmupMetricCard
                    label="Total Warmups"
                    value={warmupMetrics.total_warmups}
                  />
                  <WarmupMetricCard
                    label="Skipped"
                    value={warmupMetrics.total_skipped}
                    subtitle={warmupMetrics.skip_reasons.find(r => r.reason === 'cooldown_active')
                      ? `${warmupMetrics.skip_reasons.find(r => r.reason === 'cooldown_active')?.count || 0} cooldown`
                      : undefined}
                  />
                </div>
                
                <div className="mt-3 flex justify-end">
                  <Button 
                    variant="ghost" 
                    size="sm" 
                    className="text-xs h-7"
                    onClick={() => setWarmupSheetOpen(true)}
                  >
                    View Details
                    <ChevronRight className="h-3 w-3 ml-1" />
                  </Button>
                </div>
              </>
            )}
          </CardContent>
        </Card>

        {/* ================================================================== */}
        {/* B.7) DEPLOYMENT STATUS */}
        {/* ================================================================== */}
        <DeploymentStatusCard />

        {/* ================================================================== */}
        {/* B.8) SUBTITLE RENDERING PERFORMANCE */}
        {/* ================================================================== */}
        <SubtitlePerformanceCard />

        {/* ================================================================== */}
        {/* C) USER EXPERIENCE - DATABASE-TRUTH */}
        {/* =================================================================== */}
        <Card>
          <CardHeader className="pb-2">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <CardTitle className="text-sm sm:text-base font-semibold flex items-center gap-2">
                  <CheckCircle2 className="h-4 w-4 text-primary" />
                  User Experience
                </CardTitle>
                {/* Time range toggle */}
                <div className="flex items-center gap-0.5 bg-muted/50 rounded-lg p-0.5">
                  <button
                    onClick={() => setUxTimeRange(24)}
                    className={`px-2 py-0.5 text-[10px] rounded-md transition-colors touch-manipulation ${
                      uxTimeRange === 24 
                        ? 'bg-background text-foreground shadow-sm font-medium' 
                        : 'text-muted-foreground hover:text-foreground'
                    }`}
                  >
                    24h
                  </button>
                  <button
                    onClick={() => setUxTimeRange(168)}
                    className={`px-2 py-0.5 text-[10px] rounded-md transition-colors touch-manipulation ${
                      uxTimeRange === 168 
                        ? 'bg-background text-foreground shadow-sm font-medium' 
                        : 'text-muted-foreground hover:text-foreground'
                    }`}
                  >
                    7d
                  </button>
                </div>
              </div>
              <div className="flex items-center gap-1.5">
                {/* Data source indicator */}
                <Badge 
                  variant="outline" 
                  className="text-[9px] h-4 px-1.5 border-green-500/50 text-green-600"
                >
                  ✓ DB
                </Badge>
                <InfoPopover title="User Experience" content={TOOLTIP_CONTENT.successRate} side="left" />
              </div>
            </div>
            {/* Show clips/renders breakdown if available */}
            {dbUserExperience && (
              <div className="text-[10px] text-muted-foreground/70 mt-1 flex flex-wrap gap-x-3">
                <span>{dbUserExperience.clips.analyzed + dbUserExperience.clips.failed} clips analyzed</span>
                <span>{dbUserExperience.renders.ready + dbUserExperience.renders.failed} renders done</span>
                {(dbUserExperience.clips.in_progress + dbUserExperience.renders.in_progress) > 0 && (
                  <span className="text-primary">
                    {dbUserExperience.clips.in_progress + dbUserExperience.renders.in_progress} in progress
                  </span>
                )}
              </div>
            )}
          </CardHeader>
          <CardContent className="pt-0 space-y-2">
            <div className="grid grid-cols-2 gap-2">
              {/* Success Rate */}
              <div className="p-3 rounded-xl bg-muted/40 space-y-1">
                <MetricInfoLabel 
                  label="Success"
                  info={TOOLTIP_CONTENT.successRate}
                  icon={<CheckCircle2 className="h-3.5 w-3.5 text-muted-foreground/70" />}
                />
                {dbUserExperience?.summary?.success_rate === null ? (
                  <>
                    <div className="text-xl font-bold text-muted-foreground tabular-nums tracking-tight">—</div>
                    <div className="text-[10px] text-muted-foreground/80">No completed jobs</div>
                  </>
                ) : (
                  <>
                    <div className={`text-xl font-bold tabular-nums tracking-tight ${
                      (dbUserExperience?.summary?.success_rate ?? 0) >= 95 ? 'text-green-500' :
                      (dbUserExperience?.summary?.success_rate ?? 0) >= 85 ? 'text-yellow-500' :
                      'text-destructive'
                    }`}>
                      {dbUserExperience?.summary?.success_rate ?? '—'}%
                    </div>
                    <div className="text-[10px] text-muted-foreground/80">
                      {dbUserExperience?.summary?.total_completed ?? 0} completed
                    </div>
                  </>
                )}
              </div>
              
              {/* Retry Rate */}
              <div className="p-3 rounded-xl bg-muted/40 space-y-1">
                <MetricInfoLabel 
                  label="Retried"
                  info={TOOLTIP_CONTENT.retryRate}
                  icon={<TrendingUp className="h-3.5 w-3.5 text-muted-foreground/70" />}
                />
                {dbUserExperience?.summary?.retry_rate === null ? (
                  <>
                    <div className="text-xl font-bold text-muted-foreground tabular-nums tracking-tight">—</div>
                    <div className="text-[10px] text-muted-foreground/80">No data</div>
                  </>
                ) : (
                  <>
                    <div className={`text-xl font-bold tabular-nums tracking-tight ${
                      (dbUserExperience?.summary?.retry_rate ?? 0) <= 5 ? 'text-green-500' :
                      (dbUserExperience?.summary?.retry_rate ?? 0) <= 15 ? 'text-yellow-500' :
                      'text-destructive'
                    }`}>
                      {dbUserExperience?.summary?.retry_rate ?? '—'}%
                    </div>
                    <div className="text-[10px] text-muted-foreground/80">
                      {dbUserExperience?.summary?.retried_count ?? 0} clips retried
                    </div>
                  </>
                )}
              </div>
              
              {/* User Cancellations */}
              <div className="p-3 rounded-xl bg-muted/40 space-y-1">
                <MetricInfoLabel 
                  label="Cancelled"
                  info={TOOLTIP_CONTENT.userCancellations}
                  icon={<Ban className="h-3.5 w-3.5 text-muted-foreground/70" />}
                />
                <div className="text-xl font-bold text-muted-foreground tabular-nums tracking-tight">
                  {dbUserExperience?.summary?.total_cancelled ?? 0}
                </div>
                <div className="text-[10px] text-muted-foreground/80">
                  By user
                </div>
              </div>
              
              {/* Median Wait Time */}
              <div className="p-3 rounded-xl bg-muted/40 space-y-1">
                <MetricInfoLabel 
                  label="Processing"
                  info={TOOLTIP_CONTENT.medianWait}
                  icon={<Clock className="h-3.5 w-3.5 text-muted-foreground/70" />}
                />
                <div className="text-xl font-bold tabular-nums tracking-tight">
                  {dbUserExperience?.summary?.median_processing_ms !== null 
                    ? formatMs(dbUserExperience?.summary?.median_processing_ms)
                    : '—'}
                </div>
                <div className="text-[10px] text-muted-foreground/80">
                  {dbUserExperience?.summary?.median_processing_ms === null ? 'No data' : 'Median time'}
                </div>
              </div>
            </div>
            
            {/* Performance Details (P50/P95) - Collapsible */}
            {dbUserExperience?.timing && (dbUserExperience.timing.analysis_p50_ms !== null || dbUserExperience.timing.render_p50_ms !== null) && (
              <Collapsible open={perfDetailsOpen} onOpenChange={setPerfDetailsOpen}>
                <CollapsibleTrigger asChild>
                  <button className="w-full flex items-center justify-between gap-2 p-2 rounded-lg bg-muted/30 hover:bg-muted/50 active:bg-muted/60 transition-colors touch-manipulation text-left">
                    <div className="flex items-center gap-2 min-w-0">
                      <Clock className="h-3.5 w-3.5 text-muted-foreground/70 shrink-0" />
                      <span className="text-xs font-medium text-muted-foreground">Performance Details (P50/P95)</span>
                    </div>
                    {perfDetailsOpen ? (
                      <ChevronDown className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                    ) : (
                      <ChevronRight className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                    )}
                  </button>
                </CollapsibleTrigger>
                <CollapsibleContent>
                  <div className="mt-2 grid grid-cols-2 gap-2">
                    {/* Analysis Timing */}
                    <div className="p-2.5 rounded-lg bg-muted/30 space-y-1">
                      <div className="text-[10px] font-medium text-muted-foreground">Analysis</div>
                      <div className="flex items-baseline gap-2">
                        <div className="text-sm font-bold tabular-nums">
                          {formatMs(dbUserExperience.timing.analysis_p50_ms)}
                        </div>
                        <div className="text-[9px] text-muted-foreground/70">P50</div>
                      </div>
                      <div className="flex items-baseline gap-2">
                        <div className="text-xs font-medium tabular-nums text-muted-foreground">
                          {formatMs(dbUserExperience.timing.analysis_p95_ms)}
                        </div>
                        <div className="text-[9px] text-muted-foreground/70">P95</div>
                      </div>
                    </div>
                    
                    {/* Render Timing */}
                    <div className="p-2.5 rounded-lg bg-muted/30 space-y-1">
                      <div className="text-[10px] font-medium text-muted-foreground">Render</div>
                      <div className="flex items-baseline gap-2">
                        <div className="text-sm font-bold tabular-nums">
                          {formatMs(dbUserExperience.timing.render_p50_ms)}
                        </div>
                        <div className="text-[9px] text-muted-foreground/70">P50</div>
                      </div>
                      <div className="flex items-baseline gap-2">
                        <div className="text-xs font-medium tabular-nums text-muted-foreground">
                          {formatMs(dbUserExperience.timing.render_p95_ms)}
                        </div>
                        <div className="text-[9px] text-muted-foreground/70">P95</div>
                      </div>
                    </div>
                  </div>
                  <div className="mt-1.5 flex justify-end">
                    <InfoPopover title="Timing Percentiles" content={TOOLTIP_CONTENT.timing} side="left" />
                  </div>
                </CollapsibleContent>
              </Collapsible>
            )}
          </CardContent>
        </Card>

        {/* ================================================================== */}
        {/* D) COST & WASTE - DATABASE-TRUTH */}
        {/* ================================================================== */}
        <Card>
          <CardHeader className="pb-2">
            <div className="flex items-center justify-between gap-2">
              <CardTitle className="text-sm sm:text-base font-semibold flex items-center gap-2">
                <Zap className="h-4 w-4 text-primary" />
                Cost & Waste
              </CardTitle>
              <div className="flex items-center gap-1.5">
                <Badge 
                  variant="outline" 
                  className="text-[9px] h-4 px-1.5 border-green-500/50 text-green-600"
                >
                  ✓ DB
                </Badge>
                <InfoPopover title="Cost & Waste" content={TOOLTIP_CONTENT.wastedCompute} side="left" />
              </div>
            </div>
          </CardHeader>
          <CardContent className="pt-0">
            {!dbUserExperience?.cost?.has_data ? (
              <div className="flex items-center gap-2.5 p-3 rounded-xl bg-muted/40 text-muted-foreground">
                <AlertCircle className="h-4 w-4 shrink-0" />
                <div className="min-w-0">
                  <div className="font-medium text-xs">No Data Yet</div>
                  <div className="text-[10px] text-muted-foreground/80">
                    Waiting for completed jobs in selected time range
                  </div>
                </div>
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-2">
                {/* Wasted Compute */}
                <div className="p-3 rounded-xl bg-muted/40 space-y-1">
                  <MetricInfoLabel 
                    label="Wasted"
                    info={TOOLTIP_CONTENT.wastedCompute}
                    icon={<AlertTriangle className="h-3.5 w-3.5 text-muted-foreground/70" />}
                  />
                  <div className={`text-xl font-bold tabular-nums tracking-tight ${
                    dbUserExperience.cost.wasted_compute_ms > dbUserExperience.cost.total_compute_ms * 0.2 
                      ? 'text-destructive' 
                      : dbUserExperience.cost.wasted_compute_ms > dbUserExperience.cost.total_compute_ms * 0.1
                      ? 'text-yellow-500'
                      : 'text-muted-foreground'
                  }`}>
                    {formatMs(dbUserExperience.cost.wasted_compute_ms)}
                  </div>
                  <div className="text-[10px] text-muted-foreground/80">
                    of {formatMs(dbUserExperience.cost.total_compute_ms)}
                  </div>
                </div>
                
                {/* Efficiency */}
                <div className="p-3 rounded-xl bg-muted/40 space-y-1">
                  <MetricInfoLabel 
                    label="Efficiency"
                    info={TOOLTIP_CONTENT.efficiency}
                    icon={<CheckCircle2 className="h-3.5 w-3.5 text-muted-foreground/70" />}
                  />
                  {dbUserExperience.cost.efficiency_percent === null ? (
                    <>
                      <div className="text-xl font-bold text-muted-foreground tabular-nums tracking-tight">—</div>
                      <div className="text-[10px] text-muted-foreground/80">No data</div>
                    </>
                  ) : (
                    <>
                      <div className={`text-xl font-bold tabular-nums tracking-tight ${
                        dbUserExperience.cost.efficiency_percent >= 90 ? 'text-green-500' :
                        dbUserExperience.cost.efficiency_percent >= 80 ? 'text-yellow-500' :
                        'text-destructive'
                      }`}>
                        {dbUserExperience.cost.efficiency_percent}%
                      </div>
                      <div className="text-[10px] text-muted-foreground/80">
                        Target: 90%+
                      </div>
                    </>
                  )}
                </div>
              </div>
            )}
          </CardContent>
        </Card>

        {/* ================================================================== */}
        {/* E) HALLUCINATION FLAGS (AI Analysis Quality) */}
        {/* ================================================================== */}
        <Card>
          <CardHeader className="pb-2">
            <div className="flex items-center justify-between gap-2">
              <CardTitle className="text-sm sm:text-base font-semibold flex items-center gap-2">
                <BrainCircuit className="h-4 w-4 text-yellow-500" />
                Analysis Quality
              </CardTitle>
              <Button
                variant="ghost"
                size="sm"
                className="h-7 px-2 text-xs"
                onClick={() => setHallucinationSheetOpen(true)}
              >
                View flagged →
              </Button>
            </div>
            <CardDescription className="text-xs">
              Clips where Gemini analysis may have returned incorrect content
            </CardDescription>
          </CardHeader>
          <CardContent className="pt-0">
            <button
              onClick={() => setHallucinationSheetOpen(true)}
              className="w-full p-3 rounded-xl bg-muted/40 hover:bg-muted/60 active:bg-muted/70 transition-colors touch-manipulation text-left"
            >
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <AlertTriangle className="h-4 w-4 text-yellow-500 shrink-0" />
                  <div>
                    <div className="font-medium text-xs sm:text-sm">Hallucination Detection</div>
                    <div className="text-[10px] sm:text-xs text-muted-foreground">
                      View clips flagged with suspicious analysis results
                    </div>
                  </div>
                </div>
                <ChevronRight className="h-4 w-4 text-muted-foreground/60 shrink-0" />
              </div>
            </button>
          </CardContent>
        </Card>

        {/* ================================================================== */}
        {/* F) DIAGNOSTICS (Collapsed by Default) - Error Patterns Only */}
        {/* ================================================================== */}
        <Collapsible open={diagnosticsOpen} onOpenChange={setDiagnosticsOpen}>
          <Card>
            <CollapsibleTrigger asChild>
              <CardHeader className="cursor-pointer hover:bg-muted/30 active:bg-muted/40 transition-colors pb-2 touch-manipulation">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <CardTitle className="text-sm sm:text-base font-semibold flex items-center gap-2">
                      <Activity className="h-4 w-4 text-primary" />
                      Diagnostics
                    </CardTitle>
                    <Badge variant="outline" className="text-[9px] h-4 px-1.5">
                      {errorPatterns.length} patterns
                    </Badge>
                  </div>
                  <div className="flex items-center gap-1.5">
                    {diagnosticsOpen ? (
                      <ChevronDown className="h-4 w-4 text-muted-foreground" />
                    ) : (
                      <ChevronRight className="h-4 w-4 text-muted-foreground" />
                    )}
                  </div>
                </div>
              </CardHeader>
            </CollapsibleTrigger>
            <CollapsibleContent>
              <CardContent className="pt-0 space-y-4">
                {/* Error Patterns */}
                <div>
                  <h4 className="font-medium text-xs sm:text-sm mb-2 flex items-center gap-1.5">
                    <XCircle className="h-3.5 w-3.5 text-destructive" />
                    Error Patterns (24h)
                    <button
                      onClick={() => setErrorPatternsSheetOpen(true)}
                      className="ml-auto text-[10px] text-primary hover:underline"
                    >
                      View all →
                    </button>
                  </h4>
                  {errorPatterns.length === 0 ? (
                    <div className="p-3 rounded-xl bg-muted/40 text-muted-foreground text-xs flex items-center gap-2">
                      <CheckCircle2 className="h-4 w-4 text-green-500 shrink-0" />
                      No recurring errors detected
                    </div>
                  ) : (
                    <div className="space-y-1.5">
                      {errorPatterns.slice(0, 5).map((pattern, i) => (
                        <button
                          key={i}
                          onClick={() => setErrorPatternsSheetOpen(true)}
                          className="w-full text-left p-2 rounded-lg bg-destructive/5 hover:bg-destructive/10 active:bg-destructive/15 transition-colors touch-manipulation"
                        >
                          <div className="flex items-start justify-between gap-2">
                            <p className="text-[10px] sm:text-xs font-mono line-clamp-2 text-destructive/90">
                              {pattern.message}
                            </p>
                            <Badge variant="destructive" className="text-[9px] h-4 px-1.5 shrink-0">
                              {pattern.count}×
                            </Badge>
                          </div>
                          <p className="text-[9px] text-muted-foreground/70 mt-0.5">
                            {formatDistanceToNow(pattern.lastSeen, { addSuffix: true })}
                          </p>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </CardContent>
            </CollapsibleContent>
          </Card>
        </Collapsible>
      </div>
    </>
  );
}
