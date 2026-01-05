/**
 * @fileoverview HallucinationFlagsSheet - Drilldown view for hallucination-flagged clips
 * 
 * Shows clips where the hallucination detection system flagged suspicious analysis results.
 * Admin-only observability feature for monitoring Gemini analysis quality.
 */

import { useState, useEffect } from "react";
import { useAdminApi } from "@/hooks/useAdminApi";
import { Loader2, Copy, ExternalLink, AlertTriangle, CheckCircle2, Eye, BrainCircuit } from "lucide-react";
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
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { toast } from "sonner";
import { formatDistanceToNow } from "date-fns";

interface HallucinationFlag {
  detected: boolean;
  score: number;
  reasons: string[];
  detected_at: string;
  thresholds?: {
    token_ratio: number;
    score: number;
  };
}

interface FlaggedClip {
  clip_id: string;
  project_id: string;
  original_filename: string;
  analysis_version: string | null;
  created_at: string;
  hallucination_flag: HallucinationFlag;
  primary_subjects: string[];
  segment_count: number;
}

interface HallucinationFlagsSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function HallucinationFlagsSheet({ open, onOpenChange }: HallucinationFlagsSheetProps) {
  const { call } = useAdminApi();
  const [loading, setLoading] = useState(true);
  const [flaggedClips, setFlaggedClips] = useState<FlaggedClip[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [expandedReasons, setExpandedReasons] = useState<Set<string>>(new Set());

  useEffect(() => {
    if (!open) return;
    
    const fetchFlaggedClips = async () => {
      setLoading(true);
      setError(null);
      
      const res = await call<{ flagged_clips: FlaggedClip[]; total_count: number }>("get_hallucination_flags");
      
      if (res.error) {
        setError(res.error);
      } else if (res.data?.flagged_clips) {
        setFlaggedClips(res.data.flagged_clips);
      }
      
      setLoading(false);
    };
    
    fetchFlaggedClips();
  }, [open, call]);

  const copyId = (id: string) => {
    navigator.clipboard.writeText(id);
    toast.success("ID copied to clipboard");
  };

  const openProject = (projectId: string) => {
    window.open(`/project/${projectId}`, "_blank");
  };

  const toggleReasons = (clipId: string) => {
    setExpandedReasons(prev => {
      const next = new Set(prev);
      if (next.has(clipId)) {
        next.delete(clipId);
      } else {
        next.add(clipId);
      }
      return next;
    });
  };

  const getScoreColor = (score: number) => {
    if (score >= 0.8) return "text-destructive";
    if (score >= 0.6) return "text-yellow-600 dark:text-yellow-500";
    return "text-yellow-500/80";
  };

  const getScoreBadgeVariant = (score: number): "destructive" | "secondary" | "outline" => {
    if (score >= 0.8) return "destructive";
    if (score >= 0.6) return "secondary";
    return "outline";
  };

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="w-full sm:max-w-3xl overflow-y-auto">
        <SheetHeader className="pb-4">
          <SheetTitle className="flex items-center gap-2">
            <BrainCircuit className="h-5 w-5 text-yellow-500" />
            Hallucination Flags
          </SheetTitle>
          <SheetDescription>
            Clips where the analysis may have returned incorrect content. Higher scores indicate higher suspicion.
          </SheetDescription>
        </SheetHeader>

        {loading ? (
          <div className="flex items-center justify-center py-12">
            <Loader2 className="h-6 w-6 animate-spin text-primary" />
          </div>
        ) : error ? (
          <div className="flex items-center gap-2 p-4 rounded-lg bg-destructive/10 text-destructive">
            <AlertTriangle className="h-5 w-5" />
            <span>Failed to load flagged clips: {error}</span>
          </div>
        ) : flaggedClips.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-12 text-center">
            <CheckCircle2 className="h-12 w-12 text-green-500 mb-4" />
            <h3 className="text-lg font-medium">No Flagged Clips</h3>
            <p className="text-muted-foreground text-sm mt-1 max-w-sm">
              No suspicious analysis results detected in the last 7 days.
            </p>
          </div>
        ) : (
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <Badge variant="secondary" className="text-xs">
                {flaggedClips.length} flagged clip{flaggedClips.length > 1 ? "s" : ""} (last 7 days)
              </Badge>
            </div>

            <div className="space-y-3">
              {flaggedClips.map((clip) => (
                <div 
                  key={clip.clip_id}
                  className="rounded-lg border bg-card p-4 space-y-3"
                >
                  {/* Header row */}
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2 mb-1">
                        <Badge variant={getScoreBadgeVariant(clip.hallucination_flag.score)}>
                          Score: {(clip.hallucination_flag.score * 100).toFixed(0)}%
                        </Badge>
                        <span className="text-xs text-muted-foreground">
                          {formatDistanceToNow(new Date(clip.hallucination_flag.detected_at), { addSuffix: true })}
                        </span>
                      </div>
                      <p className="text-sm font-medium truncate" title={clip.original_filename}>
                        {clip.original_filename}
                      </p>
                      <p className="text-xs text-muted-foreground mt-0.5">
                        {clip.segment_count} segments • {clip.primary_subjects.slice(0, 3).join(", ") || "No subjects"}
                      </p>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <TooltipProvider>
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <Button
                              variant="ghost"
                              size="sm"
                              className="h-8 px-2"
                              onClick={() => copyId(clip.clip_id)}
                            >
                              <Copy className="h-3.5 w-3.5" />
                            </Button>
                          </TooltipTrigger>
                          <TooltipContent>Copy Clip ID</TooltipContent>
                        </Tooltip>
                      </TooltipProvider>
                      <TooltipProvider>
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <Button
                              variant="ghost"
                              size="sm"
                              className="h-8 px-2"
                              onClick={() => openProject(clip.project_id)}
                            >
                              <ExternalLink className="h-3.5 w-3.5" />
                            </Button>
                          </TooltipTrigger>
                          <TooltipContent>Open Project</TooltipContent>
                        </Tooltip>
                      </TooltipProvider>
                    </div>
                  </div>

                  {/* Reasons */}
                  <div className="space-y-1.5">
                    <button
                      onClick={() => toggleReasons(clip.clip_id)}
                      className="text-xs font-medium text-primary hover:underline flex items-center gap-1"
                    >
                      <Eye className="h-3 w-3" />
                      {expandedReasons.has(clip.clip_id) ? "Hide" : "Show"} detection reasons ({clip.hallucination_flag.reasons.length})
                    </button>
                    
                    {expandedReasons.has(clip.clip_id) && (
                      <div className="pl-4 space-y-1 mt-2">
                        {clip.hallucination_flag.reasons.map((reason, i) => (
                          <div 
                            key={i}
                            className="text-xs font-mono bg-muted/50 px-2 py-1 rounded text-muted-foreground"
                          >
                            {reason}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              ))}
            </div>

            <div className="p-4 rounded-lg bg-muted/30 text-xs text-muted-foreground space-y-2">
              <p className="font-medium text-foreground">How to investigate:</p>
              <ol className="list-decimal list-inside space-y-1">
                <li>Open the project and compare analysis with video content</li>
                <li>Check if primary subjects match the actual video</li>
                <li>Look for <code className="bg-muted px-1 rounded">generic_subject</code> flags indicating placeholder content</li>
                <li>Cross-clip mismatches suggest caching issues</li>
              </ol>
              <p className="mt-3 pt-2 border-t border-muted-foreground/20">
                <strong className="text-foreground">Note:</strong> High scores (≥80%) have higher suspicion. 
                This is observability data—manual review is required to confirm hallucinations.
              </p>
            </div>
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}
