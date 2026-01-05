/**
 * @fileoverview ErrorPatternsSheet - Drilldown view for error patterns
 * 
 * Shows grouped error patterns with affected job IDs and investigation tools.
 */

import { Copy, XCircle, CheckCircle2 } from "lucide-react";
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
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@/components/ui/accordion";
import { toast } from "sonner";
import { formatDistanceToNow } from "date-fns";

interface ErrorPattern {
  message: string;
  count: number;
  stage: string;
  lastSeen: Date;
  affectedIds: string[];
}

interface ErrorPatternsSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  patterns: ErrorPattern[];
}

export function ErrorPatternsSheet({ open, onOpenChange, patterns }: ErrorPatternsSheetProps) {
  const copyIds = (ids: string[]) => {
    navigator.clipboard.writeText(ids.join("\n"));
    toast.success(`${ids.length} ID(s) copied to clipboard`);
  };

  const copyError = (message: string) => {
    navigator.clipboard.writeText(message);
    toast.success("Error message copied");
  };

  const totalErrors = patterns.reduce((sum, p) => sum + p.count, 0);

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="w-full sm:max-w-2xl overflow-y-auto">
        <SheetHeader className="pb-4">
          <SheetTitle className="flex items-center gap-2">
            <XCircle className="h-5 w-5 text-destructive" />
            Error Patterns
          </SheetTitle>
          <SheetDescription>
            Recurring error messages grouped by frequency. Use this to identify systemic issues.
          </SheetDescription>
        </SheetHeader>

        {patterns.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-12 text-center">
            <CheckCircle2 className="h-12 w-12 text-green-500 mb-4" />
            <h3 className="text-lg font-medium">No Errors</h3>
            <p className="text-muted-foreground text-sm mt-1 max-w-sm">
              No errors detected in the last 24 hours. System operating normally.
            </p>
          </div>
        ) : (
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <Badge variant="destructive" className="text-xs">
                {totalErrors} total error{totalErrors > 1 ? "s" : ""} across {patterns.length} pattern{patterns.length > 1 ? "s" : ""}
              </Badge>
            </div>

            <Accordion type="single" collapsible className="w-full">
              {patterns.map((pattern, index) => (
                <AccordionItem key={index} value={`pattern-${index}`}>
                  <AccordionTrigger className="hover:no-underline">
                    <div className="flex items-start gap-3 text-left flex-1 min-w-0">
                      <Badge 
                        variant="destructive" 
                        className="shrink-0 text-xs tabular-nums"
                      >
                        ×{pattern.count}
                      </Badge>
                      <div className="min-w-0 flex-1">
                        <p className="text-sm font-mono truncate text-destructive">
                          {pattern.message}
                        </p>
                        <div className="flex items-center gap-2 mt-1">
                          <Badge variant="outline" className="text-xs">
                            {pattern.stage}
                          </Badge>
                          <span className="text-xs text-muted-foreground">
                            {formatDistanceToNow(pattern.lastSeen, { addSuffix: true })}
                          </span>
                        </div>
                      </div>
                    </div>
                  </AccordionTrigger>
                  <AccordionContent>
                    <div className="space-y-4 pt-2">
                      {/* Full error message */}
                      <div className="space-y-2">
                        <div className="flex items-center justify-between">
                          <span className="text-xs font-medium text-muted-foreground">Full Error</span>
                          <Button
                            variant="ghost"
                            size="sm"
                            className="h-7 text-xs"
                            onClick={() => copyError(pattern.message)}
                          >
                            <Copy className="h-3 w-3 mr-1" />
                            Copy
                          </Button>
                        </div>
                        <pre className="p-3 rounded-lg bg-muted text-xs font-mono whitespace-pre-wrap break-all text-destructive">
                          {pattern.message}
                        </pre>
                      </div>

                      {/* Affected IDs */}
                      {pattern.affectedIds.length > 0 && (
                        <div className="space-y-2">
                          <div className="flex items-center justify-between">
                            <span className="text-xs font-medium text-muted-foreground">
                              Affected IDs ({pattern.affectedIds.length})
                            </span>
                            <Button
                              variant="ghost"
                              size="sm"
                              className="h-7 text-xs"
                              onClick={() => copyIds(pattern.affectedIds)}
                            >
                              <Copy className="h-3 w-3 mr-1" />
                              Copy All
                            </Button>
                          </div>
                          <div className="p-3 rounded-lg bg-muted space-y-1 max-h-32 overflow-y-auto">
                            {pattern.affectedIds.slice(0, 10).map((id) => (
                              <div 
                                key={id} 
                                className="flex items-center justify-between text-xs font-mono"
                              >
                                <span className="truncate">{id}</span>
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  className="h-6 w-6 p-0 shrink-0"
                                  onClick={() => {
                                    navigator.clipboard.writeText(id);
                                    toast.success("ID copied");
                                  }}
                                >
                                  <Copy className="h-3 w-3" />
                                </Button>
                              </div>
                            ))}
                            {pattern.affectedIds.length > 10 && (
                              <p className="text-xs text-muted-foreground pt-1">
                                +{pattern.affectedIds.length - 10} more...
                              </p>
                            )}
                          </div>
                        </div>
                      )}
                    </div>
                  </AccordionContent>
                </AccordionItem>
              ))}
            </Accordion>

            <div className="p-4 rounded-lg bg-muted/30 text-xs text-muted-foreground space-y-2">
              <p className="font-medium text-foreground">How to investigate:</p>
              <ol className="list-decimal list-inside space-y-1">
                <li>Identify the most frequent error pattern</li>
                <li>Copy an affected ID and search in logs</li>
                <li>Check if it's a code bug or infrastructure issue</li>
                <li>Deploy fix and monitor for recurrence</li>
              </ol>
            </div>
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}
