/**
 * @fileoverview Pipeline & Styles Admin Tab
 * 
 * Displays the 3-stage video editing pipeline overview and manages Logic Sets (creative styles).
 */

import React, { useEffect, useState, useCallback } from "react";
import { useAdminApi } from "@/hooks/useAdminApi";
import { Loader2, AlertTriangle, Layers, Plus, Check, X, RefreshCw, Eye, Pencil, Trash2, Star, Play, Clock, AlertCircle, Sparkles, FileText, Video } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Separator } from "@/components/ui/separator";
import { formatDistanceToNow } from "date-fns";
import { useAdminRole } from "@/hooks/useAdminRole";

interface LogicSet {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  raw_logic: string;
  processed_logic: Record<string, unknown> | null;
  processing_status: string;
  processing_error: string | null;
  is_active: boolean;
  is_default: boolean;
  needs_review: boolean;
  version: number;
  created_at: string;
  updated_at: string;
}

interface LogicSetVersion {
  id: string;
  logic_set_id: string;
  version: number;
  raw_logic: string;
  processed_logic: Record<string, unknown> | null;
  created_at: string;
  created_by: string | null;
}

export function PipelineStylesTab() {
  const { call } = useAdminApi();
  const { isSuperAdmin } = useAdminRole();
  const [loading, setLoading] = useState(true);
  const [logicSets, setLogicSets] = useState<LogicSet[]>([]);
  const [error, setError] = useState<string | null>(null);
  
  // Editor state
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingSet, setEditingSet] = useState<LogicSet | null>(null);
  const [editName, setEditName] = useState("");
  const [editDescription, setEditDescription] = useState("");
  const [editRawLogic, setEditRawLogic] = useState("");
  const [saving, setSaving] = useState(false);
  const [processing, setProcessing] = useState(false);

  const fetchLogicSets = useCallback(async () => {
    setLoading(true);
    setError(null);

    const res = await call<{ logic_sets: LogicSet[] }>("get_logic_sets");
    
    if (res.error) {
      setError(res.error);
    } else if (res.data?.logic_sets) {
      setLogicSets(res.data.logic_sets);
    }
    
    setLoading(false);
  }, [call]);

  useEffect(() => {
    fetchLogicSets();
  }, [fetchLogicSets]);

  const handleCreate = () => {
    setEditingSet(null);
    setEditName("");
    setEditDescription("");
    setEditRawLogic(`STYLE: New Style
DESCRIPTION: Describe your creative direction here.

GLOBAL RULES:
- Energy arc: rising
- Max segment duration: 8s
- Timing overlap: not allowed
- Voiceover: supplement only when essential context missing
- Captions: always on

BEATS:
1) Hook (0-10%)
   MUST: High energy opening
   PREFER: Face close-ups, strong emotion
   
2) Main Content (10-85%)
   MUST: Clear product demonstration
   PREFER: Transformation moments
   
3) CTA (85-100%)
   MUST: Clear call to action
   PREFER: Urgency, direct address`);
    setEditorOpen(true);
  };

  const handleEdit = (set: LogicSet) => {
    setEditingSet(set);
    setEditName(set.name);
    setEditDescription(set.description || "");
    setEditRawLogic(set.raw_logic);
    setEditorOpen(true);
  };

  const handleSave = async () => {
    if (!editName.trim() || !editRawLogic.trim()) return;
    
    setSaving(true);
    
    const action = editingSet ? "update_logic_set" : "create_logic_set";
    const payload = editingSet
      ? { logic_set_id: editingSet.id, name: editName, description: editDescription, raw_logic: editRawLogic }
      : { name: editName, description: editDescription, raw_logic: editRawLogic };
    
    const res = await call<{ logic_set: LogicSet }>(action, payload);
    
    if (res.error) {
      setError(res.error);
    } else {
      await fetchLogicSets();
      setEditorOpen(false);
    }
    
    setSaving(false);
  };

  const handleProcess = async () => {
    if (!editingSet) return;
    
    setProcessing(true);
    
    const res = await call<{ success: boolean }>("process_logic_set", {
      logic_set_id: editingSet.id,
      raw_logic: editRawLogic,
    });
    
    if (res.error) {
      setError(res.error);
    } else {
      await fetchLogicSets();
    }
    
    setProcessing(false);
  };

  const handleActivate = async (set: LogicSet, activate: boolean) => {
    const action = activate ? "activate_logic_set" : "deactivate_logic_set";
    const res = await call<{ success: boolean }>(action, { logic_set_id: set.id });
    
    if (res.error) {
      setError(res.error);
    } else {
      await fetchLogicSets();
    }
  };

  const handleSetDefault = async (set: LogicSet) => {
    const res = await call<{ success: boolean }>("set_default_logic_set", { logic_set_id: set.id });
    
    if (res.error) {
      setError(res.error);
    } else {
      await fetchLogicSets();
    }
  };

  const handleDelete = async (set: LogicSet) => {
    if (!confirm(`Delete "${set.name}"? This cannot be undone.`)) return;
    
    const res = await call<{ success: boolean }>("delete_logic_set", { logic_set_id: set.id });
    
    if (res.error) {
      setError(res.error);
    } else {
      await fetchLogicSets();
    }
  };

  const getStatusBadge = (set: LogicSet) => {
    if (set.processing_status === "processing") {
      return <Badge variant="secondary" className="gap-1"><Loader2 className="h-3 w-3 animate-spin" />Processing</Badge>;
    }
    if (set.processing_status === "error") {
      return <Badge variant="destructive" className="gap-1"><AlertCircle className="h-3 w-3" />Error</Badge>;
    }
    if (set.needs_review) {
      return <Badge variant="outline" className="gap-1 border-yellow-500/50 text-yellow-600"><AlertTriangle className="h-3 w-3" />Review</Badge>;
    }
    if (set.processing_status === "ready") {
      return <Badge variant="secondary" className="gap-1 bg-green-500/10 text-green-600 border-green-500/30"><Check className="h-3 w-3" />Ready</Badge>;
    }
    return <Badge variant="outline">Draft</Badge>;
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
            <span>Failed to load: {error}</span>
          </div>
          <Button variant="outline" onClick={fetchLogicSets} className="mt-4">
            <RefreshCw className="h-4 w-4 mr-2" />
            Retry
          </Button>
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="space-y-6">
      {/* Pipeline Overview */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base flex items-center gap-2">
            <Layers className="h-4 w-4" />
            Video Pipeline
          </CardTitle>
          <CardDescription>3-stage AI-powered video creation</CardDescription>
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="rounded-lg bg-muted/50 p-4 space-y-2">
              <div className="flex items-center gap-2">
                <div className="h-8 w-8 rounded-full bg-primary/10 flex items-center justify-center">
                  <Eye className="h-4 w-4 text-primary" />
                </div>
                <div>
                  <div className="font-medium text-sm">Stage 1: Analysis</div>
                  <div className="text-xs text-muted-foreground">Vertex AI Gemini</div>
                </div>
              </div>
              <p className="text-xs text-muted-foreground">
                Extracts segments, intensity, speakers, products, and visual elements from raw clips.
              </p>
            </div>
            
            <div className="rounded-lg bg-muted/50 p-4 space-y-2">
              <div className="flex items-center gap-2">
                <div className="h-8 w-8 rounded-full bg-primary/10 flex items-center justify-center">
                  <FileText className="h-4 w-4 text-primary" />
                </div>
                <div>
                  <div className="font-medium text-sm">Stage 2: Planning</div>
                  <div className="text-xs text-muted-foreground">Vertex AI Gemini</div>
                </div>
              </div>
              <p className="text-xs text-muted-foreground">
                Creates edit plans using <strong>Logic Sets</strong> (creative styles) to guide segment selection.
              </p>
            </div>
            
            <div className="rounded-lg bg-muted/50 p-4 space-y-2">
              <div className="flex items-center gap-2">
                <div className="h-8 w-8 rounded-full bg-primary/10 flex items-center justify-center">
                  <Video className="h-4 w-4 text-primary" />
                </div>
                <div>
                  <div className="font-medium text-sm">Stage 3: Render</div>
                  <div className="text-xs text-muted-foreground">Custom Compositor</div>
                </div>
              </div>
              <p className="text-xs text-muted-foreground">
                Renders final videos with transitions, captions, and optional voiceover.
              </p>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Logic Sets (Styles) */}
      <Card>
        <CardHeader className="pb-3">
          <div className="flex items-center justify-between">
            <div>
              <CardTitle className="text-base flex items-center gap-2">
                <Sparkles className="h-4 w-4" />
                Styles (Logic Sets)
              </CardTitle>
              <CardDescription>Creative direction templates for Stage 2</CardDescription>
            </div>
            {isSuperAdmin && (
              <Button size="sm" onClick={handleCreate}>
                <Plus className="h-4 w-4 mr-1" />
                Create
              </Button>
            )}
          </div>
        </CardHeader>
        <CardContent>
          {logicSets.length === 0 ? (
            <div className="text-center py-8 text-muted-foreground">
              No styles configured yet.
            </div>
          ) : (
            <div className="grid gap-3">
              {logicSets.map((set) => (
                <div
                  key={set.id}
                  className="rounded-lg border bg-card p-4 space-y-3"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-medium">{set.name}</span>
                        {set.is_default && (
                          <Badge variant="secondary" className="gap-1 bg-yellow-500/10 text-yellow-600 border-yellow-500/30">
                            <Star className="h-3 w-3 fill-current" />
                            Default
                          </Badge>
                        )}
                        {set.is_active ? (
                          <Badge variant="secondary" className="gap-1 bg-green-500/10 text-green-600 border-green-500/30">
                            <Check className="h-3 w-3" />
                            Active
                          </Badge>
                        ) : (
                          <Badge variant="outline" className="gap-1 text-muted-foreground">
                            <X className="h-3 w-3" />
                            Inactive
                          </Badge>
                        )}
                        {getStatusBadge(set)}
                      </div>
                      {set.description && (
                        <p className="text-sm text-muted-foreground mt-1 line-clamp-2">{set.description}</p>
                      )}
                      <div className="flex items-center gap-3 mt-2 text-xs text-muted-foreground">
                        <span>v{set.version}</span>
                        <span>•</span>
                        <span>Updated {formatDistanceToNow(new Date(set.updated_at), { addSuffix: true })}</span>
                      </div>
                    </div>
                    
                    {isSuperAdmin && (
                      <div className="flex items-center gap-1">
                        <Button variant="ghost" size="icon" className="h-8 w-8" onClick={() => handleEdit(set)}>
                          <Pencil className="h-4 w-4" />
                        </Button>
                        {!set.is_default && (
                          <Button variant="ghost" size="icon" className="h-8 w-8" onClick={() => handleSetDefault(set)}>
                            <Star className="h-4 w-4" />
                          </Button>
                        )}
                        <Switch
                          checked={set.is_active}
                          onCheckedChange={(checked) => handleActivate(set, checked)}
                          className="ml-2"
                        />
                        {!set.is_default && (
                          <Button variant="ghost" size="icon" className="h-8 w-8 text-destructive hover:text-destructive" onClick={() => handleDelete(set)}>
                            <Trash2 className="h-4 w-4" />
                          </Button>
                        )}
                      </div>
                    )}
                  </div>
                  
                  {set.processing_error && (
                    <div className="text-xs text-destructive bg-destructive/10 rounded p-2">
                      {set.processing_error}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Editor Sheet */}
      <Sheet open={editorOpen} onOpenChange={setEditorOpen}>
        <SheetContent className="w-full sm:max-w-xl overflow-y-auto">
          <SheetHeader>
            <SheetTitle>{editingSet ? "Edit Style" : "Create Style"}</SheetTitle>
            <SheetDescription>
              Define creative direction for Stage 2 plan generation.
            </SheetDescription>
          </SheetHeader>
          
          <div className="space-y-4 mt-6">
            <div className="space-y-2">
              <Label>Name</Label>
              <Input
                value={editName}
                onChange={(e) => setEditName(e.target.value)}
                placeholder="Direct Response Classic"
              />
            </div>
            
            <div className="space-y-2">
              <Label>Description</Label>
              <Textarea
                value={editDescription}
                onChange={(e) => setEditDescription(e.target.value)}
                placeholder="Brief description of this style..."
                rows={2}
              />
            </div>
            
            <Separator />
            
            <div className="space-y-2">
              <Label>Creative Direction (Raw Logic)</Label>
              <Textarea
                value={editRawLogic}
                onChange={(e) => setEditRawLogic(e.target.value)}
                placeholder="STYLE: Name&#10;DESCRIPTION: ...&#10;&#10;GLOBAL RULES:&#10;- Energy arc: rising&#10;..."
                rows={16}
                className="font-mono text-xs"
              />
              <p className="text-xs text-muted-foreground">
                Use natural language. AI will parse this into structured rules.
              </p>
            </div>
            
            <div className="flex gap-2 pt-4">
              <Button onClick={handleSave} disabled={saving || !editName.trim() || !editRawLogic.trim()}>
                {saving && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
                {editingSet ? "Save Changes" : "Create Style"}
              </Button>
              
              {editingSet && (
                <Button variant="outline" onClick={handleProcess} disabled={processing}>
                  {processing && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
                  <Play className="h-4 w-4 mr-2" />
                  Process with AI
                </Button>
              )}
            </div>
            
            {editingSet?.processed_logic && (
              <>
                <Separator />
                <div className="space-y-2">
                  <Label>Processed Output</Label>
                  <ScrollArea className="h-48 rounded border bg-muted/30 p-3">
                    <pre className="text-xs font-mono whitespace-pre-wrap">
                      {JSON.stringify(editingSet.processed_logic, null, 2)}
                    </pre>
                  </ScrollArea>
                </div>
              </>
            )}
          </div>
        </SheetContent>
      </Sheet>
    </div>
  );
}
