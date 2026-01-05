/**
 * @fileoverview Admin Profit Tab
 * 
 * Shows estimated compute costs and margin controls.
 * Phase A: Estimates only, no BigQuery integration yet.
 */

import { useEffect, useState, useCallback, useMemo } from "react";
import { useAdminApi } from "@/hooks/useAdminApi";
import { useAdminRole } from "@/hooks/useAdminRole";
import { Loader2, AlertTriangle, DollarSign, Clock, Zap, Shield } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import { Badge } from "@/components/ui/badge";
import { Label } from "@/components/ui/label";
import { toast } from "@/hooks/use-toast";

interface TelemetryEvent {
  id: string;
  created_at: string;
  event_type: string;
  event_name: string;
  event_data: Record<string, unknown> | null;
}

interface FeatureFlag {
  id: string;
  key: string;
  value: unknown;
  scope: string;
  scope_id: string | null;
  description: string | null;
}

interface ComputeEstimates {
  analyzerSeconds24h: number;
  compositorSeconds24h: number;
  avgSecondsPerClip: number;
  avgSecondsPerRender: number;
  totalClips24h: number;
  totalRenders24h: number;
}

const KILL_SWITCH_FLAGS = [
  { key: "kill_all_renders", label: "Kill All Renders", description: "Stop all new render jobs immediately" },
  { key: "kill_new_analysis", label: "Kill New Analysis", description: "Stop all new clip analysis jobs" },
  { key: "reduce_variants_to_one", label: "Reduce Variants to One", description: "Force all projects to generate only 1 variant" },
  { key: "require_credits", label: "Require Credits", description: "Users must have credits to process jobs" },
];

function StatCard({ 
  title, 
  value, 
  subtitle, 
  icon: Icon,
}: { 
  title: string; 
  value: string | number; 
  subtitle?: string; 
  icon: React.ComponentType<{ className?: string }>;
}) {
  return (
    <Card className="overflow-hidden">
      <CardHeader className="flex flex-row items-center justify-between pb-1.5 sm:pb-2 p-3 sm:p-4">
        <CardTitle className="text-xs sm:text-sm font-medium text-muted-foreground">{title}</CardTitle>
        <Icon className="h-3.5 w-3.5 sm:h-4 sm:w-4 text-primary" />
      </CardHeader>
      <CardContent className="p-3 sm:p-4 pt-0">
        <div className="text-xl sm:text-2xl font-bold tabular-nums">{value}</div>
        {subtitle && <p className="text-[10px] sm:text-xs text-muted-foreground mt-0.5 sm:mt-1">{subtitle}</p>}
      </CardContent>
    </Card>
  );
}

export function ProfitTab() {
  const { call, loading: apiLoading } = useAdminApi();
  const { canWriteAdmin } = useAdminRole();
  const [loading, setLoading] = useState(true);
  const [telemetry, setTelemetry] = useState<TelemetryEvent[]>([]);
  const [flags, setFlags] = useState<FeatureFlag[]>([]);
  const [error, setError] = useState<string | null>(null);

  const fetchData = useCallback(async () => {
    setLoading(true);
    setError(null);

    const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();

    const [telemetryRes, flagsRes] = await Promise.all([
      call<{ telemetry: TelemetryEvent[] }>("get_telemetry", { limit: 500, since }),
      call<{ flags: FeatureFlag[] }>("get_flags"),
    ]);

    if (telemetryRes.error) {
      setError(telemetryRes.error);
    } else if (telemetryRes.data?.telemetry) {
      setTelemetry(telemetryRes.data.telemetry);
    }

    if (flagsRes.data?.flags) {
      setFlags(flagsRes.data.flags);
    }

    setLoading(false);
  }, [call]);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  // Calculate compute estimates
  const estimates = useMemo((): ComputeEstimates => {
    let analyzerSeconds = 0;
    let compositorSeconds = 0;
    let clipCount = 0;
    let renderCount = 0;

    for (const evt of telemetry) {
      const duration = (evt.event_data as { duration_ms?: number })?.duration_ms;
      const durationSec = typeof duration === "number" ? duration / 1000 : 0;

      const name = (evt.event_name || "").toLowerCase();
      const type = (evt.event_type || "").toLowerCase();

      if (name.includes("analyze") || type.includes("analyze")) {
        analyzerSeconds += durationSec;
        clipCount++;
      } else if (name.includes("compose") || name.includes("render") || type.includes("render")) {
        compositorSeconds += durationSec;
        renderCount++;
      }
    }

    return {
      analyzerSeconds24h: Math.round(analyzerSeconds),
      compositorSeconds24h: Math.round(compositorSeconds),
      avgSecondsPerClip: clipCount > 0 ? Math.round(analyzerSeconds / clipCount) : 0,
      avgSecondsPerRender: renderCount > 0 ? Math.round(compositorSeconds / renderCount) : 0,
      totalClips24h: clipCount,
      totalRenders24h: renderCount,
    };
  }, [telemetry]);

  const handleToggleKillSwitch = async (flagKey: string, newValue: boolean) => {
    if (!canWriteAdmin) return;

    const reason = window.prompt(
      `Reason for ${newValue ? "ENABLING" : "disabling"} ${flagKey}:\n\n${newValue ? "⚠️ This will affect live users!" : ""}`
    );
    if (!reason?.trim()) {
      toast({
        title: "Reason required",
        description: "Kill switch changes require an audit reason",
        variant: "destructive",
      });
      return;
    }

    const res = await call("update_flag", {
      flag_key: flagKey,
      value: newValue,
      reason: reason.trim(),
    });

    if (res.error) {
      toast({
        title: "Update failed",
        description: res.error,
        variant: "destructive",
      });
    } else {
      toast({
        title: "Kill switch updated",
        description: `${flagKey} is now ${newValue ? "ENABLED" : "disabled"}`,
        variant: newValue ? "destructive" : "success",
      });
      fetchData();
    }
  };

  const getFlagValue = (key: string): boolean => {
    const flag = flags.find(f => f.key === key && f.scope === "global");
    return flag?.value === true;
  };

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
            <span>Failed to load data: {error}</span>
          </div>
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="space-y-4 sm:space-y-6">
      {/* Disclaimer */}
      <Card className="border-yellow-500/30 bg-yellow-500/5">
        <CardContent className="p-3 sm:pt-6 sm:p-6">
          <div className="flex items-start gap-2.5 sm:gap-3">
            <DollarSign className="h-4 w-4 sm:h-5 sm:w-5 text-yellow-500 mt-0.5 shrink-0" />
            <div className="min-w-0">
              <h4 className="font-medium text-sm sm:text-base text-yellow-500">Estimated Costs Only</h4>
              <p className="text-xs sm:text-sm text-muted-foreground mt-0.5 sm:mt-1 leading-relaxed">
                These figures are calculated from telemetry durations. Actual costs from BigQuery will be integrated in Phase B.
              </p>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Compute Estimates */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2 sm:gap-4">
        <StatCard
          title="Analyzer (24h)"
          value={`${Math.floor(estimates.analyzerSeconds24h / 60)}m`}
          subtitle={`${estimates.analyzerSeconds24h}s total`}
          icon={Clock}
        />
        <StatCard
          title="Compositor (24h)"
          value={`${Math.floor(estimates.compositorSeconds24h / 60)}m`}
          subtitle={`${estimates.compositorSeconds24h}s total`}
          icon={Clock}
        />
        <StatCard
          title="Clips"
          value={estimates.totalClips24h}
          subtitle="Last 24 hours"
          icon={Zap}
        />
        <StatCard
          title="Renders"
          value={estimates.totalRenders24h}
          subtitle="Last 24 hours"
          icon={Zap}
        />
        <StatCard
          title="Avg/Clip"
          value={`${estimates.avgSecondsPerClip}s`}
          subtitle="Analyzer time"
          icon={Clock}
        />
        <StatCard
          title="Avg/Render"
          value={`${estimates.avgSecondsPerRender}s`}
          subtitle="Compositor time"
          icon={Clock}
        />
      </div>

      {/* Margin Controls */}
      <Card>
        <CardHeader className="pb-2 sm:pb-3">
          <CardTitle className="text-base sm:text-lg flex items-center gap-2">
            <Shield className="h-4 w-4 sm:h-5 sm:w-5" />
            Margin Controls
          </CardTitle>
          <CardDescription className="text-xs sm:text-sm">
            Emergency controls to limit compute spend
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-2 sm:space-y-4 pt-0">
          {KILL_SWITCH_FLAGS.map((killSwitch) => {
            const isEnabled = getFlagValue(killSwitch.key);
            const flagExists = flags.some(f => f.key === killSwitch.key && f.scope === "global");

            return (
              <div 
                key={killSwitch.key} 
                className={`flex items-center justify-between gap-3 p-3 sm:p-4 rounded-lg border ${
                  isEnabled ? "border-destructive/50 bg-destructive/5" : "border-border"
                }`}
              >
                <div className="space-y-0.5 sm:space-y-1 min-w-0">
                  <div className="flex items-center gap-1.5 sm:gap-2 flex-wrap">
                    <Label className="font-medium text-xs sm:text-sm">{killSwitch.label}</Label>
                    {isEnabled && (
                      <Badge variant="destructive" className="text-[10px] sm:text-xs">ACTIVE</Badge>
                    )}
                    {!flagExists && (
                      <Badge variant="outline" className="text-[10px] sm:text-xs">Not configured</Badge>
                    )}
                  </div>
                  <p className="text-[11px] sm:text-sm text-muted-foreground leading-relaxed">{killSwitch.description}</p>
                </div>
                <Switch
                  checked={isEnabled}
                  disabled={!canWriteAdmin || apiLoading || !flagExists}
                  onCheckedChange={(checked) => handleToggleKillSwitch(killSwitch.key, checked)}
                />
              </div>
            );
          })}

          {!canWriteAdmin && (
            <p className="text-xs sm:text-sm text-muted-foreground text-center pt-2">
              You need admin or super_admin role to modify kill switches
            </p>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
