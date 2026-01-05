/**
 * @fileoverview DuplicatePlansSheet - Drilldown view for pipeline anomalies
 * 
 * Shows projects with duplicate plans (actual > expected variants) and
 * duplicate Stage 2 jobs detected within short time windows.
 * This is part of the enterprise-level anomaly detection system.
 */

import { useState, useEffect } from "react";
import { useAdminApi } from "@/hooks/useAdminApi";
import { Loader2, Copy, AlertTriangle, CheckCircle2, Clock, Layers } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { toast } from "sonner";
import { formatDistanceToNow } from "date-fns";

interface DuplicatePlan {
  project_id: string;
  project_name: string;
  expected: number;
  actual: number;
  user_id: string;
  created_at: string;
  variant_labels: (string | null)[];
}

interface DuplicateJob {
  project_id: string;
  job_count: number;
  job_ids: string[];
  timestamps: string[];
  gap_ms: number;
}

interface PreventedDuplicate {
  id: string;
  created_at: string;
  project_id: string | null;
  existing_job_id: string | null;
}

interface PipelineAnomaliesResponse {
  duplicate_plans: DuplicatePlan[];
  duplicate_jobs: DuplicateJob[];
  prevented_duplicates: PreventedDuplicate[];
  anomaly_count: number;
}

interface DuplicatePlansSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function DuplicatePlansSheet({ open, onOpenChange }: DuplicatePlansSheetProps) {
  const { call } = useAdminApi();
  const [loading, setLoading] = useState(true);
  const [data, setData] = useState<PipelineAnomaliesResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    
    const fetchAnomalies = async () => {
      setLoading(true);
      setError(null);
      
      const res = await call<PipelineAnomaliesResponse>("get_pipeline_anomalies");
      
      if (res.error) {
        setError(res.error);
      } else if (res.data) {
        setData(res.data);
      }
      
      setLoading(false);
    };
    
    fetchAnomalies();
  }, [open, call]);

  const copyId = (id: string) => {
    navigator.clipboard.writeText(id);
    toast.success("ID copied to clipboard");
  };

  const formatGap = (ms: number) => {
    if (ms < 1000) return `${ms}ms`;
    if (ms < 60000) return `${(ms / 1000).toFixed(1)}s`;
    return `${(ms / 60000).toFixed(1)}m`;
  };

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="w-full sm:max-w-2xl overflow-y-auto">
        <SheetHeader>
          <SheetTitle className="flex items-center gap-2">
            <Layers className="h-5 w-5 text-amber-500" />
            Pipeline Anomalies
          </SheetTitle>
          <SheetDescription>
            Duplicate plans and race condition detection (last 7 days)
          </SheetDescription>
        </SheetHeader>
        
        {loading ? (
          <div className="flex items-center justify-center py-12">
            <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
          </div>
        ) : error ? (
          <div className="flex items-center gap-2 py-8 text-destructive">
            <AlertTriangle className="h-5 w-5" />
            <span>{error}</span>
          </div>
        ) : !data ? (
          <div className="py-8 text-muted-foreground text-center">
            No data available
          </div>
        ) : (
          <Tabs defaultValue="duplicate_plans" className="mt-4">
            <TabsList className="grid w-full grid-cols-3">
              <TabsTrigger value="duplicate_plans" className="relative">
                Duplicate Plans
                {data.duplicate_plans.length > 0 && (
                  <Badge variant="destructive" className="ml-1 h-5 px-1.5 text-xs">
                    {data.duplicate_plans.length}
                  </Badge>
                )}
              </TabsTrigger>
              <TabsTrigger value="duplicate_jobs" className="relative">
                Race Conditions
                {data.duplicate_jobs.length > 0 && (
                  <Badge variant="destructive" className="ml-1 h-5 px-1.5 text-xs">
                    {data.duplicate_jobs.length}
                  </Badge>
                )}
              </TabsTrigger>
              <TabsTrigger value="prevented" className="relative">
                Prevented
                {data.prevented_duplicates.length > 0 && (
                  <Badge variant="secondary" className="ml-1 h-5 px-1.5 text-xs">
                    {data.prevented_duplicates.length}
                  </Badge>
                )}
              </TabsTrigger>
            </TabsList>
            
            {/* Duplicate Plans Tab */}
            <TabsContent value="duplicate_plans" className="mt-4">
              {data.duplicate_plans.length === 0 ? (
                <div className="flex flex-col items-center gap-2 py-8 text-muted-foreground">
                  <CheckCircle2 className="h-8 w-8 text-green-500" />
                  <span>No duplicate plans detected</span>
                </div>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Project</TableHead>
                      <TableHead className="text-center">Expected</TableHead>
                      <TableHead className="text-center">Actual</TableHead>
                      <TableHead>Variants</TableHead>
                      <TableHead>Age</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {data.duplicate_plans.map((item) => (
                      <TableRow key={item.project_id}>
                        <TableCell>
                          <div className="flex flex-col gap-1">
                            <span className="font-medium truncate max-w-[180px]">
                              {item.project_name}
                            </span>
                            <Button
                              variant="ghost"
                              size="sm"
                              className="h-6 px-1 w-fit text-xs text-muted-foreground hover:text-foreground"
                              onClick={() => copyId(item.project_id)}
                            >
                              <Copy className="h-3 w-3 mr-1" />
                              {item.project_id.slice(0, 8)}...
                            </Button>
                          </div>
                        </TableCell>
                        <TableCell className="text-center">
                          <Badge variant="outline">{item.expected}</Badge>
                        </TableCell>
                        <TableCell className="text-center">
                          <Badge variant="destructive">{item.actual}</Badge>
                        </TableCell>
                        <TableCell>
                          <span className="text-xs text-muted-foreground">
                            {item.variant_labels.filter(Boolean).join(', ') || 'N/A'}
                          </span>
                        </TableCell>
                        <TableCell>
                          <span className="text-xs text-muted-foreground">
                            {formatDistanceToNow(new Date(item.created_at), { addSuffix: true })}
                          </span>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </TabsContent>
            
            {/* Duplicate Jobs Tab (Race Conditions) */}
            <TabsContent value="duplicate_jobs" className="mt-4">
              {data.duplicate_jobs.length === 0 ? (
                <div className="flex flex-col items-center gap-2 py-8 text-muted-foreground">
                  <CheckCircle2 className="h-8 w-8 text-green-500" />
                  <span>No race conditions detected</span>
                </div>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Project ID</TableHead>
                      <TableHead className="text-center">Jobs</TableHead>
                      <TableHead className="text-center">Gap</TableHead>
                      <TableHead>Timestamps</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {data.duplicate_jobs.map((item, idx) => (
                      <TableRow key={`${item.project_id}-${idx}`}>
                        <TableCell>
                          <Button
                            variant="ghost"
                            size="sm"
                            className="h-6 px-1 text-xs text-muted-foreground hover:text-foreground"
                            onClick={() => copyId(item.project_id)}
                          >
                            <Copy className="h-3 w-3 mr-1" />
                            {item.project_id.slice(0, 8)}...
                          </Button>
                        </TableCell>
                        <TableCell className="text-center">
                          <Badge variant="destructive">{item.job_count}</Badge>
                        </TableCell>
                        <TableCell className="text-center">
                          <Badge variant="outline" className="flex items-center gap-1 w-fit mx-auto">
                            <Clock className="h-3 w-3" />
                            {formatGap(item.gap_ms)}
                          </Badge>
                        </TableCell>
                        <TableCell>
                          <div className="flex flex-col gap-0.5 text-xs text-muted-foreground">
                            {item.timestamps.slice(0, 2).map((ts, i) => (
                              <span key={i}>
                                {new Date(ts).toLocaleTimeString()}
                              </span>
                            ))}
                            {item.timestamps.length > 2 && (
                              <span>+{item.timestamps.length - 2} more</span>
                            )}
                          </div>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </TabsContent>
            
            {/* Prevented Duplicates Tab */}
            <TabsContent value="prevented" className="mt-4">
              {data.prevented_duplicates.length === 0 ? (
                <div className="flex flex-col items-center gap-2 py-8 text-muted-foreground">
                  <CheckCircle2 className="h-8 w-8 text-green-500" />
                  <span>No prevented duplicates (guard not yet triggered)</span>
                  <span className="text-xs">This is normal if no race conditions occurred after the fix</span>
                </div>
              ) : (
                <>
                  <div className="mb-4 p-3 rounded-lg bg-green-500/10 border border-green-500/20">
                    <p className="text-sm text-green-600 dark:text-green-400">
                      ✓ The database guard successfully prevented {data.prevented_duplicates.length} duplicate Stage 2 trigger(s)
                    </p>
                  </div>
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Project ID</TableHead>
                        <TableHead>Existing Job</TableHead>
                        <TableHead>When</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {data.prevented_duplicates.map((item) => (
                        <TableRow key={item.id}>
                          <TableCell>
                            {item.project_id ? (
                              <Button
                                variant="ghost"
                                size="sm"
                                className="h-6 px-1 text-xs text-muted-foreground hover:text-foreground"
                                onClick={() => copyId(item.project_id!)}
                              >
                                <Copy className="h-3 w-3 mr-1" />
                                {item.project_id.slice(0, 8)}...
                              </Button>
                            ) : (
                              <span className="text-xs text-muted-foreground">N/A</span>
                            )}
                          </TableCell>
                          <TableCell>
                            {item.existing_job_id ? (
                              <Button
                                variant="ghost"
                                size="sm"
                                className="h-6 px-1 text-xs text-muted-foreground hover:text-foreground"
                                onClick={() => copyId(item.existing_job_id!)}
                              >
                                <Copy className="h-3 w-3 mr-1" />
                                {(item.existing_job_id as string).slice(0, 8)}...
                              </Button>
                            ) : (
                              <span className="text-xs text-muted-foreground">N/A</span>
                            )}
                          </TableCell>
                          <TableCell>
                            <span className="text-xs text-muted-foreground">
                              {formatDistanceToNow(new Date(item.created_at), { addSuffix: true })}
                            </span>
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </>
              )}
            </TabsContent>
          </Tabs>
        )}
      </SheetContent>
    </Sheet>
  );
}