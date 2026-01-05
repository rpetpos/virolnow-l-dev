/**
 * @fileoverview Admin Audit Tab
 * 
 * Shows audit log with pagination.
 */

import { useEffect, useState, useCallback } from "react";
import { useAdminApi } from "@/hooks/useAdminApi";
import { Loader2, AlertTriangle, ClipboardList, ChevronDown } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { formatDistanceToNow } from "date-fns";

interface AuditEntry {
  id: string;
  created_at: string | null;
  admin_user_id: string;
  admin_email: string;
  action: string;
  target_type: string | null;
  target_id: string | null;
  before_value: unknown;
  after_value: unknown;
  reason: string | null;
  ip_address: string | null;
  user_agent: string | null;
}

const PAGE_SIZE = 25;

export function AuditTab() {
  const { call, loading: apiLoading } = useAdminApi();
  const [loading, setLoading] = useState(true);
  const [audit, setAudit] = useState<AuditEntry[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [offset, setOffset] = useState(0);
  const [hasMore, setHasMore] = useState(true);

  const fetchAudit = useCallback(async (reset = false) => {
    if (reset) {
      setLoading(true);
      setOffset(0);
    }
    setError(null);

    const currentOffset = reset ? 0 : offset;
    const res = await call<{ audit: AuditEntry[] }>("get_audit", { 
      limit: PAGE_SIZE + 1, // Fetch one extra to check if there's more
      offset: currentOffset,
    });

    if (res.error) {
      setError(res.error);
    } else if (res.data?.audit) {
      const entries = res.data.audit;
      setHasMore(entries.length > PAGE_SIZE);
      
      const toAdd = entries.slice(0, PAGE_SIZE);
      if (reset) {
        setAudit(toAdd);
      } else {
        setAudit(prev => [...prev, ...toAdd]);
      }
    }

    setLoading(false);
  }, [call, offset]);

  useEffect(() => {
    fetchAudit(true);
  }, []);

  const loadMore = () => {
    setOffset(prev => prev + PAGE_SIZE);
  };

  useEffect(() => {
    if (offset > 0) {
      fetchAudit(false);
    }
  }, [offset]);

  if (loading && audit.length === 0) {
    return (
      <div className="flex items-center justify-center py-12">
        <Loader2 className="h-6 w-6 animate-spin text-primary" />
      </div>
    );
  }

  if (error && audit.length === 0) {
    return (
      <Card className="border-destructive/50">
        <CardContent className="pt-6">
          <div className="flex items-center gap-2 text-destructive">
            <AlertTriangle className="h-5 w-5" />
            <span>Failed to load audit log: {error}</span>
          </div>
        </CardContent>
      </Card>
    );
  }

  return (
    <Card>
      <CardHeader className="pb-2 sm:pb-3">
        <CardTitle className="text-base sm:text-lg flex items-center gap-2">
          <ClipboardList className="h-4 w-4 sm:h-5 sm:w-5" />
          Audit Log
        </CardTitle>
      </CardHeader>
      <CardContent className="p-0">
        {audit.length === 0 ? (
          <div className="p-4 sm:p-6 text-center text-muted-foreground text-sm">
            No audit entries yet
          </div>
        ) : (
          <>
            {/* Mobile: Cards */}
            <div className="sm:hidden p-3 space-y-2">
              {audit.map((entry) => (
                <div key={entry.id} className="p-3 rounded-lg bg-muted/30 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <Badge variant="outline" className="text-[10px] font-mono">
                      {entry.action}
                    </Badge>
                    <span className="text-[10px] text-muted-foreground">
                      {entry.created_at 
                        ? formatDistanceToNow(new Date(entry.created_at), { addSuffix: true })
                        : "—"}
                    </span>
                  </div>
                  <div className="text-xs font-medium truncate">{entry.admin_email}</div>
                  <div className="flex justify-between text-[11px] text-muted-foreground">
                    <span>
                      {entry.target_type ? (
                        <>
                          {entry.target_type}
                          {entry.target_id && (
                            <span className="font-mono ml-1">
                              ({entry.target_id.substring(0, 8)}...)
                            </span>
                          )}
                        </>
                      ) : (
                        "—"
                      )}
                    </span>
                  </div>
                  {entry.reason && (
                    <div className="text-[11px] text-muted-foreground truncate pt-1 border-t border-border/50">
                      {entry.reason}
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
                    <TableHead className="text-xs">Time</TableHead>
                    <TableHead className="text-xs">Admin</TableHead>
                    <TableHead className="text-xs">Action</TableHead>
                    <TableHead className="text-xs">Target</TableHead>
                    <TableHead className="text-xs">Reason</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {audit.map((entry) => (
                    <TableRow key={entry.id}>
                      <TableCell className="text-muted-foreground text-sm whitespace-nowrap">
                        {entry.created_at 
                          ? formatDistanceToNow(new Date(entry.created_at), { addSuffix: true })
                          : "—"}
                      </TableCell>
                      <TableCell className="font-medium text-sm">
                        {entry.admin_email}
                      </TableCell>
                      <TableCell>
                        <Badge variant="outline" className="text-xs font-mono">
                          {entry.action}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-muted-foreground text-sm">
                        {entry.target_type ? (
                          <span>
                            {entry.target_type}
                            {entry.target_id && (
                              <span className="font-mono text-xs ml-1">
                                ({entry.target_id.substring(0, 8)}...)
                              </span>
                            )}
                          </span>
                        ) : (
                          "—"
                        )}
                      </TableCell>
                      <TableCell className="text-sm max-w-xs truncate">
                        {entry.reason || "—"}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>

            {hasMore && (
              <div className="p-3 sm:p-4 border-t flex justify-center">
                <Button 
                  variant="outline" 
                  size="sm"
                  onClick={loadMore}
                  disabled={apiLoading}
                  className="h-8 sm:h-9 text-xs sm:text-sm"
                >
                  {apiLoading ? (
                    <Loader2 className="h-3.5 w-3.5 sm:h-4 sm:w-4 animate-spin mr-2" />
                  ) : (
                    <ChevronDown className="h-3.5 w-3.5 sm:h-4 sm:w-4 mr-2" />
                  )}
                  Load More
                </Button>
              </div>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}
