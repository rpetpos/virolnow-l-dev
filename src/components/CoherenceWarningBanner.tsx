/**
 * CoherenceWarningBanner
 * 
 * Displays a warning when content coherence check detects a mismatch
 * between clip content and CTA/goal. Shows in soft mode (Phase 3 Step 1).
 * 
 * When hard blocking is enabled (Step 2), this becomes part of a dialog
 * that requires user action to proceed.
 */

import { AlertTriangle, X, ChevronDown, ChevronUp } from 'lucide-react';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

export interface CoherenceResult {
  score: number;
  pass: boolean;
  clip_subjects: string[];
  cta_keywords: string[];
  cta_text: string;
  goal_type: string;
  warning: string | null;
  should_block: boolean;
  block_reason: string;
  is_generic_cta: boolean;
  checked_at: string;
}

interface CoherenceWarningBannerProps {
  coherenceResult: CoherenceResult | null;
  onDismiss?: () => void;
  className?: string;
}

export function CoherenceWarningBanner({ 
  coherenceResult, 
  onDismiss,
  className 
}: CoherenceWarningBannerProps) {
  const [expanded, setExpanded] = useState(false);
  const [dismissed, setDismissed] = useState(false);

  // Don't show if no result, passed, dismissed, or generic CTA (informational only)
  if (!coherenceResult || coherenceResult.pass || dismissed || coherenceResult.is_generic_cta) {
    return null;
  }

  const handleDismiss = () => {
    setDismissed(true);
    onDismiss?.();
  };

  const scorePercent = Math.round(coherenceResult.score * 100);

  return (
    <div 
      className={cn(
        "relative rounded-lg border border-yellow-500/30 bg-yellow-500/10 p-4",
        className
      )}
    >
      {/* Header */}
      <div className="flex items-start gap-3">
        <AlertTriangle className="h-5 w-5 text-yellow-500 shrink-0 mt-0.5" />
        <div className="flex-1 min-w-0">
          <div className="flex items-center justify-between gap-2">
            <h4 className="text-sm font-medium text-yellow-500">
              Content Mismatch Detected
            </h4>
            <div className="flex items-center gap-1">
              <Button
                variant="ghost"
                size="sm"
                className="h-6 w-6 p-0 text-muted-foreground hover:text-foreground"
                onClick={() => setExpanded(!expanded)}
              >
                {expanded ? (
                  <ChevronUp className="h-4 w-4" />
                ) : (
                  <ChevronDown className="h-4 w-4" />
                )}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                className="h-6 w-6 p-0 text-muted-foreground hover:text-foreground"
                onClick={handleDismiss}
              >
                <X className="h-4 w-4" />
              </Button>
            </div>
          </div>
          
          <p className="text-sm text-muted-foreground mt-1">
            {coherenceResult.warning || 
              `Your clips and CTA have only ${scorePercent}% overlap. This may affect video coherence.`}
          </p>
        </div>
      </div>

      {/* Expanded Details */}
      {expanded && (
        <div className="mt-4 pt-4 border-t border-yellow-500/20 space-y-3">
          {/* Score */}
          <div className="flex items-center gap-2">
            <span className="text-xs text-muted-foreground w-24">Match Score:</span>
            <div className="flex-1 h-2 bg-muted rounded-full overflow-hidden">
              <div 
                className={cn(
                  "h-full rounded-full transition-all",
                  scorePercent < 15 ? "bg-red-500" : 
                  scorePercent < 30 ? "bg-yellow-500" : "bg-green-500"
                )}
                style={{ width: `${scorePercent}%` }}
              />
            </div>
            <span className="text-xs font-medium w-8">{scorePercent}%</span>
          </div>

          {/* Clip Subjects */}
          {coherenceResult.clip_subjects.length > 0 && (
            <div>
              <span className="text-xs text-muted-foreground">Detected in clips:</span>
              <div className="flex flex-wrap gap-1 mt-1">
                {coherenceResult.clip_subjects.slice(0, 8).map((subject, i) => (
                  <span 
                    key={i}
                    className="px-2 py-0.5 text-xs bg-muted rounded-full text-muted-foreground"
                  >
                    {subject}
                  </span>
                ))}
                {coherenceResult.clip_subjects.length > 8 && (
                  <span className="px-2 py-0.5 text-xs text-muted-foreground">
                    +{coherenceResult.clip_subjects.length - 8} more
                  </span>
                )}
              </div>
            </div>
          )}

          {/* CTA Keywords */}
          {coherenceResult.cta_keywords.length > 0 && (
            <div>
              <span className="text-xs text-muted-foreground">Keywords in CTA:</span>
              <div className="flex flex-wrap gap-1 mt-1">
                {coherenceResult.cta_keywords.slice(0, 8).map((keyword, i) => (
                  <span 
                    key={i}
                    className="px-2 py-0.5 text-xs bg-primary/20 rounded-full text-primary"
                  >
                    {keyword}
                  </span>
                ))}
              </div>
            </div>
          )}

          {/* Suggestions */}
          <div className="text-xs text-muted-foreground pt-2 border-t border-yellow-500/20">
            <strong>Suggestions:</strong>
            <ul className="list-disc list-inside mt-1 space-y-0.5">
              <li>Upload clips that show content related to your CTA</li>
              <li>Adjust your CTA to match what's shown in the clips</li>
              <li>Use more generic CTAs like "Learn more" or "Get started"</li>
            </ul>
          </div>
        </div>
      )}
    </div>
  );
}
