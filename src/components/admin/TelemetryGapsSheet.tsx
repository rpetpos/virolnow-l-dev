/**
 * @fileoverview Stuck Jobs Review Sheet
 * 
 * Shows truly stuck jobs with human-readable context:
 * - User email and project name
 * - Filename or variant label
 * - How long it's been stuck
 * - Clear action (View Project button)
 * 
 * Only shows items that are actually stuck (15+ min, still in-progress status).
 * No more confusing UUIDs or "telemetry gaps" terminology.
 */

import { useState, useEffect, useCallback } from "react";
import { 
  Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription 
} from "@/components/ui/sheet";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Loader2, AlertTriangle, CheckCircle2, RefreshCw, Film, Video, ExternalLink, User } from "lucide-react";
import { useAdminApi } from "@/hooks/useAdminApi";

interface StuckItem {
  type: 'clip' | 'render';
  id: string;
  display_name: string;
  project_name: string;
  project_id: string;
  user_email: string;
  status: string;
  stuck_for_minutes: number;
  stuck_for_display: string;
  started_at: string;
}

interface StuckJobsSummary {
  total: number;
  clips: number;
  renders: number;
}

interface StuckJobsResponse {
  stuck_items: StuckItem[];
  summary: StuckJobsSummary;
}

interface TelemetryGapsSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

// Legacy type exports for backward compatibility with TelemetryTab
export interface TelemetryGapsSummary {
  total: number;
  clips: number;
  renders: number;
  // Legacy fields (no longer used but kept for type compatibility)
  by_type?: { clip: number; render: number; job: number; plan: number };
  truly_stuck?: number;
  telemetry_only?: number;
}

export interface TelemetryGap {
  correlation_id: string;
  correlation_type: 'clip' | 'render' | 'job' | 'plan';
  started_at: string;
  age_minutes: number;
  db_status: string | null;
  is_truly_stuck: boolean;
  project_id: string | null;
}

function getSeverityColor(minutes: number): { bg: string; text: string; border: string } {
  if (minutes >= 60) {
    return { 
      bg: 'bg-destructive/10', 
      text: 'text-destructive', 
      border: 'border-destructive/20' 
    };
  }
  return { 
    bg: 'bg-yellow-500/10', 
    text: 'text-yellow-600 dark:text-yellow-500', 
    border: 'border-yellow-500/20' 
  };
}

export function TelemetryGapsSheet({ open, onOpenChange }: TelemetryGapsSheetProps) {
  const { call } = useAdminApi();
  const [stuckItems, setStuckItems] = useState<StuckItem[]>([]);
  const [summary, setSummary] = useState<StuckJobsSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const fetchData = useCallback(async () => {
    setLoading(true);
    setError(null);
    
    const res = await call<StuckJobsResponse>("get_telemetry_gaps");
    
    if (res.error) {
      setError(res.error);
    } else if (res.data) {
      setStuckItems(res.data.stuck_items || []);
      setSummary(res.data.summary);
    }
    
    setLoading(false);
  }, [call]);

  useEffect(() => {
    if (open) {
      fetchData();
    }
  }, [open, fetchData]);

  // Group items by user email for better organization
  const itemsByUser = stuckItems.reduce((acc, item) => {
    if (!acc[item.user_email]) {
      acc[item.user_email] = [];
    }
    acc[item.user_email].push(item);
    return acc;
  }, {} as Record<string, StuckItem[]>);

  const userEmails = Object.keys(itemsByUser).sort();

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="w-full sm:max-w-lg overflow-y-auto">
        <SheetHeader className="pb-4">
          <div className="flex items-center justify-between gap-2">
            <SheetTitle className="flex items-center gap-2 text-base">
              <AlertTriangle className="h-4 w-4 text-destructive" />
              Stuck Jobs Review
            </SheetTitle>
            <Button 
              variant="ghost" 
              size="icon" 
              onClick={fetchData}
              disabled={loading}
              className="h-8 w-8"
            >
              <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
            </Button>
          </div>
          <SheetDescription className="text-xs">
            Jobs stuck for 15+ minutes that need attention.
          </SheetDescription>
        </SheetHeader>

        {loading && !stuckItems.length ? (
          <div className="flex items-center justify-center py-12">
            <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
          </div>
        ) : error ? (
          <div className="p-4 rounded-lg bg-destructive/10 text-destructive text-sm">
            {error}
          </div>
        ) : stuckItems.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-12 text-center">
            <CheckCircle2 className="h-10 w-10 text-green-500 mb-3" />
            <div className="text-sm font-medium text-green-600">All Clear</div>
            <div className="text-xs text-muted-foreground mt-1">
              No stuck jobs found. Everything is processing normally.
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            {/* Summary */}
            {summary && (
              <div className="flex items-center gap-3 p-3 rounded-xl bg-destructive/10">
                <AlertTriangle className="h-5 w-5 text-destructive shrink-0" />
                <div>
                  <div className="text-sm font-medium text-destructive">
                    {summary.total} stuck job{summary.total !== 1 ? 's' : ''} need attention
                  </div>
                  <div className="text-xs text-destructive/80">
                    {summary.clips > 0 && `${summary.clips} clip${summary.clips !== 1 ? 's' : ''}`}
                    {summary.clips > 0 && summary.renders > 0 && ', '}
                    {summary.renders > 0 && `${summary.renders} render${summary.renders !== 1 ? 's' : ''}`}
                  </div>
                </div>
              </div>
            )}

            {/* Severity Legend */}
            <div className="flex flex-wrap gap-3 text-[10px] text-muted-foreground">
              <span className="flex items-center gap-1.5">
                <span className="w-2 h-2 rounded-full bg-yellow-500" />
                15-60 min (monitor)
              </span>
              <span className="flex items-center gap-1.5">
                <span className="w-2 h-2 rounded-full bg-destructive" />
                60+ min (critical)
              </span>
            </div>

            {/* Items grouped by user */}
            {userEmails.map((email) => {
              const userItems = itemsByUser[email];
              return (
                <div key={email} className="space-y-2">
                  {/* User header */}
                  <div className="flex items-center gap-2 px-1">
                    <User className="h-3.5 w-3.5 text-muted-foreground" />
                    <span className="text-xs font-medium text-muted-foreground truncate">
                      {email}
                    </span>
                    <Badge variant="outline" className="text-[10px] px-1.5 py-0 ml-auto shrink-0">
                      {userItems.length}
                    </Badge>
                  </div>

                  {/* User's stuck items */}
                  <div className="space-y-2 pl-1">
                    {userItems.map((item) => {
                      const severity = getSeverityColor(item.stuck_for_minutes);
                      return (
                        <div 
                          key={`${item.type}-${item.id}`}
                          className={`p-3 rounded-xl border ${severity.bg} ${severity.border}`}
                        >
                          {/* Item header */}
                          <div className="flex items-start gap-2.5">
                            {item.type === 'clip' ? (
                              <Film className={`h-4 w-4 shrink-0 mt-0.5 ${severity.text}`} />
                            ) : (
                              <Video className={`h-4 w-4 shrink-0 mt-0.5 ${severity.text}`} />
                            )}
                            <div className="min-w-0 flex-1">
                              <div className={`text-sm font-medium ${severity.text} truncate`}>
                                {item.display_name}
                              </div>
                              <div className="text-xs text-muted-foreground mt-0.5">
                                Project: {item.project_name}
                              </div>
                            </div>
                          </div>

                          {/* Status and time */}
                          <div className="flex items-center justify-between mt-2.5 pt-2 border-t border-border/30">
                            <div className="flex items-center gap-2">
                              <Badge 
                                variant="secondary" 
                                className="text-[10px] px-1.5 py-0 font-normal"
                              >
                                {item.status}
                              </Badge>
                              <span className={`text-xs font-medium ${severity.text}`}>
                                Stuck {item.stuck_for_display}
                              </span>
                            </div>
                            <Button
                              variant="ghost"
                              size="sm"
                              className="h-7 px-2 text-xs gap-1"
                              onClick={() => window.open(`/project/${item.project_id}`, '_blank')}
                            >
                              View
                              <ExternalLink className="h-3 w-3" />
                            </Button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })}

            {/* What to do section */}
            <div className="mt-4 p-3 rounded-lg bg-muted/30 text-[10px] text-muted-foreground space-y-1.5">
              <div className="font-medium text-xs">What should I do?</div>
              <ul className="list-disc list-inside space-y-0.5">
                <li>Click "View" to open the affected project</li>
                <li>Check Cloud Run logs for errors or timeouts</li>
                <li>Consider re-triggering the stuck job or resetting its status</li>
                <li>If recurring, investigate worker capacity or external service issues</li>
              </ul>
            </div>
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}