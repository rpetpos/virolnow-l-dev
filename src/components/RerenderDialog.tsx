/**
 * @fileoverview Re-render Dialog Component
 * 
 * Smart dialog for re-rendering videos with multiple options based on context:
 * - Re-render all videos
 * - Re-render failed videos only
 * - Re-render specific videos (selection)
 * - Re-render latest generation only
 */

import { useState, useMemo } from 'react';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Label } from '@/components/ui/label';
import { RefreshCw, AlertCircle, CheckCircle2, Loader2, Video } from 'lucide-react';

interface EditPlan {
  id: string;
  variant_label: string | null;
  created_at: string;
}

interface Output {
  id: string;
  edit_plan_id: string;
  status: string;
  created_at: string;
  rendered_url?: string | null;
}

interface RerenderDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  editPlans: EditPlan[];
  outputs: Output[];
  onRender: (planIds: string[]) => Promise<void>;
  isRendering: boolean;
}

export function RerenderDialog({ 
  open, 
  onOpenChange, 
  editPlans, 
  outputs, 
  onRender,
  isRendering 
}: RerenderDialogProps) {
  const [selectedPlanIds, setSelectedPlanIds] = useState<Set<string>>(new Set());
  const [mode, setMode] = useState<'options' | 'select'>('options');

  // Calculate output states for each plan
  const planStates = useMemo(() => {
    return editPlans.map(plan => {
      const planOutputs = outputs.filter(o => o.edit_plan_id === plan.id);
      const latestOutput = planOutputs.sort((a, b) => 
        new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
      )[0];
      
      return {
        plan,
        latestOutput,
        status: latestOutput?.status || 'none',
        hasOutput: !!latestOutput,
        isReady: latestOutput?.status === 'ready',
        isFailed: latestOutput?.status === 'failed',
        isRendering: latestOutput?.status === 'rendering' || latestOutput?.status === 'pending'
      };
    });
  }, [editPlans, outputs]);

  // Calculate summary stats
  const stats = useMemo(() => {
    const total = planStates.length;
    const ready = planStates.filter(p => p.isReady).length;
    const failed = planStates.filter(p => p.isFailed).length;
    const rendering = planStates.filter(p => p.isRendering).length;
    const notRendered = planStates.filter(p => !p.hasOutput).length;
    
    return { total, ready, failed, rendering, notRendered };
  }, [planStates]);

  // Get variant label for display
  const getVariantLabel = (plan: EditPlan, index: number) => {
    const label = plan.variant_label || '';
    const shortLabel = label
      .replace(/^variant[_\s-]*/i, '')
      .replace(/^_+/, '')
      .trim() || String.fromCharCode(65 + index);
    return `Video ${shortLabel}`;
  };

  // Handle quick action buttons - close dialog immediately, don't await render
  const handleRenderAll = () => {
    const allIds = editPlans.map(p => p.id);
    onOpenChange(false); // Close immediately for instant feedback
    onRender(allIds); // Fire and forget - parent handles optimistic UI
  };

  const handleRenderFailed = () => {
    const failedIds = planStates.filter(p => p.isFailed).map(p => p.plan.id);
    onOpenChange(false); // Close immediately for instant feedback
    onRender(failedIds); // Fire and forget - parent handles optimistic UI
  };

  const handleRenderSelected = () => {
    if (selectedPlanIds.size === 0) return;
    onOpenChange(false); // Close immediately for instant feedback
    onRender(Array.from(selectedPlanIds)); // Fire and forget - parent handles optimistic UI
  };

  // Toggle individual plan selection
  const togglePlan = (planId: string) => {
    setSelectedPlanIds(prev => {
      const next = new Set(prev);
      if (next.has(planId)) {
        next.delete(planId);
      } else {
        next.add(planId);
      }
      return next;
    });
  };

  // Select all / none helpers
  const selectAll = () => {
    setSelectedPlanIds(new Set(editPlans.map(p => p.id)));
  };

  const selectNone = () => {
    setSelectedPlanIds(new Set());
  };

  // Reset state when dialog opens
  const handleOpenChange = (newOpen: boolean) => {
    if (newOpen) {
      setMode('options');
      setSelectedPlanIds(new Set());
    }
    onOpenChange(newOpen);
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <RefreshCw className="h-5 w-5 text-primary" />
            Re-render Videos
          </DialogTitle>
          <DialogDescription>
            {stats.total} video{stats.total !== 1 ? 's' : ''} available
            {stats.failed > 0 && ` · ${stats.failed} failed`}
            {stats.rendering > 0 && ` · ${stats.rendering} rendering`}
          </DialogDescription>
        </DialogHeader>

        {mode === 'options' ? (
          <div className="space-y-3 py-2">
            {/* Re-render All */}
            <Button
              variant="outline"
              className="w-full justify-start h-auto py-3 px-4"
              onClick={handleRenderAll}
              disabled={isRendering}
            >
              <div className="flex items-center gap-3 w-full">
                <div className="h-9 w-9 rounded-lg bg-primary/10 flex items-center justify-center flex-shrink-0">
                  <RefreshCw className="h-4 w-4 text-primary" />
                </div>
                <div className="text-left flex-1">
                  <p className="font-medium text-sm">Re-render All</p>
                  <p className="text-xs text-muted-foreground">
                    Re-render all {stats.total} video{stats.total !== 1 ? 's' : ''}
                  </p>
                </div>
              </div>
            </Button>

            {/* Re-render Failed Only - Only show if there are failed outputs */}
            {stats.failed > 0 && (
              <Button
                variant="outline"
                className="w-full justify-start h-auto py-3 px-4 border-destructive/30 hover:border-destructive/50"
                onClick={handleRenderFailed}
                disabled={isRendering}
              >
                <div className="flex items-center gap-3 w-full">
                  <div className="h-9 w-9 rounded-lg bg-destructive/10 flex items-center justify-center flex-shrink-0">
                    <AlertCircle className="h-4 w-4 text-destructive" />
                  </div>
                  <div className="text-left flex-1">
                    <p className="font-medium text-sm">Re-render Failed</p>
                    <p className="text-xs text-muted-foreground">
                      Retry {stats.failed} failed video{stats.failed !== 1 ? 's' : ''}
                    </p>
                  </div>
                </div>
              </Button>
            )}

            {/* Select Specific - Only show if multiple plans */}
            {stats.total > 1 && (
              <Button
                variant="outline"
                className="w-full justify-start h-auto py-3 px-4"
                onClick={() => setMode('select')}
                disabled={isRendering}
              >
                <div className="flex items-center gap-3 w-full">
                  <div className="h-9 w-9 rounded-lg bg-secondary flex items-center justify-center flex-shrink-0">
                    <Video className="h-4 w-4 text-foreground" />
                  </div>
                  <div className="text-left flex-1">
                    <p className="font-medium text-sm">Select Specific</p>
                    <p className="text-xs text-muted-foreground">
                      Choose which videos to re-render
                    </p>
                  </div>
                </div>
              </Button>
            )}
          </div>
        ) : (
          <div className="space-y-4 py-2">
            {/* Selection Controls */}
            <div className="flex items-center justify-between text-xs">
              <span className="text-muted-foreground">
                {selectedPlanIds.size} of {stats.total} selected
              </span>
              <div className="flex gap-2">
                <Button variant="ghost" size="sm" className="h-7 px-2 text-xs" onClick={selectAll}>
                  Select All
                </Button>
                <Button variant="ghost" size="sm" className="h-7 px-2 text-xs" onClick={selectNone}>
                  Clear
                </Button>
              </div>
            </div>

            {/* Plan List */}
            <div className="space-y-2 max-h-[280px] overflow-y-auto pr-1">
              {planStates.map((ps, index) => (
                <label
                  key={ps.plan.id}
                  className={`flex items-center gap-3 p-3 rounded-lg border cursor-pointer transition-colors ${
                    selectedPlanIds.has(ps.plan.id)
                      ? 'border-primary/50 bg-primary/5'
                      : 'border-border/50 hover:border-border'
                  }`}
                >
                  <Checkbox
                    checked={selectedPlanIds.has(ps.plan.id)}
                    onCheckedChange={() => togglePlan(ps.plan.id)}
                  />
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-medium truncate">
                      {getVariantLabel(ps.plan, index)}
                    </p>
                    <p className="text-xs text-muted-foreground flex items-center gap-1.5">
                      {ps.isReady && (
                        <>
                          <CheckCircle2 className="h-3 w-3 text-success" />
                          Ready
                        </>
                      )}
                      {ps.isFailed && (
                        <>
                          <AlertCircle className="h-3 w-3 text-destructive" />
                          Failed
                        </>
                      )}
                      {ps.isRendering && (
                        <>
                          <Loader2 className="h-3 w-3 animate-spin" />
                          Rendering
                        </>
                      )}
                      {!ps.hasOutput && 'Not rendered'}
                    </p>
                  </div>
                </label>
              ))}
            </div>

            {/* Action Buttons */}
            <DialogFooter className="gap-2 sm:gap-2">
              <Button
                variant="outline"
                onClick={() => setMode('options')}
                disabled={isRendering}
              >
                Back
              </Button>
              <Button
                onClick={handleRenderSelected}
                disabled={selectedPlanIds.size === 0 || isRendering}
              >
                {isRendering ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin mr-1.5" />
                    Starting...
                  </>
                ) : (
                  <>
                    <RefreshCw className="h-4 w-4 mr-1.5" />
                    Re-render {selectedPlanIds.size > 0 ? `(${selectedPlanIds.size})` : ''}
                  </>
                )}
              </Button>
            </DialogFooter>
          </div>
        )}

        {/* Footer for options mode */}
        {mode === 'options' && (
          <DialogFooter>
            <Button variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  );
}
