/**
 * @fileoverview QueueHealthSheet - Drilldown view for queue health issues
 * 
 * Shows oldest pending jobs and queue backup details.
 */

import { Clock, CheckCircle2, AlertTriangle } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";

interface QueueHealthSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  queuedClips: number;
  queuedRenders: number;
  oldestPendingMinutes: number | null;
  activeClips: number;
  activeRenders: number;
}

export function QueueHealthSheet({ 
  open, 
  onOpenChange, 
  queuedClips,
  queuedRenders,
  oldestPendingMinutes,
  activeClips,
  activeRenders,
}: QueueHealthSheetProps) {
  const totalQueued = queuedClips + queuedRenders;
  const totalActive = activeClips + activeRenders;
  
  const formatAge = (minutes: number) => {
    if (minutes < 60) return `${minutes} minute${minutes !== 1 ? "s" : ""}`;
    const hours = Math.floor(minutes / 60);
    const remaining = minutes % 60;
    return remaining > 0 ? `${hours}h ${remaining}m` : `${hours} hour${hours !== 1 ? "s" : ""}`;
  };

  const isHealthy = oldestPendingMinutes === null || oldestPendingMinutes <= 20;
  const isCritical = oldestPendingMinutes !== null && oldestPendingMinutes > 45;

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="w-full sm:max-w-lg overflow-y-auto">
        <SheetHeader className="pb-4">
          <SheetTitle className="flex items-center gap-2">
            <Clock className="h-5 w-5 text-primary" />
            Queue Health
          </SheetTitle>
          <SheetDescription>
            Overview of pending jobs and processing capacity.
          </SheetDescription>
        </SheetHeader>

        <div className="space-y-6">
          {/* Status Banner */}
          {isHealthy ? (
            <div className="flex items-center gap-3 p-4 rounded-lg bg-green-500/10 text-green-600">
              <CheckCircle2 className="h-5 w-5 shrink-0" />
              <div>
                <div className="font-medium">Queue is healthy</div>
                <div className="text-sm text-green-600/80">
                  {totalQueued === 0 
                    ? "No jobs waiting in queue."
                    : "All jobs processing within expected timeframes."
                  }
                </div>
              </div>
            </div>
          ) : isCritical ? (
            <div className="flex items-center gap-3 p-4 rounded-lg bg-destructive/10 text-destructive">
              <AlertTriangle className="h-5 w-5 shrink-0" />
              <div>
                <div className="font-medium">Queue backup detected</div>
                <div className="text-sm text-destructive/80">
                  Jobs waiting longer than 45 minutes. May need scaling or investigation.
                </div>
              </div>
            </div>
          ) : (
            <div className="flex items-center gap-3 p-4 rounded-lg bg-yellow-500/10 text-yellow-600">
              <Clock className="h-5 w-5 shrink-0" />
              <div>
                <div className="font-medium">Queue slightly backed up</div>
                <div className="text-sm text-yellow-600/80">
                  Some jobs waiting longer than usual. Monitor over next 15 minutes.
                </div>
              </div>
            </div>
          )}

          {/* Metrics Grid */}
          <div className="grid grid-cols-2 gap-4">
            <div className="p-4 rounded-lg border bg-card">
              <div className="text-sm text-muted-foreground mb-1">Queued Jobs</div>
              <div className="text-3xl font-bold">{totalQueued}</div>
              <div className="text-xs text-muted-foreground mt-1">
                {queuedClips} clips, {queuedRenders} renders
              </div>
            </div>
            
            <div className="p-4 rounded-lg border bg-card">
              <div className="text-sm text-muted-foreground mb-1">Active Jobs</div>
              <div className="text-3xl font-bold">{totalActive}</div>
              <div className="text-xs text-muted-foreground mt-1">
                {activeClips} clips, {activeRenders} renders
              </div>
            </div>
            
            <div className="p-4 rounded-lg border bg-card col-span-2">
              <div className="text-sm text-muted-foreground mb-1">Oldest Pending</div>
              <div className={`text-3xl font-bold ${
                oldestPendingMinutes === null ? "text-muted-foreground" :
                isCritical ? "text-destructive" :
                !isHealthy ? "text-yellow-500" :
                "text-green-500"
              }`}>
                {oldestPendingMinutes !== null 
                  ? formatAge(oldestPendingMinutes)
                  : "—"
                }
              </div>
              <div className="text-xs text-muted-foreground mt-1">
                {oldestPendingMinutes === null 
                  ? "No jobs currently waiting"
                  : oldestPendingMinutes <= 20 
                    ? "Within normal range (target: <20m)"
                    : "Above target wait time"
                }
              </div>
            </div>
          </div>

          {/* Thresholds Reference */}
          <div className="p-4 rounded-lg bg-muted/30 space-y-3">
            <p className="text-sm font-medium">Queue Wait Thresholds</p>
            <div className="space-y-2 text-xs">
              <div className="flex items-center gap-2">
                <Badge variant="outline" className="bg-green-500/10 text-green-600 border-green-500/30">
                  Good
                </Badge>
                <span className="text-muted-foreground">Under 20 minutes</span>
              </div>
              <div className="flex items-center gap-2">
                <Badge variant="outline" className="bg-yellow-500/10 text-yellow-600 border-yellow-500/30">
                  Watch
                </Badge>
                <span className="text-muted-foreground">20–45 minutes</span>
              </div>
              <div className="flex items-center gap-2">
                <Badge variant="outline" className="bg-destructive/10 text-destructive border-destructive/30">
                  Act
                </Badge>
                <span className="text-muted-foreground">Over 45 minutes</span>
              </div>
            </div>
          </div>

          {/* Investigation Steps */}
          {!isHealthy && (
            <div className="p-4 rounded-lg bg-muted/30 text-xs text-muted-foreground space-y-2">
              <p className="font-medium text-foreground">How to investigate:</p>
              <ol className="list-decimal list-inside space-y-1">
                <li>Check if active jobs count is near expected worker capacity</li>
                <li>Look for stuck jobs that may be blocking the queue</li>
                <li>Review Cloud Run metrics for worker availability</li>
                <li>Consider scaling up workers if demand is sustained</li>
              </ol>
            </div>
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}
