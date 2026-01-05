/**
 * @fileoverview OrphanedUploadsSheet - Drilldown view for orphaned uploads
 * 
 * Shows clips stuck in 'uploaded' status for 1+ hour without analysis.
 */

import { useState, useEffect } from "react";
import { useAdminApi } from "@/hooks/useAdminApi";
import { Loader2, Copy, ExternalLink, AlertTriangle, CheckCircle2, AlertCircle } from "lucide-react";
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

interface OrphanedUpload {
  id: string;
  project_id: string;
  original_filename: string;
  created_at: string;
  age_hours: number;
}

interface OrphanedUploadsResponse {
  orphaned_uploads: OrphanedUpload[];
  candidate_count: number;
  returned_count: number;
  has_more_candidates: boolean;
}

interface OrphanedUploadsSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function OrphanedUploadsSheet({ open, onOpenChange }: OrphanedUploadsSheetProps) {
  const { call } = useAdminApi();
  const [loading, setLoading] = useState(true);
  const [data, setData] = useState<OrphanedUploadsResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    
    const fetchOrphanedUploads = async () => {
      setLoading(true);
      setError(null);
      
      const res = await call<OrphanedUploadsResponse>("get_orphaned_uploads");
      
      if (res.error) {
        setError(res.error);
      } else if (res.data) {
        setData(res.data);
      }
      
      setLoading(false);
    };
    
    fetchOrphanedUploads();
  }, [open, call]);

  const copyId = (id: string) => {
    navigator.clipboard.writeText(id);
    toast.success("ID copied to clipboard");
  };

  const openProject = (projectId: string) => {
    window.open(`/project/${projectId}`, "_blank");
  };

  const formatAge = (hours: number) => {
    if (hours < 24) return `${hours}h`;
    const days = Math.floor(hours / 24);
    const remaining = hours % 24;
    return remaining > 0 ? `${days}d ${remaining}h` : `${days}d`;
  };

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="w-full sm:max-w-2xl overflow-y-auto">
        <SheetHeader className="pb-4">
          <SheetTitle className="flex items-center gap-2">
            <AlertCircle className="h-5 w-5 text-yellow-500" />
            Orphaned Uploads
          </SheetTitle>
          <SheetDescription>
            Clips in 'uploaded' status for 1+ hour that never started analysis.
          </SheetDescription>
        </SheetHeader>

        {loading ? (
          <div className="flex items-center justify-center py-12">
            <Loader2 className="h-6 w-6 animate-spin text-primary" />
          </div>
        ) : error ? (
          <div className="flex items-center gap-2 p-4 rounded-lg bg-destructive/10 text-destructive">
            <AlertTriangle className="h-5 w-5" />
            <span>Failed to load orphaned uploads: {error}</span>
          </div>
        ) : !data || data.orphaned_uploads.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-12 text-center">
            <CheckCircle2 className="h-12 w-12 text-green-500 mb-4" />
            <h3 className="text-lg font-medium">No Orphaned Uploads</h3>
            <p className="text-muted-foreground text-sm mt-1 max-w-sm">
              All uploads are progressing normally. No intervention required.
            </p>
          </div>
        ) : (
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <Badge variant="secondary" className="text-xs bg-yellow-500/10 text-yellow-600 border-yellow-500/20">
                {data.returned_count} orphaned upload{data.returned_count > 1 ? "s" : ""}
              </Badge>
            </div>

            {/* Warning if there may be more candidates */}
            {data.has_more_candidates && (
              <div className="p-3 rounded-lg bg-yellow-500/10 border border-yellow-500/20 text-sm text-yellow-600">
                <div className="flex items-start gap-2">
                  <AlertCircle className="h-4 w-4 mt-0.5 flex-shrink-0" />
                  <div>
                    <p className="font-medium">More candidates may exist</p>
                    <p className="text-xs mt-1 text-yellow-600/80">
                      Showing oldest {data.candidate_count} candidates; {data.returned_count} are truly orphaned. 
                      There may be more candidates beyond this batch.
                    </p>
                  </div>
                </div>
              </div>
            )}

            <div className="overflow-x-auto rounded-lg border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Filename</TableHead>
                    <TableHead>Age</TableHead>
                    <TableHead>Created</TableHead>
                    <TableHead className="text-right">Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {data.orphaned_uploads.map((upload) => (
                    <TableRow key={upload.id}>
                      <TableCell className="max-w-[200px]">
                        <span className="truncate block text-sm" title={upload.original_filename}>
                          {upload.original_filename}
                        </span>
                      </TableCell>
                      <TableCell className="text-yellow-500 font-medium">
                        {formatAge(upload.age_hours)}
                      </TableCell>
                      <TableCell className="text-muted-foreground text-sm">
                        {new Date(upload.created_at).toLocaleString()}
                      </TableCell>
                      <TableCell className="text-right">
                        <div className="flex items-center justify-end gap-1">
                          <Button
                            variant="ghost"
                            size="sm"
                            className="h-8 px-2"
                            onClick={() => copyId(upload.id)}
                            title="Copy clip ID"
                          >
                            <Copy className="h-3.5 w-3.5" />
                            <span className="sr-only">Copy ID</span>
                          </Button>
                          <Button
                            variant="ghost"
                            size="sm"
                            className="h-8 px-2"
                            onClick={() => openProject(upload.project_id)}
                            title="Open project"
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
                <li>Copy the clip ID and search in Supabase logs</li>
                <li>Open the project to see user's perspective</li>
                <li>Check Cloud Run dispatcher logs for failed dispatch</li>
                <li>Check if analysis-dispatcher received the job</li>
                <li>May need manual re-queue via database update</li>
              </ol>
            </div>
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}
