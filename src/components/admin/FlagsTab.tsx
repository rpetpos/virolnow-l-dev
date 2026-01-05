/**
 * @fileoverview Admin Flags Tab
 * 
 * Displays and allows editing of global feature flags.
 * Editing requires a reason and logs to audit.
 */

import { useEffect, useState, useCallback } from "react";
import { useAdminApi } from "@/hooks/useAdminApi";
import { useAdminRole } from "@/hooks/useAdminRole";
import { Loader2, AlertTriangle, Flag, Check, X, Pencil } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/hooks/use-toast";
import { formatDistanceToNow } from "date-fns";

interface FeatureFlag {
  id: string;
  key: string;
  value: unknown;
  scope: string;
  scope_id: string | null;
  description: string | null;
  is_public_safe: boolean | null;
  created_at: string | null;
  updated_at: string | null;
}

export function FlagsTab() {
  const { call, loading: apiLoading } = useAdminApi();
  const { canWriteAdmin } = useAdminRole();
  const [loading, setLoading] = useState(true);
  const [flags, setFlags] = useState<FeatureFlag[]>([]);
  const [error, setError] = useState<string | null>(null);

  // Edit dialog state
  const [editingFlag, setEditingFlag] = useState<FeatureFlag | null>(null);
  const [editValue, setEditValue] = useState<string>("");
  const [editReason, setEditReason] = useState("");
  const [saving, setSaving] = useState(false);

  const fetchFlags = useCallback(async () => {
    setLoading(true);
    setError(null);

    const res = await call<{ flags: FeatureFlag[] }>("get_flags");
    
    if (res.error) {
      setError(res.error);
    } else if (res.data?.flags) {
      setFlags(res.data.flags);
    }
    
    setLoading(false);
  }, [call]);

  useEffect(() => {
    fetchFlags();
  }, [fetchFlags]);

  const openEditDialog = (flag: FeatureFlag) => {
    setEditingFlag(flag);
    setEditValue(JSON.stringify(flag.value, null, 2));
    setEditReason("");
  };

  const closeEditDialog = () => {
    setEditingFlag(null);
    setEditValue("");
    setEditReason("");
  };

  const handleSave = async () => {
    if (!editingFlag) return;
    
    if (!editReason.trim()) {
      toast({
        title: "Reason required",
        description: "Please provide a reason for this change",
        variant: "destructive",
      });
      return;
    }

    let parsedValue: unknown;
    try {
      parsedValue = JSON.parse(editValue);
    } catch {
      toast({
        title: "Invalid JSON",
        description: "The value must be valid JSON",
        variant: "destructive",
      });
      return;
    }

    setSaving(true);
    const res = await call("update_flag", {
      flag_key: editingFlag.key,
      value: parsedValue,
      reason: editReason.trim(),
    });

    if (res.error) {
      toast({
        title: "Update failed",
        description: res.error,
        variant: "destructive",
      });
    } else {
      toast({
        title: "Flag updated",
        description: `${editingFlag.key} has been updated`,
        variant: "success",
      });
      closeEditDialog();
      fetchFlags();
    }
    setSaving(false);
  };

  const handleToggle = async (flag: FeatureFlag, newValue: boolean) => {
    if (!canWriteAdmin) return;
    
    // For simple boolean flags, prompt for reason
    const reason = window.prompt(`Reason for ${newValue ? "enabling" : "disabling"} ${flag.key}:`);
    if (!reason?.trim()) {
      toast({
        title: "Reason required",
        description: "Changes require a reason for the audit log",
        variant: "destructive",
      });
      return;
    }

    const res = await call("update_flag", {
      flag_key: flag.key,
      value: newValue,
      reason: reason.trim(),
    });

    if (res.error) {
      toast({
        title: "Update failed",
        description: res.error,
        variant: "destructive",
      });
    } else {
      toast({
        title: "Flag updated",
        description: `${flag.key} is now ${newValue ? "enabled" : "disabled"}`,
        variant: "success",
      });
      fetchFlags();
    }
  };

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
            <span>Failed to load flags: {error}</span>
          </div>
        </CardContent>
      </Card>
    );
  }

  const globalFlags = flags.filter(f => f.scope === "global" && f.scope_id === null);
  const otherFlags = flags.filter(f => f.scope !== "global" || f.scope_id !== null);

  return (
    <div className="space-y-4 sm:space-y-6">
      {/* Global Flags */}
      <Card>
        <CardHeader className="pb-2 sm:pb-3">
          <CardTitle className="text-base sm:text-lg flex items-center gap-2">
            <Flag className="h-4 w-4 sm:h-5 sm:w-5" />
            Global Flags
          </CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          {globalFlags.length === 0 ? (
            <div className="p-4 sm:p-6 text-center text-muted-foreground text-sm">
              No global flags configured
            </div>
          ) : (
            <>
              {/* Mobile: Cards */}
              <div className="sm:hidden p-3 space-y-2">
                {globalFlags.map((flag) => {
                  const isBool = typeof flag.value === "boolean";
                  
                  return (
                    <div key={flag.id} className="p-3 rounded-lg bg-muted/30 space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono text-xs truncate">{flag.key}</span>
                        {canWriteAdmin && (
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => openEditDialog(flag)}
                            className="h-7 w-7 p-0 shrink-0"
                          >
                            <Pencil className="h-3.5 w-3.5" />
                          </Button>
                        )}
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        {isBool ? (
                          <Switch
                            checked={flag.value as boolean}
                            disabled={!canWriteAdmin || apiLoading}
                            onCheckedChange={(checked) => handleToggle(flag, checked)}
                          />
                        ) : (
                          <code className="text-[10px] bg-background px-2 py-1 rounded truncate max-w-[60%]">
                            {JSON.stringify(flag.value)}
                          </code>
                        )}
                        <span className="text-[10px] text-muted-foreground">
                          {flag.updated_at 
                            ? formatDistanceToNow(new Date(flag.updated_at), { addSuffix: true })
                            : "—"}
                        </span>
                      </div>
                      {flag.description && (
                        <div className="text-[11px] text-muted-foreground pt-1 border-t border-border/50 line-clamp-2">
                          {flag.description}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
              {/* Desktop: Table */}
              <div className="hidden sm:block overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead className="text-xs">Key</TableHead>
                      <TableHead className="text-xs">Value</TableHead>
                      <TableHead className="text-xs">Description</TableHead>
                      <TableHead className="text-xs">Updated</TableHead>
                      {canWriteAdmin && <TableHead className="w-20 text-xs">Actions</TableHead>}
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {globalFlags.map((flag) => {
                      const isBool = typeof flag.value === "boolean";
                      
                      return (
                        <TableRow key={flag.id}>
                          <TableCell className="font-mono text-sm">{flag.key}</TableCell>
                          <TableCell>
                            {isBool ? (
                              <Switch
                                checked={flag.value as boolean}
                                disabled={!canWriteAdmin || apiLoading}
                                onCheckedChange={(checked) => handleToggle(flag, checked)}
                              />
                            ) : (
                              <code className="text-xs bg-muted px-2 py-1 rounded">
                                {JSON.stringify(flag.value)}
                              </code>
                            )}
                          </TableCell>
                          <TableCell className="text-muted-foreground text-sm max-w-xs truncate">
                            {flag.description || "—"}
                          </TableCell>
                          <TableCell className="text-muted-foreground text-sm whitespace-nowrap">
                            {flag.updated_at 
                              ? formatDistanceToNow(new Date(flag.updated_at), { addSuffix: true })
                              : "—"}
                          </TableCell>
                          {canWriteAdmin && (
                            <TableCell>
                              <Button
                                variant="ghost"
                                size="sm"
                                onClick={() => openEditDialog(flag)}
                              >
                                <Pencil className="h-4 w-4" />
                              </Button>
                            </TableCell>
                          )}
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </div>
            </>
          )}
        </CardContent>
      </Card>

      {/* Scoped Flags (read-only) */}
      {otherFlags.length > 0 && (
        <Card>
          <CardHeader className="pb-2 sm:pb-3">
            <CardTitle className="text-base sm:text-lg">Scoped Flags (Read-Only)</CardTitle>
          </CardHeader>
          <CardContent className="p-0">
            {/* Mobile: Cards */}
            <div className="sm:hidden p-3 space-y-2">
              {otherFlags.map((flag) => (
                <div key={flag.id} className="p-3 rounded-lg bg-muted/30 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-xs truncate">{flag.key}</span>
                    <Badge variant="outline" className="text-[10px] shrink-0">{flag.scope}</Badge>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <code className="text-[10px] bg-background px-2 py-1 rounded truncate max-w-[60%]">
                      {JSON.stringify(flag.value)}
                    </code>
                    <span className="text-[10px] text-muted-foreground">
                      {flag.updated_at 
                        ? formatDistanceToNow(new Date(flag.updated_at), { addSuffix: true })
                        : "—"}
                    </span>
                  </div>
                </div>
              ))}
            </div>
            {/* Desktop: Table */}
            <div className="hidden sm:block overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="text-xs">Key</TableHead>
                    <TableHead className="text-xs">Scope</TableHead>
                    <TableHead className="text-xs">Value</TableHead>
                    <TableHead className="text-xs">Updated</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {otherFlags.map((flag) => (
                    <TableRow key={flag.id}>
                      <TableCell className="font-mono text-sm">{flag.key}</TableCell>
                      <TableCell>
                        <Badge variant="outline" className="text-xs">{flag.scope}</Badge>
                      </TableCell>
                      <TableCell>
                        <code className="text-xs bg-muted px-2 py-1 rounded">
                          {JSON.stringify(flag.value)}
                        </code>
                      </TableCell>
                      <TableCell className="text-muted-foreground text-sm">
                        {flag.updated_at 
                          ? formatDistanceToNow(new Date(flag.updated_at), { addSuffix: true })
                          : "—"}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Edit Dialog */}
      <Dialog open={!!editingFlag} onOpenChange={(open) => !open && closeEditDialog()}>
        <DialogContent className="max-w-[calc(100vw-32px)] sm:max-w-lg">
          <DialogHeader>
            <DialogTitle className="text-base sm:text-lg break-all">
              Edit Flag: <span className="font-mono text-sm sm:text-base">{editingFlag?.key}</span>
            </DialogTitle>
            <DialogDescription className="text-xs sm:text-sm">
              {editingFlag?.description || "Modify the flag value. A reason is required."}
            </DialogDescription>
          </DialogHeader>
          
          <div className="space-y-3 sm:space-y-4 py-3 sm:py-4">
            <div className="space-y-1.5 sm:space-y-2">
              <Label className="text-xs sm:text-sm">Value (JSON)</Label>
              <Textarea
                value={editValue}
                onChange={(e) => setEditValue(e.target.value)}
                className="font-mono text-xs sm:text-sm min-h-[80px] sm:min-h-[100px]"
                placeholder='true, false, {"key": "value"}, etc.'
              />
            </div>
            
            <div className="space-y-1.5 sm:space-y-2">
              <Label className="text-xs sm:text-sm">Reason for change *</Label>
              <Input
                value={editReason}
                onChange={(e) => setEditReason(e.target.value)}
                placeholder="Why are you making this change?"
                className="text-sm"
              />
            </div>
          </div>

          <DialogFooter className="flex-col sm:flex-row gap-2 sm:gap-0">
            <Button variant="outline" onClick={closeEditDialog} disabled={saving} className="w-full sm:w-auto">
              Cancel
            </Button>
            <Button onClick={handleSave} disabled={saving || !editReason.trim()} className="w-full sm:w-auto">
              {saving ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : null}
              Save Changes
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
