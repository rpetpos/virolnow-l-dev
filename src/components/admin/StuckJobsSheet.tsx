/**
 * @fileoverview StuckJobsSheet - Drilldown view for stuck jobs
 * 
 * Shows DB-validated stuck clips and renders with actionable details.
 */

import { useState, useEffect } from "react";
import { useAdminApi } from "@/hooks/useAdminApi";
import { Loader2, Copy, ExternalLink, AlertTriangle, CheckCircle2 } from "lucide-react";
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
import { toast } from "sonner";

interface StuckJob {
  id: string;
  project_id: string;
  status: string;
  started_at: string;
  heartbeat_at: string | null;
  age_minutes: number;
  type: "clip" | "render";
}

interface StuckJobsSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function StuckJobsSheet({ open, onOpenChange }: StuckJobsSheetProps) {
  const { call } = useAdminApi();
  const [loading, setLoading] = useState(true);
  const [stuckJobs, setStuckJobs] = useState<StuckJob[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    
    const fetchStuckJobs = async () => {
      setLoading(true);
      setError(null);
      
      const res = await call<{ stuck_jobs: StuckJob[] }>("get_stuck_jobs");
      
      if (res.error) {
        setError(res.error);
      } else if (res.data?.stuck_jobs) {
        setStuckJobs(res.data.stuck_jobs);
      }
      
      setLoading(false);
    };
    
    fetchStuckJobs();
  }, [open, call]);

  const copyId = (id: string) => {
    navigator.clipboard.writeText(id);
    toast.success("ID copied to clipboard");
  };

  const openProject = (projectId: string) => {
    window.open(`/project/${projectId}`, "_blank");
  };

  const formatAge = (minutes: number) => {
    if (minutes < 60) return `${minutes}m`;
    const hours = Math.floor(minutes / 60);
    const remaining = minutes % 60;
    return remaining > 0 ? `${hours}h ${remaining}m` : `${hours}h`;
  };

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="w-full sm:max-w-2xl overflow-y-auto">
        <SheetHeader className="pb-4">
          <SheetTitle className="flex items-center gap-2">
            <AlertTriangle className="h-5 w-5 text-destructive" />
            Stuck Jobs
          </SheetTitle>
          <SheetDescription>
            Jobs that started but haven't progressed in 15+ minutes, validated against the database.
          </SheetDescription>
        </SheetHeader>

        {loading ? (
          <div className="flex items-center justify-center py-12">
            <Loader2 className="h-6 w-6 animate-spin text-primary" />
          </div>
        ) : error ? (
          <div className="flex items-center gap-2 p-4 rounded-lg bg-destructive/10 text-destructive">
            <AlertTriangle className="h-5 w-5" />
            <span>Failed to load stuck jobs: {error}</span>
          </div>
        ) : stuckJobs.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-12 text-center">
            <CheckCircle2 className="h-12 w-12 text-green-500 mb-4" />
            <h3 className="text-lg font-medium">No Stuck Jobs</h3>
            <p className="text-muted-foreground text-sm mt-1 max-w-sm">
              All jobs are progressing normally. No intervention required.
            </p>
          </div>
        ) : (
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <Badge variant="destructive" className="text-xs">
                {stuckJobs.length} stuck job{stuckJobs.length > 1 ? "s" : ""}
              </Badge>
            </div>

            <div className="overflow-x-auto rounded-lg border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Type</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Age</TableHead>
                    <TableHead>Last Heartbeat</TableHead>
                    <TableHead className="text-right">Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {stuckJobs.map((job) => (
                    <TableRow key={job.id}>
                      <TableCell>
                        <Badge 
                          variant={job.type === "clip" ? "secondary" : "outline"}
                          className="capitalize"
                        >
                          {job.type}
                        </Badge>
                      </TableCell>
                      <TableCell>
                        <code className="text-xs bg-muted px-1.5 py-0.5 rounded">
                          {job.status}
                        </code>
                      </TableCell>
                      <TableCell className="text-destructive font-medium">
                        {formatAge(job.age_minutes)}
                      </TableCell>
                      <TableCell className="text-muted-foreground text-sm">
                        {job.heartbeat_at 
                          ? new Date(job.heartbeat_at).toLocaleTimeString()
                          : "—"
                        }
                      </TableCell>
                      <TableCell className="text-right">
                        <div className="flex items-center justify-end gap-1">
                          <Button
                            variant="ghost"
                            size="sm"
                            className="h-8 px-2"
                            onClick={() => copyId(job.id)}
                          >
                            <Copy className="h-3.5 w-3.5" />
                            <span className="sr-only">Copy ID</span>
                          </Button>
                          <Button
                            variant="ghost"
                            size="sm"
                            className="h-8 px-2"
                            onClick={() => openProject(job.project_id)}
                          >
                            <ExternalLink className="h-3.5 w-3.5" />
                            <span className="sr-only">Open Project</span>
                          </Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>

            <div className="p-4 rounded-lg bg-muted/30 text-xs text-muted-foreground space-y-2">
              <p className="font-medium text-foreground">How to investigate:</p>
              <ol className="list-decimal list-inside space-y-1">
                <li>Copy the job ID and search in Supabase logs</li>
                <li>Open the project to see user's perspective</li>
                <li>Check Cloud Run logs for the stuck worker</li>
                <li>If truly stuck, may need manual database status reset</li>
              </ol>
            </div>
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}
