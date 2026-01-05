/**
 * @fileoverview Admin Prompts Tab
 * 
 * Displays prompt registry (read-only for now).
 */

import React, { useEffect, useState, useCallback } from "react";
import { useAdminApi } from "@/hooks/useAdminApi";
import { Loader2, AlertTriangle, FileText, Check, X } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { formatDistanceToNow } from "date-fns";

interface Prompt {
  id: string;
  key: string;
  prompt_text: string;
  description: string | null;
  version: number | null;
  is_active: boolean | null;
  model_hint: string | null;
  created_at: string | null;
  updated_at: string | null;
}

export function PromptsTab() {
  const { call } = useAdminApi();
  const [loading, setLoading] = useState(true);
  const [prompts, setPrompts] = useState<Prompt[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const fetchPrompts = useCallback(async () => {
    setLoading(true);
    setError(null);

    const res = await call<{ prompts: Prompt[] }>("get_prompts");
    
    if (res.error) {
      setError(res.error);
    } else if (res.data?.prompts) {
      setPrompts(res.data.prompts);
    }
    
    setLoading(false);
  }, [call]);

  useEffect(() => {
    fetchPrompts();
  }, [fetchPrompts]);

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
            <span>Failed to load prompts: {error}</span>
          </div>
        </CardContent>
      </Card>
    );
  }

  return (
    <Card>
      <CardHeader className="pb-2 sm:pb-3">
        <CardTitle className="text-base sm:text-lg flex items-center gap-2 flex-wrap">
          <FileText className="h-4 w-4 sm:h-5 sm:w-5" />
          Prompt Registry
          <Badge variant="secondary" className="text-[10px] sm:text-xs">Read-Only</Badge>
        </CardTitle>
      </CardHeader>
      <CardContent className="p-0">
        {prompts.length === 0 ? (
          <div className="p-4 sm:p-6 text-center text-muted-foreground text-sm">
            No prompts configured
          </div>
        ) : (
          <>
            {/* Mobile: Cards */}
            <div className="sm:hidden p-3 space-y-2">
              {prompts.map((prompt) => (
                <div 
                  key={prompt.id} 
                  className="rounded-lg bg-muted/30 overflow-hidden"
                >
                  <button
                    onClick={() => setExpandedId(expandedId === prompt.id ? null : prompt.id)}
                    className="w-full p-3 text-left space-y-2"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-xs truncate">{prompt.key}</span>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <Badge variant="outline" className="text-[10px]">v{prompt.version ?? 1}</Badge>
                        {prompt.is_active ? (
                          <Check className="h-3.5 w-3.5 text-green-500" />
                        ) : (
                          <X className="h-3.5 w-3.5 text-red-500" />
                        )}
                      </div>
                    </div>
                    <div className="flex items-center justify-between gap-2 text-[10px] text-muted-foreground">
                      <span>{prompt.model_hint || "—"}</span>
                      <span>
                        {prompt.updated_at 
                          ? formatDistanceToNow(new Date(prompt.updated_at), { addSuffix: true })
                          : "—"}
                      </span>
                    </div>
                  </button>
                  {expandedId === prompt.id && (
                    <div className="p-3 pt-0 space-y-2 border-t border-border/50 mx-3 mb-3">
                      {prompt.description && (
                        <p className="text-[11px] text-muted-foreground">{prompt.description}</p>
                      )}
                      <pre className="text-[10px] bg-background p-2 rounded border overflow-x-auto max-h-40">
                        {prompt.prompt_text}
                      </pre>
                    </div>
                  )}
                </div>
              ))}
            </div>
            {/* Desktop: Table */}
            <div className="hidden sm:block overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="text-xs">Key</TableHead>
                    <TableHead className="text-xs">Version</TableHead>
                    <TableHead className="text-xs">Model Hint</TableHead>
                    <TableHead className="text-xs">Active</TableHead>
                    <TableHead className="text-xs">Updated</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {prompts.map((prompt) => (
                    <React.Fragment key={prompt.id}>
                      <TableRow
                        className="cursor-pointer hover:bg-muted/50"
                        onClick={() => setExpandedId(expandedId === prompt.id ? null : prompt.id)}
                      >
                        <TableCell className="font-mono text-sm">{prompt.key}</TableCell>
                        <TableCell>
                          <Badge variant="outline" className="text-xs">v{prompt.version ?? 1}</Badge>
                        </TableCell>
                        <TableCell className="text-muted-foreground text-sm">
                          {prompt.model_hint || "—"}
                        </TableCell>
                        <TableCell>
                          {prompt.is_active ? (
                            <Check className="h-4 w-4 text-green-500" />
                          ) : (
                            <X className="h-4 w-4 text-red-500" />
                          )}
                        </TableCell>
                        <TableCell className="text-muted-foreground text-sm whitespace-nowrap">
                          {prompt.updated_at 
                            ? formatDistanceToNow(new Date(prompt.updated_at), { addSuffix: true })
                            : "—"}
                        </TableCell>
                      </TableRow>
                      {expandedId === prompt.id && (
                        <TableRow>
                          <TableCell colSpan={5} className="bg-muted/30">
                            <div className="p-4 space-y-2">
                              {prompt.description && (
                                <p className="text-sm text-muted-foreground">{prompt.description}</p>
                              )}
                              <pre className="text-xs bg-background p-3 rounded border overflow-x-auto max-h-60">
                                {prompt.prompt_text}
                              </pre>
                            </div>
                          </TableCell>
                        </TableRow>
                      )}
                    </React.Fragment>
                  ))}
                </TableBody>
              </Table>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}
