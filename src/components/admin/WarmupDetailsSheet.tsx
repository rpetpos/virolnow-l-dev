/**
 * WarmupDetailsSheet - Detailed view of warm-up events and metrics
 * Slide-out sheet for the Admin Telemetry Tab
 */

import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription } from "@/components/ui/sheet";
import { Badge } from "@/components/ui/badge";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Separator } from "@/components/ui/separator";
import { formatDistanceToNow } from "date-fns";
import type { WarmupMetricsData, WarmupEvent } from "@/hooks/useWarmupMetrics";

interface WarmupDetailsSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  data: WarmupMetricsData | null;
}

function ServiceBreakdownTable({ data }: { data: WarmupMetricsData }) {
  const services = [
    { name: 'Compositor', metrics: data.by_service.compositor },
    { name: 'Analyzer', metrics: data.by_service.analyzer },
  ];

  return (
    <div className="space-y-2">
      <h4 className="text-sm font-medium">By Service</h4>
      <div className="border rounded-lg overflow-hidden">
        <table className="w-full text-sm">
          <thead className="bg-muted/50">
            <tr>
              <th className="text-left p-2 font-medium">Service</th>
              <th className="text-right p-2 font-medium">Triggered</th>
              <th className="text-right p-2 font-medium">Skipped</th>
              <th className="text-right p-2 font-medium">Success</th>
              <th className="text-right p-2 font-medium">Avg Response</th>
            </tr>
          </thead>
          <tbody>
            {services.map(({ name, metrics }) => (
              <tr key={name} className="border-t">
                <td className="p-2 font-medium">{name}</td>
                <td className="p-2 text-right tabular-nums">{metrics.total_warmups}</td>
                <td className="p-2 text-right tabular-nums">{metrics.total_skipped}</td>
                <td className="p-2 text-right tabular-nums">
                  <span className={
                    metrics.success_rate >= 95 ? 'text-green-600' :
                    metrics.success_rate >= 80 ? 'text-yellow-600' : 'text-red-600'
                  }>
                    {Math.round(metrics.success_rate)}%
                  </span>
                </td>
                <td className="p-2 text-right tabular-nums">
                  {metrics.avg_response_ms !== null ? `${Math.round(metrics.avg_response_ms)}ms` : '—'}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function StageBreakdownTable({ data }: { data: WarmupMetricsData }) {
  if (!data.by_stage || data.by_stage.length === 0) {
    return null;
  }

  return (
    <div className="space-y-2">
      <h4 className="text-sm font-medium">By Pipeline Stage</h4>
      <div className="border rounded-lg overflow-hidden">
        <table className="w-full text-sm">
          <thead className="bg-muted/50">
            <tr>
              <th className="text-left p-2 font-medium">Stage</th>
              <th className="text-right p-2 font-medium">Count</th>
              <th className="text-right p-2 font-medium">Success</th>
            </tr>
          </thead>
          <tbody>
            {data.by_stage.map(({ stage, count, success_rate }) => (
              <tr key={stage} className="border-t">
                <td className="p-2 font-mono text-xs">{stage || 'unknown'}</td>
                <td className="p-2 text-right tabular-nums">{count}</td>
                <td className="p-2 text-right tabular-nums">
                  <span className={
                    success_rate >= 95 ? 'text-green-600' :
                    success_rate >= 80 ? 'text-yellow-600' : 'text-red-600'
                  }>
                    {Math.round(success_rate)}%
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function SkipReasonsTable({ data }: { data: WarmupMetricsData }) {
  if (!data.skip_reasons || data.skip_reasons.length === 0) {
    return null;
  }

  return (
    <div className="space-y-2">
      <h4 className="text-sm font-medium">Skip Reasons</h4>
      <div className="flex flex-wrap gap-2">
        {data.skip_reasons.map(({ reason, count }) => (
          <Badge 
            key={reason} 
            variant="secondary"
            className="font-mono text-xs"
          >
            {reason}: {count}
          </Badge>
        ))}
      </div>
    </div>
  );
}

function RecentEventsTable({ events }: { events: WarmupEvent[] }) {
  if (!events || events.length === 0) {
    return (
      <div className="text-center py-8 text-muted-foreground text-sm">
        No warmup events in the last 24 hours
      </div>
    );
  }

  return (
    <div className="space-y-2">
      <h4 className="text-sm font-medium">Recent Events (Last 20)</h4>
      <div className="border rounded-lg overflow-hidden">
        <ScrollArea className="h-[300px]">
          <table className="w-full text-xs">
            <thead className="bg-muted/50 sticky top-0">
              <tr>
                <th className="text-left p-2 font-medium">Time</th>
                <th className="text-left p-2 font-medium">Service</th>
                <th className="text-left p-2 font-medium">Status</th>
                <th className="text-right p-2 font-medium">Response</th>
                <th className="text-left p-2 font-medium">Stage</th>
              </tr>
            </thead>
            <tbody>
              {events.map((event) => (
                <tr key={event.id} className="border-t hover:bg-muted/30">
                  <td className="p-2 text-muted-foreground whitespace-nowrap">
                    {formatDistanceToNow(new Date(event.created_at), { addSuffix: true })}
                  </td>
                  <td className="p-2 font-medium capitalize">{event.service}</td>
                  <td className="p-2">
                    {event.triggered ? (
                      <Badge variant="outline" className="text-[9px] border-green-500/50 text-green-600">
                        {event.instances_warmed}/{event.instances_requested} warmed
                      </Badge>
                    ) : (
                      <Badge variant="outline" className="text-[9px] border-muted-foreground/50">
                        skipped
                      </Badge>
                    )}
                  </td>
                  <td className="p-2 text-right tabular-nums">
                    {event.avg_response_ms !== null ? (
                      <span className={
                        event.avg_response_ms > 800 ? 'text-red-600' :
                        event.avg_response_ms > 300 ? 'text-yellow-600' : 'text-green-600'
                      }>
                        {Math.round(event.avg_response_ms)}ms
                      </span>
                    ) : (
                      <span className="text-muted-foreground">—</span>
                    )}
                  </td>
                  <td className="p-2 font-mono text-muted-foreground">
                    {event.trigger_stage || event.skip_reason || '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </ScrollArea>
      </div>
    </div>
  );
}

export function WarmupDetailsSheet({ open, onOpenChange, data }: WarmupDetailsSheetProps) {
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="w-full sm:max-w-lg overflow-y-auto">
        <SheetHeader>
          <SheetTitle>Warm-up Telemetry Details</SheetTitle>
          <SheetDescription>
            Last {data?.time_range_hours || 24} hours of service warm-up activity
          </SheetDescription>
        </SheetHeader>

        {!data ? (
          <div className="py-8 text-center text-muted-foreground">
            No warmup data available
          </div>
        ) : (
          <div className="mt-6 space-y-6">
            {/* Summary Stats */}
            <div className="grid grid-cols-3 gap-3 text-center">
              <div className="bg-muted/30 rounded-lg p-3">
                <p className="text-2xl font-bold tabular-nums">{data.total_warmups}</p>
                <p className="text-xs text-muted-foreground">Triggered</p>
              </div>
              <div className="bg-muted/30 rounded-lg p-3">
                <p className="text-2xl font-bold tabular-nums">{data.total_skipped}</p>
                <p className="text-xs text-muted-foreground">Skipped</p>
              </div>
              <div className="bg-muted/30 rounded-lg p-3">
                <p className={`text-2xl font-bold tabular-nums ${
                  data.success_rate >= 95 ? 'text-green-600' :
                  data.success_rate >= 80 ? 'text-yellow-600' : 'text-red-600'
                }`}>
                  {Math.round(data.success_rate)}%
                </p>
                <p className="text-xs text-muted-foreground">Success</p>
              </div>
            </div>

            <Separator />

            <ServiceBreakdownTable data={data} />
            <StageBreakdownTable data={data} />
            <SkipReasonsTable data={data} />

            <Separator />

            <RecentEventsTable events={data.recent_events} />
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}