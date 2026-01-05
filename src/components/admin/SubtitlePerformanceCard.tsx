/**
 * @fileoverview Subtitle Rendering Performance Metrics Card
 * 
 * PHASE 4: Enterprise-grade monitoring for subtitle rendering pipeline.
 * Displays real-time subtitle rendering performance including:
 * - Average FPS across recent renders
 * - P95 frame render time
 * - Slow frame percentage
 * - Instance warmth status
 * - Frame reduction from hybrid FPS optimization
 * 
 * Mobile-first, fully optimized UI with tap-friendly interactions.
 */

import { useState, useEffect, useCallback } from "react";
import { useAdminApi } from "@/hooks/useAdminApi";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { 
  Film, TrendingUp, TrendingDown, AlertTriangle, 
  RefreshCw, ChevronRight, Zap, Timer, Layers
} from "lucide-react";
import { formatDistanceToNow } from "date-fns";

interface SubtitleMetrics {
  avg_fps: number;
  p95_frame_ms: number;
  avg_set_content_ms: number;
  avg_screenshot_ms: number;
  slow_frame_percent: number;
  warm_instance_percent: number;
  frame_reduction_percent: number;
  sample_size: number;
  time_range_hours: number;
  recent_renders: Array<{
    output_id: string;
    project_id: string;
    avg_fps: number;
    total_frames: number;
    frames_rendered: number;
    frames_copied: number;
    slow_frame_count: number;
    duration_ms: number;
    was_warm: boolean;
    created_at: string;
  }>;
}

interface SubtitlePerformanceCardProps {
  onViewDetails?: () => void;
}

export function SubtitlePerformanceCard({ onViewDetails }: SubtitlePerformanceCardProps) {
  const { call } = useAdminApi();
  const [metrics, setMetrics] = useState<SubtitleMetrics | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  
  const fetchMetrics = useCallback(async () => {
    try {
      const res = await call<SubtitleMetrics>("get_subtitle_performance", { hours: 24 });
      if (res.error) {
        setError(res.error);
      } else if (res.data) {
        setMetrics(res.data);
        setError(null);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to fetch metrics");
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [call]);
  
  useEffect(() => {
    fetchMetrics();
    const interval = setInterval(fetchMetrics, 60000); // Refresh every minute
    return () => clearInterval(interval);
  }, [fetchMetrics]);
  
  const handleRefresh = () => {
    setRefreshing(true);
    fetchMetrics();
  };
  
  const getStatusColor = (fps: number) => {
    if (fps >= 18) return "text-green-500";
    if (fps >= 15) return "text-yellow-500";
    return "text-destructive";
  };
  
  const getStatusBadge = (fps: number) => {
    if (fps >= 18) return <Badge variant="outline" className="bg-green-500/10 text-green-500 text-[10px] h-5 px-1.5">Healthy</Badge>;
    if (fps >= 15) return <Badge variant="outline" className="bg-yellow-500/10 text-yellow-500 text-[10px] h-5 px-1.5">Degraded</Badge>;
    return <Badge variant="destructive" className="text-[10px] h-5 px-1.5">Critical</Badge>;
  };
  
  if (loading) {
    return (
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-sm font-medium flex items-center gap-2">
            <Film className="h-4 w-4 text-primary" />
            Subtitle Rendering
          </CardTitle>
        </CardHeader>
        <CardContent>
          <div className="animate-pulse space-y-3">
            <div className="h-10 bg-muted rounded-lg" />
            <div className="grid grid-cols-2 gap-2">
              <div className="h-14 bg-muted rounded-lg" />
              <div className="h-14 bg-muted rounded-lg" />
            </div>
          </div>
        </CardContent>
      </Card>
    );
  }
  
  if (error || !metrics) {
    return (
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-sm font-medium flex items-center gap-2">
            <Film className="h-4 w-4 text-primary" />
            Subtitle Rendering
          </CardTitle>
        </CardHeader>
        <CardContent>
          <div className="p-3 rounded-xl bg-muted/40 text-muted-foreground text-xs flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            {error || "No subtitle telemetry available yet. Render a video to see metrics."}
          </div>
        </CardContent>
      </Card>
    );
  }
  
  return (
    <Card>
      <CardHeader className="pb-2">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <CardTitle className="text-sm sm:text-base font-semibold flex items-center gap-2">
              <Film className="h-4 w-4 text-primary" />
              Subtitle Rendering
            </CardTitle>
            {getStatusBadge(metrics.avg_fps)}
          </div>
          <Button
            variant="ghost"
            size="icon"
            className="h-7 w-7 shrink-0"
            onClick={handleRefresh}
            disabled={refreshing}
          >
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
          </Button>
        </div>
        <CardDescription className="text-xs">
          PNG frame rendering performance (last 24h • {metrics.sample_size} renders)
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {/* Primary Metric: Average FPS */}
        <div className="flex items-baseline justify-between gap-2 p-3 rounded-xl bg-muted/40">
          <div className="flex items-baseline gap-2">
            <span className={`text-3xl font-bold tabular-nums tracking-tight ${getStatusColor(metrics.avg_fps)}`}>
              {metrics.avg_fps.toFixed(1)}
            </span>
            <span className="text-sm text-muted-foreground">fps avg</span>
          </div>
          <div className="flex items-center gap-1.5">
            {metrics.avg_fps >= 18 ? (
              <TrendingUp className="h-4 w-4 text-green-500" />
            ) : (
              <TrendingDown className="h-4 w-4 text-destructive" />
            )}
            <span className="text-xs text-muted-foreground">Target: 18+</span>
          </div>
        </div>
        
        {/* Secondary Metrics Grid */}
        <div className="grid grid-cols-2 gap-2">
          <div className="p-2.5 rounded-lg bg-muted/30">
            <div className="flex items-center gap-1.5 mb-1">
              <Timer className="h-3 w-3 text-muted-foreground" />
              <span className="text-[10px] text-muted-foreground uppercase tracking-wide">P95 Frame</span>
            </div>
            <div className="font-semibold text-sm tabular-nums">
              {metrics.p95_frame_ms.toFixed(0)}ms
            </div>
          </div>
          
          <div className="p-2.5 rounded-lg bg-muted/30">
            <div className="flex items-center gap-1.5 mb-1">
              <AlertTriangle className="h-3 w-3 text-muted-foreground" />
              <span className="text-[10px] text-muted-foreground uppercase tracking-wide">Slow Frames</span>
            </div>
            <div className={`font-semibold text-sm tabular-nums ${
              metrics.slow_frame_percent > 10 ? 'text-destructive' : 
              metrics.slow_frame_percent > 5 ? 'text-yellow-500' : ''
            }`}>
              {metrics.slow_frame_percent.toFixed(1)}%
            </div>
          </div>
          
          <div className="p-2.5 rounded-lg bg-muted/30">
            <div className="flex items-center gap-1.5 mb-1">
              <Zap className="h-3 w-3 text-muted-foreground" />
              <span className="text-[10px] text-muted-foreground uppercase tracking-wide">Warm Starts</span>
            </div>
            <div className={`font-semibold text-sm tabular-nums ${
              metrics.warm_instance_percent >= 80 ? 'text-green-500' : 
              metrics.warm_instance_percent >= 50 ? 'text-yellow-500' : 'text-destructive'
            }`}>
              {metrics.warm_instance_percent.toFixed(0)}%
            </div>
          </div>
          
          <div className="p-2.5 rounded-lg bg-muted/30">
            <div className="flex items-center gap-1.5 mb-1">
              <Layers className="h-3 w-3 text-muted-foreground" />
              <span className="text-[10px] text-muted-foreground uppercase tracking-wide">Frame Reduction</span>
            </div>
            <div className="font-semibold text-sm tabular-nums text-green-500">
              {metrics.frame_reduction_percent.toFixed(0)}%
            </div>
          </div>
        </div>
        
        {/* Timing Breakdown */}
        <div className="flex items-center gap-3 p-2.5 rounded-lg bg-muted/20 text-xs">
          <div className="flex-1">
            <span className="text-muted-foreground">setContent: </span>
            <span className="font-medium tabular-nums">{metrics.avg_set_content_ms.toFixed(0)}ms</span>
          </div>
          <div className="w-px h-4 bg-border" />
          <div className="flex-1">
            <span className="text-muted-foreground">screenshot: </span>
            <span className="font-medium tabular-nums">{metrics.avg_screenshot_ms.toFixed(0)}ms</span>
          </div>
        </div>
        
        {/* Warning if performance is degraded */}
        {metrics.avg_fps < 15 && (
          <div className="flex items-center gap-2 text-xs text-destructive bg-destructive/10 p-2.5 rounded-lg">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
            <span>Subtitle rendering below threshold. Consider increasing CPU allocation.</span>
          </div>
        )}
        
        {/* Recent Renders */}
        {metrics.recent_renders && metrics.recent_renders.length > 0 && (
          <div className="space-y-1.5">
            <div className="text-[10px] text-muted-foreground uppercase tracking-wide px-0.5">
              Recent Renders
            </div>
            {metrics.recent_renders.slice(0, 3).map((render, i) => (
              <div 
                key={render.output_id || i}
                className="flex items-center justify-between gap-2 p-2 rounded-lg bg-muted/20 text-xs"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <div className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                    render.avg_fps >= 18 ? 'bg-green-500' : 
                    render.avg_fps >= 15 ? 'bg-yellow-500' : 'bg-destructive'
                  }`} />
                  <span className="font-medium tabular-nums">{render.avg_fps.toFixed(1)} fps</span>
                  <span className="text-muted-foreground">•</span>
                  <span className="text-muted-foreground">{render.total_frames} frames</span>
                  {render.was_warm && (
                    <Badge variant="outline" className="text-[8px] h-4 px-1 bg-green-500/10 text-green-600">
                      warm
                    </Badge>
                  )}
                </div>
                <span className="text-muted-foreground/70 text-[10px] shrink-0">
                  {formatDistanceToNow(new Date(render.created_at), { addSuffix: true })}
                </span>
              </div>
            ))}
          </div>
        )}
        
        {/* View Details Button */}
        {onViewDetails && (
          <Button
            variant="ghost"
            size="sm"
            className="w-full h-8 text-xs justify-between"
            onClick={onViewDetails}
          >
            <span>View detailed telemetry</span>
            <ChevronRight className="h-3.5 w-3.5" />
          </Button>
        )}
      </CardContent>
    </Card>
  );
}
