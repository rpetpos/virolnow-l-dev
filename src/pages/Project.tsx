/**
 * @fileoverview Project Detail Page Component
 * 
 * This is the main project management interface for ViralNow. It provides:
 * - Video clip upload and management (direct to Google Cloud Storage)
 * - Project brief configuration (video type, platform, duration, tone, CTA)
 * - Three-stage AI processing pipeline:
 *   - Stage 1: Clip Analysis (Vertex AI Gemini) - analyzes visual content of clips
 *   - Stage 2: Plan Generation (Vertex AI Gemini) - creates edit plans from analysis
 *   - Stage 3: Video Rendering (Shotstack) - renders final videos with voiceover
 * 
 * @module pages/Project
 * @requires react - Core React hooks for state and effects
 * @requires react-router-dom - For navigation and URL params
 * @requires @tanstack/react-query - For data fetching and caching
 * @requires @/integrations/supabase/client - Supabase client for database operations
 * 
 * @security All database operations are protected by RLS policies
 * @security JWT tokens are verified server-side in edge functions
 * @security File uploads use signed URLs for secure GCS access
 */

import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import type { RealtimeChannel } from '@supabase/supabase-js';
import JSZip from 'jszip';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { Progress } from '@/components/ui/progress';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Switch } from '@/components/ui/switch';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { useToast } from '@/hooks/use-toast';
import { markRelatedNotificationsAsSeen } from '@/hooks/use-notification-history';
import { Upload, Loader2, Film, Zap, Play, FileVideo, Trash2, CheckCircle2, CloudUpload, AlertCircle, Video, ExternalLink, Sparkles, RefreshCw, Download, X, ChevronRight, ChevronDown, FileText, FolderDown, RotateCcw } from 'lucide-react';
import { PageHeader } from '@/components/PageHeader';
import viralnowLogo from '@/assets/viralnow-logo.png';
import zapLogo from '@/assets/zap-logo.png';
import { VideoThumbnail } from '@/components/VideoThumbnail';
import { RerenderDialog } from '@/components/RerenderDialog';
import { saveBriefToCache } from '@/components/settings/BriefCacheSettings';
import ProjectSubtitleSettings from '@/components/ProjectSubtitleSettings';
import type { SubtitleSettingsData } from '@/components/settings/SubtitleSettings';
import { CoherenceWarningBanner, type CoherenceResult } from '@/components/CoherenceWarningBanner';
import { useUploadQueue } from '@/hooks/useUploadQueue';
import { 
  LIMITS, 
  validateVideoFile, 
  validateClipCount,
  targetDurationSchema,
  numVariantsSchema,
  ctaSchema,
  sanitizeString
} from '@/lib/validation';

/**
 * Tracks the progress of a single file upload operation
 * 
 * @interface UploadProgress
 * @property {string} clipId - Database ID of the clip record (assigned after creation)
 * @property {string} filename - Original filename of the uploaded video
 * @property {number} progress - Upload progress percentage (0-100)
 * @property {'pending' | 'uploading' | 'complete' | 'error'} status - Current upload state
 * @property {string} [error] - Error message if upload failed
 */
interface UploadProgress {
  clipId: string;
  filename: string;
  progress: number;
  status: 'pending' | 'uploading' | 'complete' | 'error' | 'cancelled';
  error?: string;
  uploadedBytes?: number;
  totalBytes?: number;
}

/**
 * Stores upload state for cancel functionality
 */
interface UploadState {
  file: File;
  uploadUrl: string;
  uploadedBytes: number;
  abortController: AbortController;
  isCancelled: boolean;
}

/**
 * Calculates estimated time remaining for video analysis based on file size
 * Uses heuristic: ~2 minutes per 100MB for Gemini analysis
 * 
 * @param {number | null} fileSizeBytes - File size in bytes
 * @returns {string} Human-readable ETA string
 */
function calculateAnalysisETA(fileSizeBytes: number | null | undefined): string {
  if (!fileSizeBytes || fileSizeBytes <= 0) return '';
  
  // Heuristic: ~2 minutes per 100MB (based on observed Gemini analysis times)
  const MB = fileSizeBytes / (1024 * 1024);
  const estimatedMinutes = Math.max(1, Math.ceil((MB / 100) * 2));
  
  if (estimatedMinutes <= 1) return '~1 min';
  if (estimatedMinutes < 60) return `~${estimatedMinutes} min`;
  const hours = Math.floor(estimatedMinutes / 60);
  const mins = estimatedMinutes % 60;
  return mins > 0 ? `~${hours}h ${mins}m` : `~${hours}h`;
}

/**
 * Project Detail Page Component
 * 
 * Main interface for managing a single video editing project. Handles the complete
 * workflow from raw clip upload through AI analysis to final video rendering.
 * 
 * @component
 * @returns {JSX.Element} The project detail page UI
 * 
 * @example
 * // Route: /project/:id
 * <Route path="/project/:id" element={<ProtectedRoute><Project /></ProtectedRoute>} />
 */
export default function Project() {
  // =============================================
  // ROUTING & NAVIGATION
  // =============================================
  
  /** Project ID from URL parameters */
  const { id } = useParams<{ id: string }>();
  
  /** React Router navigation function */
  const navigate = useNavigate();
  
  /** Toast notification hook for user feedback */
  const { toast } = useToast();
  
  /** React Query client for cache invalidation */
  const queryClient = useQueryClient();
  
  // =============================================
  // LOCAL STATE
  // =============================================
  
  /** Whether a file upload is currently in progress */
  const [uploading, setUploading] = useState(false);
  
  /** Progress tracking for all files being uploaded (local session only) */
  const [uploadProgress, setUploadProgress] = useState<UploadProgress[]>([]);
  
  /** Stores upload state for each file (for pause/resume/cancel) */
  const uploadStatesRef = useRef<Map<number, UploadState>>(new Map());
  
  /** Completed uploads counter for consolidated toast */
  const completedUploadsRef = useRef<{ success: number; failed: number; total: number }>({ success: 0, failed: 0, total: 0 });
  
  /** Controls visibility of delete confirmation dialog */
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  
  /** Whether project deletion is in progress */
  const [deleting, setDeleting] = useState(false);

  /** Local state for brief text fields (saves on blur, not every keystroke) */
  const [localDuration, setLocalDuration] = useState<string>('');
  const [localVariants, setLocalVariants] = useState<string>('');
  const [localCTA, setLocalCTA] = useState<string>('');
  
  /** Selected output for video player */
  const [selectedOutputId, setSelectedOutputId] = useState<string | null>(null);
  
  /** Whether regenerate plans dialog is open */
  const [regenerateDialogOpen, setRegenerateDialogOpen] = useState(false);
  
  /** Whether redo choice dialog is open (asks user: use previous brief or customize) */
  const [redoChoiceDialogOpen, setRedoChoiceDialogOpen] = useState(false);
  
  /** Whether to delete old plans/outputs when regenerating */
  const [cleanupOldVersions, setCleanupOldVersions] = useState(false);
  
  /** Whether re-render dialog is open */
  const [rerenderDialogOpen, setRerenderDialogOpen] = useState(false);
  
  /** Whether delete versions confirmation dialog is open */
  const [deleteVersionsDialogOpen, setDeleteVersionsDialogOpen] = useState(false);
  
  /** Cancellation in progress for each stage */
  const [cancellingStage1, setCancellingStage1] = useState(false);
  const [cancellingStage2, setCancellingStage2] = useState(false);
  const [cancellingStage3, setCancellingStage3] = useState(false);
  
  /** Batch download state: { versionIndex: progress (0-100), downloadingVersionIndex: number | null } */
  const [batchDownloadProgress, setBatchDownloadProgress] = useState<number>(0);
  const [downloadingVersionIndex, setDownloadingVersionIndex] = useState<number | null>(null);
  
  /** Countdown state for each stage (null = not counting, 5-1 = counting, 0 = execute) */
  const [countdownStage1, setCountdownStage1] = useState<number | null>(null);
  const [countdownStage2, setCountdownStage2] = useState<number | null>(null);
  const [countdownStage3, setCountdownStage3] = useState<number | null>(null);
  const [countdownAutoProcess, setCountdownAutoProcess] = useState<number | null>(null);
  
  /** Stage selection dialog state for re-processing */
  const [stageSelectDialogOpen, setStageSelectDialogOpen] = useState(false);
  const [selectedStartStage, setSelectedStartStage] = useState<1 | 2 | 3>(1);
  
  /** Whether sections should be collapsed - persisted per project */
  const [clipsCollapsed, setClipsCollapsed] = useState<boolean | null>(() => {
    const stored = localStorage.getItem(`project-${id}-clipsCollapsed`);
    return stored !== null ? stored === 'true' : null;
  });
  const [briefCollapsed, setBriefCollapsed] = useState<boolean | null>(() => {
    const stored = localStorage.getItem(`project-${id}-briefCollapsed`);
    return stored !== null ? stored === 'true' : null;
  });
  
  /** Refs to store countdown interval IDs for cleanup */
  const countdownStage1Ref = useRef<ReturnType<typeof setInterval> | null>(null);
  const countdownStage2Ref = useRef<ReturnType<typeof setInterval> | null>(null);
  const countdownStage3Ref = useRef<ReturnType<typeof setInterval> | null>(null);
  const countdownAutoProcessRef = useRef<ReturnType<typeof setInterval> | null>(null);
  
  /** Refs to store pending execution functions (to call after countdown) */
  const pendingStage1ExecutionRef = useRef<(() => void) | null>(null);
  const pendingStage2ExecutionRef = useRef<(() => void) | null>(null);
  const pendingStage3ExecutionRef = useRef<(() => void) | null>(null);
  const pendingAutoProcessExecutionRef = useRef<(() => void) | null>(null);

  // =============================================
  // COUNTDOWN MANAGEMENT EFFECTS
  // =============================================
  
  /**
   * Cleanup countdown intervals on unmount
   */
  useEffect(() => {
    return () => {
      if (countdownStage1Ref.current) clearInterval(countdownStage1Ref.current);
      if (countdownStage2Ref.current) clearInterval(countdownStage2Ref.current);
      if (countdownStage3Ref.current) clearInterval(countdownStage3Ref.current);
      if (countdownAutoProcessRef.current) clearInterval(countdownAutoProcessRef.current);
    };
  }, []);
  
  /**
   * Stage 1 countdown effect - execute when reaches 0
   */
  useEffect(() => {
    if (countdownStage1 === 0) {
      // Clear interval
      if (countdownStage1Ref.current) {
        clearInterval(countdownStage1Ref.current);
        countdownStage1Ref.current = null;
      }
      setCountdownStage1(null);
      // Execute the pending function
      if (pendingStage1ExecutionRef.current) {
        pendingStage1ExecutionRef.current();
        pendingStage1ExecutionRef.current = null;
      }
    }
  }, [countdownStage1]);
  
  /**
   * Stage 2 countdown effect - execute when reaches 0
   */
  useEffect(() => {
    if (countdownStage2 === 0) {
      if (countdownStage2Ref.current) {
        clearInterval(countdownStage2Ref.current);
        countdownStage2Ref.current = null;
      }
      setCountdownStage2(null);
      if (pendingStage2ExecutionRef.current) {
        pendingStage2ExecutionRef.current();
        pendingStage2ExecutionRef.current = null;
      }
    }
  }, [countdownStage2]);
  
  /**
   * Stage 3 countdown effect - execute when reaches 0
   */
  useEffect(() => {
    if (countdownStage3 === 0) {
      if (countdownStage3Ref.current) {
        clearInterval(countdownStage3Ref.current);
        countdownStage3Ref.current = null;
      }
      setCountdownStage3(null);
      if (pendingStage3ExecutionRef.current) {
        pendingStage3ExecutionRef.current();
        pendingStage3ExecutionRef.current = null;
      }
    }
  }, [countdownStage3]);
  
  /**
   * Auto Process countdown effect - execute when reaches 0
   */
  useEffect(() => {
    if (countdownAutoProcess === 0) {
      if (countdownAutoProcessRef.current) {
        clearInterval(countdownAutoProcessRef.current);
        countdownAutoProcessRef.current = null;
      }
      setCountdownAutoProcess(null);
      if (pendingAutoProcessExecutionRef.current) {
        pendingAutoProcessExecutionRef.current();
        pendingAutoProcessExecutionRef.current = null;
      }
    }
  }, [countdownAutoProcess]);
  
  /**
   * Starts a 5-second countdown for Stage 1
   * User can cancel before execution to avoid costs
   */
  const startCountdownStage1 = useCallback((onExecute: () => void) => {
    // Clear any existing countdown
    if (countdownStage1Ref.current) clearInterval(countdownStage1Ref.current);
    
    // Store the pending execution
    pendingStage1ExecutionRef.current = onExecute;
    setCountdownStage1(5);
    
    // Start countdown
    countdownStage1Ref.current = setInterval(() => {
      setCountdownStage1(prev => prev !== null && prev > 0 ? prev - 1 : prev);
    }, 1000);
  }, []);
  
  /**
   * Cancels Stage 1 countdown before execution
   */
  const cancelCountdownStage1 = useCallback(() => {
    if (countdownStage1Ref.current) {
      clearInterval(countdownStage1Ref.current);
      countdownStage1Ref.current = null;
    }
    setCountdownStage1(null);
    pendingStage1ExecutionRef.current = null;
    toast({ title: 'Cancelled', description: 'Analysis cancelled before starting.' });
  }, [toast]);
  
  /**
   * Starts a 5-second countdown for Stage 2
   */
  const startCountdownStage2 = useCallback((onExecute: () => void) => {
    if (countdownStage2Ref.current) clearInterval(countdownStage2Ref.current);
    pendingStage2ExecutionRef.current = onExecute;
    setCountdownStage2(5);
    countdownStage2Ref.current = setInterval(() => {
      setCountdownStage2(prev => prev !== null && prev > 0 ? prev - 1 : prev);
    }, 1000);
  }, []);
  
  const cancelCountdownStage2 = useCallback(() => {
    if (countdownStage2Ref.current) {
      clearInterval(countdownStage2Ref.current);
      countdownStage2Ref.current = null;
    }
    setCountdownStage2(null);
    pendingStage2ExecutionRef.current = null;
    toast({ title: 'Cancelled', description: 'Plan generation cancelled before starting.' });
  }, [toast]);
  
  /**
   * Starts a 5-second countdown for Stage 3
   */
  const startCountdownStage3 = useCallback((onExecute: () => void) => {
    if (countdownStage3Ref.current) clearInterval(countdownStage3Ref.current);
    pendingStage3ExecutionRef.current = onExecute;
    setCountdownStage3(5);
    countdownStage3Ref.current = setInterval(() => {
      setCountdownStage3(prev => prev !== null && prev > 0 ? prev - 1 : prev);
    }, 1000);
  }, []);
  
  const cancelCountdownStage3 = useCallback(() => {
    if (countdownStage3Ref.current) {
      clearInterval(countdownStage3Ref.current);
      countdownStage3Ref.current = null;
    }
    setCountdownStage3(null);
    pendingStage3ExecutionRef.current = null;
    toast({ title: 'Cancelled', description: 'Render cancelled before starting.' });
  }, [toast]);
  
  /**
   * Starts a 5-second countdown for Auto Process
   */
  const startCountdownAutoProcess = useCallback((onExecute: () => void) => {
    if (countdownAutoProcessRef.current) clearInterval(countdownAutoProcessRef.current);
    pendingAutoProcessExecutionRef.current = onExecute;
    setCountdownAutoProcess(5);
    countdownAutoProcessRef.current = setInterval(() => {
      setCountdownAutoProcess(prev => prev !== null && prev > 0 ? prev - 1 : prev);
    }, 1000);
  }, []);
  
  const cancelCountdownAutoProcess = useCallback(() => {
    if (countdownAutoProcessRef.current) {
      clearInterval(countdownAutoProcessRef.current);
      countdownAutoProcessRef.current = null;
    }
    setCountdownAutoProcess(null);
    pendingAutoProcessExecutionRef.current = null;
    toast({ title: 'Cancelled', description: 'Auto process cancelled before starting.' });
  }, [toast]);
  
  /** Local state for brief editing in regenerate dialog */
  const [regenerateBrief, setRegenerateBrief] = useState({
    video_type: '',
    target_platform: '',
    target_duration_seconds: '',
    tone: '',
    call_to_action: '',
    num_variants: '',
    auto_balance_brightness: true
  });

  // =============================================
  // DATA FETCHING - PROJECT
  // =============================================
  
  /**
   * Fetches the current project's data from Supabase
   * Protected by RLS - only project owner can access
   */
  const { data: project, isLoading: projectLoading } = useQuery({
    queryKey: ['project', id],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('projects')
        .select('*')
        .eq('id', id)
        .maybeSingle();
      if (error) throw error;
      return data;
    },
  });

  // =============================================
  // DATA FETCHING - USER SETTINGS (for project subtitle overrides)
  // =============================================

  /**
   * Fetches user settings to check if project subtitle overrides are allowed
   */
  const { data: userSettings } = useQuery({
    queryKey: ['user-settings-project', project?.user_id],
    enabled: !!project?.user_id,
    queryFn: async () => {
      const { data, error } = await supabase
        .from('user_settings')
        .select('allow_project_subtitle_overrides, subtitle_settings, stage2_model')
        .eq('user_id', project!.user_id)
        .maybeSingle();
      if (error) throw error;
      return data;
    },
  });

  /**
   * Fetches active logic sets (video styles) for the style selector dropdown
   */
  const { data: logicSets } = useQuery({
    queryKey: ['logic-sets-active'],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('logic_sets')
        .select('id, name, slug, description, is_default')
        .eq('is_active', true)
        .eq('processing_status', 'ready')
        .order('is_default', { ascending: false })
        .order('name', { ascending: true });
      if (error) throw error;
      return data;
    },
  });

  // =============================================
  // DATA FETCHING - ALL ACTIVE JOBS (for parallel processing support)
  // =============================================
  
  /**
   * Fetches ALL active Stage 1 (clip analysis) jobs for this project
   * Enables parallel job tracking - multiple analysis batches can run simultaneously
   */
  const { data: stage1Jobs, refetch: refetchStage1Job } = useQuery({
    queryKey: ['stage1-jobs', id],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('jobs')
        .select('*')
        .eq('project_id', id)
        .eq('type', 'stage1')
        .order('created_at', { ascending: false });
      if (error) throw error;
      return data || [];
    },
    refetchInterval: (query) => {
      const jobs = query.state.data;
      const hasActive = jobs?.some(j => j.status === 'pending' || j.status === 'running');
      return hasActive ? 2000 : false;
    },
  });
  
  // Derived: most recent job for backward compatibility
  const stage1Job = stage1Jobs?.[0];
  // Active stage 1 jobs count
  const activeStage1Jobs = stage1Jobs?.filter(j => j.status === 'pending' || j.status === 'running') || [];

  // =============================================
  // HELPER - STUCK CLIP DETECTION
  // =============================================
  
  /**
   * Determines if a clip is truly stuck vs being processed by Reaper
   * Reaper marks clips as stuck after 120s without heartbeat,
   * so we use 90s threshold to detect stuck slightly earlier
   */
  const isClipTrulyStuck = (
    clip: { status: string; processing_heartbeat_at: string | null },
    hasActiveJobs: boolean,
    isAnalyzing: boolean,
    isAutoProcessing: boolean
  ): boolean => {
    if (clip.status !== 'analyzing') return false;
    if (hasActiveJobs || isAnalyzing || isAutoProcessing) return false;
    
    // Check heartbeat age - if recent, Reaper is processing it
    if (clip.processing_heartbeat_at) {
      const heartbeatAgeMs = Date.now() - new Date(clip.processing_heartbeat_at).getTime();
      const STALE_THRESHOLD_MS = 90 * 1000; // 90 seconds
      if (heartbeatAgeMs < STALE_THRESHOLD_MS) return false;
    }
    
    return true; // No recent heartbeat AND no active job = truly stuck
  };

  // =============================================
  // DATA FETCHING - CLIPS
  // =============================================
  
  /**
   * Fetches all video clips belonging to this project
   * Ordered by creation date (newest first)
   * Protected by RLS - only clips from user's projects are accessible
   */
  const { data: clips, isLoading: clipsLoading, refetch: refetchClips } = useQuery({
    queryKey: ['clips', id],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('clips')
        .select('*')
        .eq('project_id', id)
        .order('created_at', { ascending: false });
      if (error) throw error;
      return data;
    },
  });

  // =============================================
  // REAL-TIME SUBSCRIPTIONS - CLIPS STATUS
  // =============================================
  
  /**
   * Subscribe to real-time clip status updates for instant UI feedback
   * during parallel analysis - no polling needed
   */
  useEffect(() => {
    if (!id) return;

    const channel: RealtimeChannel = supabase
      .channel(`clips-status-${id}`)
      .on(
        'postgres_changes',
        {
          event: 'UPDATE',
          schema: 'public',
          table: 'clips',
          filter: `project_id=eq.${id}`,
        },
        (payload) => {
          // Update the clips cache with the new status
          queryClient.setQueryData(['clips', id], (oldData: typeof clips) => {
            if (!oldData) return oldData;
            return oldData.map((clip) =>
              clip.id === payload.new.id ? { ...clip, ...payload.new } : clip
            );
          });
        }
      )
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'clips',
          filter: `project_id=eq.${id}`,
        },
        () => {
          // Refetch on new clip insert
          refetchClips();
        }
      )
      .on(
        'postgres_changes',
        {
          event: 'DELETE',
          schema: 'public',
          table: 'clips',
          filter: `project_id=eq.${id}`,
        },
        () => {
          // Refetch on clip delete
          refetchClips();
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [id, queryClient, refetchClips]);

  // =============================================
  // GUARANTEED UPLOAD QUEUE (IndexedDB-backed)
  // =============================================
  
  /**
   * Tracks clip IDs that are currently in the process of being added to IndexedDB queue.
   * Used to prevent orphan detection from falsely marking in-flight uploads as failed.
   */
  const clipsBeingQueuedRef = useRef<Set<string>>(new Set());
  
  /**
   * Track clips we've already shown failure notifications for to prevent duplicates
   */
  const notifiedFailuresRef = useRef<Set<string>>(new Set());
  
  /**
   * Guaranteed upload queue with:
   * - IndexedDB persistence (survives page refresh)
   * - True GCS resumable uploads with byte-position tracking
   * - Unlimited automatic retries with exponential backoff
   */
  const uploadQueue = useUploadQueue({
    projectId: id || '',
    clipsBeingQueued: clipsBeingQueuedRef.current,
    onUploadComplete: (clipId, filename) => {
      console.log(`[UploadQueue] Complete: ${filename}`);
      // Clear from notification tracking
      notifiedFailuresRef.current.delete(clipId);
      completedUploadsRef.current.success++;
      checkUploadBatchComplete();
      queryClient.invalidateQueries({ queryKey: ['clips', id] });
    },
    onUploadFailed: (clipId, filename, error) => {
      console.log(`[UploadQueue] Failed: ${filename} - ${error}`);
      
      // Deduplicate failure notifications
      if (notifiedFailuresRef.current.has(clipId)) {
        console.log(`[UploadQueue] Skipping duplicate notification for ${filename}`);
        return;
      }
      notifiedFailuresRef.current.add(clipId);
      
      completedUploadsRef.current.failed++;
      checkUploadBatchComplete();
      
      // Show error toast for permanent failures
      toast({ 
        title: 'Upload failed', 
        description: error || 'Please try uploading again',
        variant: 'destructive' 
      });
      
      // Refetch to show updated error status
      queryClient.invalidateQueries({ queryKey: ['clips', id] });
    },
    onProgress: (clipId, progress) => {
      setUploadProgress(prev => prev.map(p => 
        p.clipId === clipId ? { ...p, progress, status: 'uploading' } : p
      ));
    },
  });
  
  /**
   * Check if current upload batch is complete and show consolidated toast
   */
  const checkUploadBatchComplete = useCallback(() => {
    const { success, failed, total } = completedUploadsRef.current;
    if (success + failed >= total && total > 0) {
      // All uploads in batch complete
      setUploading(false);
      
      if (failed > 0 && success === 0) {
        toast({ title: 'Upload failed', description: `All ${failed} clip(s) failed.`, variant: 'destructive' });
      } else if (failed > 0) {
        toast({ title: 'Upload partially complete', description: `${success} succeeded, ${failed} failed.`, variant: 'destructive' });
      } else if (success > 0) {
        toast({ title: 'Upload complete', description: `${success} clip(s) uploaded.` });
      }
      
      // Reset counter
      completedUploadsRef.current = { success: 0, failed: 0, total: 0 };
      
      // Clear progress after delay
      setTimeout(() => setUploadProgress([]), 2000);
    }
  }, [toast]);
  
  // =============================================
  // DATA FETCHING - EDIT PLANS
  // =============================================

  /**
   * Fetches all edit plans generated for this project
   * Each plan represents a variant of the final video
   * Created by Stage 2 (generate-plans edge function)
   */
  const { data: allEditPlans, refetch: refetchEditPlans } = useQuery({
    queryKey: ['edit_plans', id],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('edit_plans')
        .select('*')
        .eq('project_id', id)
        .order('created_at', { ascending: false });
      if (error) throw error;
      return data;
    },
  });

  // Filter to show only the LATEST batch of edit plans
  // Plans created within 2 minutes of the most recent plan are considered the same batch
  const editPlans = useMemo(() => {
    if (!allEditPlans || allEditPlans.length === 0) return [];
    
    const latestTime = new Date(allEditPlans[0].created_at).getTime();
    const BATCH_WINDOW_MS = 2 * 60 * 1000; // 2 minutes
    
    return allEditPlans.filter(plan => {
      const planTime = new Date(plan.created_at).getTime();
      return latestTime - planTime <= BATCH_WINDOW_MS;
    });
  }, [allEditPlans]);

  // =============================================
  // REAL-TIME SUBSCRIPTIONS - EDIT PLANS
  // =============================================
  
  /**
   * Subscribe to real-time edit plan updates for instant UI feedback
   * when Stage 2 creates new plans
   */
  useEffect(() => {
    const channel: RealtimeChannel = supabase
      .channel(`edit-plans-${id}`)
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'edit_plans',
          filter: `project_id=eq.${id}`,
        },
        () => {
          // Instantly refetch edit plans when new ones are created
          refetchEditPlans();
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [id, refetchEditPlans]);

  // =============================================
  // REAL-TIME SUBSCRIPTIONS - JOBS STATUS
  // =============================================
  
  /**
   * Subscribe to real-time job status updates for instant UI feedback
   * when stages complete or fail
   */
  useEffect(() => {
    const channel: RealtimeChannel = supabase
      .channel(`jobs-${id}`)
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'jobs',
          filter: `project_id=eq.${id}`,
        },
        (payload) => {
          const newRecord = payload.new as Record<string, unknown> | undefined;
          const jobType = newRecord?.type;
          
          // Refetch the appropriate job query based on type
          if (jobType === 'stage1') {
            queryClient.invalidateQueries({ queryKey: ['stage1-jobs', id] });
          } else if (jobType === 'stage2') {
            queryClient.invalidateQueries({ queryKey: ['stage2-jobs', id] });
            // Also refetch edit plans when stage2 job updates
            queryClient.invalidateQueries({ queryKey: ['edit_plans', id] });
          } else if (jobType === 'auto_process') {
            queryClient.invalidateQueries({ queryKey: ['auto-process-job', id] });
          }
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [id, queryClient]);

  // =============================================
  // DATA FETCHING - OUTPUTS (RENDERED VIDEOS)
  // =============================================
  
  /**
   * Fetches rendered video outputs and checks render status
   * 
   * For outputs still rendering, makes API calls to check-render-status
   * to get the latest status from Shotstack. Polls every 5 seconds
   * while any output is in 'rendering' or 'pending' state.
   */
  const { data: outputs, refetch: refetchOutputs } = useQuery({
    queryKey: ['outputs', id],
    queryFn: async () => {
      // Query outputs through edit_plans join to get ALL outputs for this project
      // This includes outputs from previous plan generations (not just current plans)
      const { data, error } = await supabase
        .from('outputs')
        .select('*, edit_plans!inner(project_id, variant_label)')
        .eq('edit_plans.project_id', id)
        .order('created_at', { ascending: false });
      if (error) throw error;
      
      // Flatten the result to match expected output format
      const flattenedData = data?.map(o => ({
        id: o.id,
        edit_plan_id: o.edit_plan_id,
        status: o.status,
        render_id: o.render_id,
        rendered_url: o.rendered_url,
        thumbnail_url: o.thumbnail_url,
        created_at: o.created_at,
        updated_at: o.updated_at, // Include for freshness checks (compositor heartbeat updates this)
        // Include variant_label from the joined edit_plan for display
        variant_label: (o.edit_plans as { variant_label: string | null })?.variant_label
      })) || [];
      
      // Check status for outputs that are still rendering
      const { data: { session } } = await supabase.auth.getSession();
      if (session && flattenedData) {
        const renderingOutputs = flattenedData.filter(o => o.status === 'rendering' || o.status === 'pending');
        for (const output of renderingOutputs) {
          try {
            await supabase.functions.invoke('check-render-status', {
              body: { outputId: output.id },
            });
          } catch (e) {
            console.error('Failed to check render status:', e);
          }
        }
        // Re-fetch to get updated statuses after checking
        if (renderingOutputs.length > 0) {
          const { data: refreshedData } = await supabase
            .from('outputs')
            .select('*, edit_plans!inner(project_id, variant_label)')
            .eq('edit_plans.project_id', id)
            .order('created_at', { ascending: false });
          return refreshedData?.map(o => ({
            id: o.id,
            edit_plan_id: o.edit_plan_id,
            status: o.status,
            render_id: o.render_id,
            rendered_url: o.rendered_url,
            created_at: o.created_at,
            updated_at: o.updated_at, // Include for freshness checks
            variant_label: (o.edit_plans as { variant_label: string | null })?.variant_label
          })) || flattenedData;
        }
      }
      return flattenedData;
    },
    enabled: !!id,
    refetchInterval: (query) => {
      // Poll every 3 seconds if any output is still rendering for faster updates
      const outputsData = query.state.data;
      const hasRendering = outputsData?.some(o => o.status === 'rendering' || o.status === 'pending');
      return hasRendering ? 3000 : false;
    },
  });

  // =============================================
  // REAL-TIME SUBSCRIPTIONS - OUTPUTS STATUS
  // =============================================
  
  /**
   * Subscribe to real-time output status updates for instant UI feedback
   * when renders complete
   */
  useEffect(() => {
    if (!editPlans || editPlans.length === 0) return;

    const editPlanIds = editPlans.map(p => p.id);
    const channel: RealtimeChannel = supabase
      .channel(`outputs-status-${id}`)
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'outputs',
        },
        (payload) => {
          // Check if this output belongs to our edit plans
          const newRecord = payload.new as Record<string, unknown> | undefined;
          const oldRecord = payload.old as Record<string, unknown> | undefined;
          const editPlanId = newRecord?.edit_plan_id || oldRecord?.edit_plan_id;
          if (editPlanId && typeof editPlanId === 'string' && editPlanIds.includes(editPlanId)) {
            // Instantly refetch outputs
            queryClient.invalidateQueries({ queryKey: ['outputs', id] });
          }
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [editPlans, id, queryClient]);

  // =============================================
  // DATA FETCHING - ALL ACTIVE STAGE 2 JOBS (for parallel plan generation)
  // =============================================
  
  /**
   * Fetches ALL Stage 2 (plan generation) jobs for this project
   * Enables parallel job tracking - multiple plan batches can be generated simultaneously
   */
  const { data: stage2Jobs, refetch: refetchStage2Job } = useQuery({
    queryKey: ['stage2-jobs', id],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('jobs')
        .select('*')
        .eq('project_id', id)
        .eq('type', 'stage2')
        .order('created_at', { ascending: false });
      if (error) throw error;
      return data || [];
    },
    refetchInterval: (query) => {
      const jobs = query.state.data;
      const hasActive = jobs?.some(j => j.status === 'pending' || j.status === 'running');
      return hasActive ? 2000 : false;
    },
  });
  
  // Derived: most recent job for backward compatibility
  const stage2Job = stage2Jobs?.[0];
  // Active stage 2 jobs (generating plans)
  const activeStage2Jobs = stage2Jobs?.filter(j => j.status === 'pending' || j.status === 'running') || [];

  // =============================================
  // DATA FETCHING - AUTO PROCESS JOB STATUS
  // =============================================
  
  /**
   * Fetches the latest auto-process job for this project
   * Polls every 2 seconds while job is pending or running for faster UI updates
   */
  const { data: autoProcessJob, refetch: refetchAutoProcessJob } = useQuery({
    queryKey: ['auto-process-job', id],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('jobs')
        .select('*')
        .eq('project_id', id)
        .eq('type', 'auto_process')
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();
      if (error) throw error;
      return data;
    },
    refetchInterval: (query) => {
      const job = query.state.data;
      // Poll every 2 seconds if job is pending or running
      if (job?.status === 'pending' || job?.status === 'running') {
        return 2000; // Faster polling for responsive UI
      }
      return false;
    },
  });

  
  /**
   * Refetches clips when Stage 1 job completes
   * This updates clip statuses from 'analyzing' to 'analyzed'
   */
  const prevStage1StatusRef = useRef<string | undefined>(undefined);
  useEffect(() => {
    const currentStatus = stage1Job?.status;
    const wasRunning = prevStage1StatusRef.current === 'pending' || prevStage1StatusRef.current === 'running';
    const isFinished = currentStatus === 'complete' || currentStatus === 'failed';
    
    if (wasRunning && isFinished) {
      queryClient.invalidateQueries({ queryKey: ['clips', id] });
    }
    prevStage1StatusRef.current = currentStatus;
  }, [stage1Job?.status, queryClient, id]);

  /**
   * Track clip analysis completion and show toast when all clips finish analyzing
   * This provides real feedback based on actual clip status changes, not fake immediate toasts
   */
  const prevAnalyzingCountRef = useRef<number>(0);
  const prevAnalyzedCountRef = useRef<number>(0);
  useEffect(() => {
    if (!clips || clips.length === 0) return;
    
    const analyzingCount = clips.filter(c => c.status === 'analyzing').length;
    const analyzedCount = clips.filter(c => c.status === 'analyzed').length;
    const errorCount = clips.filter(c => c.status === 'error').length;
    const totalClips = clips.length;
    
    // Detect transition: was analyzing (had clips in 'analyzing' status), now finished (no more analyzing)
    const wasAnalyzing = prevAnalyzingCountRef.current > 0;
    const nowFinished = analyzingCount === 0 && wasAnalyzing;
    
    if (nowFinished) {
      // All clips finished analyzing - show appropriate toast
      if (analyzedCount === totalClips) {
        toast({ 
          title: 'Analysis Complete', 
          description: `Successfully analyzed ${analyzedCount} clip${analyzedCount !== 1 ? 's' : ''}.`
        });
      } else if (analyzedCount > 0 && errorCount > 0) {
        toast({ 
          title: 'Analysis Partially Complete', 
          description: `${analyzedCount} analyzed, ${errorCount} failed.`,
          variant: 'destructive'
        });
      } else if (errorCount > 0 && analyzedCount === 0) {
        toast({ 
          title: 'Analysis Failed', 
          description: `${errorCount} clip${errorCount !== 1 ? 's' : ''} failed to analyze.`,
          variant: 'destructive'
        });
      }
      
      // Also update the stage1 job status if it's still running
      if (stage1Job?.status === 'running') {
        supabase
          .from('jobs')
          .update({ 
            status: errorCount === totalClips ? 'failed' : 'complete',
            error: errorCount > 0 ? `${errorCount} clips failed` : null,
            updated_at: new Date().toISOString()
          })
          .eq('id', stage1Job.id)
          .then(() => refetchStage1Job());
      }
    }

    // Safety net: if we somehow have a running Stage 1 job but ZERO analyzing clips
    // and we've never seen any analyzing clips in this session, treat it as stale
    // and auto-mark the job as complete so the UI doesn't look stuck.
    if (!wasAnalyzing && analyzingCount === 0 && stage1Job?.status === 'running') {
      supabase
        .from('jobs')
        .update({ 
          status: 'complete',
          error: null,
          updated_at: new Date().toISOString()
        })
        .eq('id', stage1Job.id)
        .then(() => refetchStage1Job());
    }
    
    prevAnalyzingCountRef.current = analyzingCount;
    prevAnalyzedCountRef.current = analyzedCount;
  }, [clips, stage1Job?.status, stage1Job?.id, toast, refetchStage1Job]);

  /**
   * Refetches edit plans when Stage 2 job completes
   * This shows newly generated edit plans in the UI
   */
  const prevStage2StatusRef = useRef<string | undefined>(undefined);
  useEffect(() => {
    const currentStatus = stage2Job?.status;
    const wasRunning = prevStage2StatusRef.current === 'pending' || prevStage2StatusRef.current === 'running';
    const isFinished = currentStatus === 'complete' || currentStatus === 'failed';
    
    if (wasRunning && isFinished) {
      queryClient.invalidateQueries({ queryKey: ['edit_plans', id] });
    }
    prevStage2StatusRef.current = currentStatus;
  }, [stage2Job?.status, queryClient, id]);

  /**
   * Refetches all data when auto-process job completes
   * This updates clips, edit plans, and outputs after server-side processing
   */
  const prevAutoProcessStatusRef = useRef<string | undefined>(undefined);
  const autoProcessCompletionToastShownRef = useRef(false);
  // Track if user was present during running phase (prevents toast on page refresh)
  const userWitnessedAutoProcessRunningRef = useRef(false);
  
  // Track when user witnesses the job running, and reset on new job start
  useEffect(() => {
    if (autoProcessJob?.status === 'pending' || autoProcessJob?.status === 'running') {
      autoProcessCompletionToastShownRef.current = false;
      userWitnessedAutoProcessRunningRef.current = true;
    }
  }, [autoProcessJob?.status]);
  
  useEffect(() => {
    const currentStatus = autoProcessJob?.status;
    const wasRunning = prevAutoProcessStatusRef.current === 'pending' || prevAutoProcessStatusRef.current === 'running';
    const isFinished = currentStatus === 'complete' || currentStatus === 'failed';
    
    if (wasRunning && isFinished) {
      // Refresh all data after auto-process completes
      queryClient.invalidateQueries({ queryKey: ['clips', id] });
      queryClient.invalidateQueries({ queryKey: ['edit_plans', id] });
      queryClient.invalidateQueries({ queryKey: ['stage1-job', id] });
      queryClient.invalidateQueries({ queryKey: ['stage2-job', id] });
      queryClient.invalidateQueries({ queryKey: ['outputs', id] });
      
      // Only show failure toast immediately - success toast deferred until renders complete
      if (currentStatus === 'failed') {
        toast({ 
          title: 'Auto Process Failed', 
          description: autoProcessJob?.error || 'An error occurred during processing',
          variant: 'destructive',
          isImportant: true,
          relatedId: id,
          relatedType: 'project',
        });
      }
    }
    prevAutoProcessStatusRef.current = currentStatus;
  }, [autoProcessJob?.status, autoProcessJob?.error, queryClient, id, toast]);
  

  /**
   * Sync local form state when project data loads
   * This prevents re-renders on every keystroke
   */
  useEffect(() => {
    if (project) {
      setLocalDuration(project.target_duration_seconds?.toString() || '');
      setLocalVariants(project.num_variants?.toString() || '');
      setLocalCTA(project.call_to_action || '');
    }
  }, [project?.id]); // Only sync on project load, not every change

  /**
   * Auto-select the first ready output when outputs load or change
   * Only auto-selects if no output is currently selected
   */
  useEffect(() => {
    if (outputs && outputs.length > 0 && !selectedOutputId) {
      const firstReady = outputs.find(o => o.status === 'ready');
      if (firstReady) {
        setSelectedOutputId(firstReady.id);
      }
    }
  }, [outputs, selectedOutputId]);

  // Mark project-related notifications as seen when user views any ready output
  useEffect(() => {
    if (selectedOutputId && id) {
      const selectedOutput = outputs?.find(o => o.id === selectedOutputId);
      if (selectedOutput?.status === 'ready') {
        markRelatedNotificationsAsSeen(id, 'project');
      }
    }
  }, [selectedOutputId, id, outputs]);

  // =============================================
  // NOTIFICATION - RENDER COMPLETION DETECTION
  // =============================================
  
  /**
   * Track render completion and show notification when outputs become ready
   * This works for both manual renders and auto-process
   */
  const prevOutputStatusesRef = useRef<Map<string, string>>(new Map());
  const renderCompletionToastShownRef = useRef<Set<string>>(new Set());
  
  useEffect(() => {
    if (!outputs || outputs.length === 0 || !project) return;
    
    const prevStatuses = prevOutputStatusesRef.current;
    const alreadyNotified = renderCompletionToastShownRef.current;
    let newReadyCount = 0;
    let newFailedCount = 0;
    const newlyReadyOutputs: string[] = [];
    
    outputs.forEach(output => {
      const prevStatus = prevStatuses.get(output.id);
      const wasRendering = prevStatus === 'rendering' || prevStatus === 'pending';
      
      // Detect transition to ready
      if (wasRendering && output.status === 'ready' && !alreadyNotified.has(output.id)) {
        newReadyCount++;
        newlyReadyOutputs.push(output.id);
        alreadyNotified.add(output.id);
      }
      
      // Detect transition to failed
      if (wasRendering && output.status === 'failed' && !alreadyNotified.has(output.id)) {
        newFailedCount++;
        alreadyNotified.add(output.id);
      }
      
      // Update tracked status
      prevStatuses.set(output.id, output.status);
    });
    
    // Show notification for newly completed renders
    if (newReadyCount > 0) {
      toast({
        title: 'Video Ready',
        description: newReadyCount === 1 
          ? `Your video "${project.name}" has finished rendering.`
          : `${newReadyCount} videos from "${project.name}" are ready.`,
        variant: 'success',
        isImportant: true,
        relatedId: id,
        relatedType: 'project',
      });
      
      // Auto-switch to the newly ready video (latest tab)
      // Select the first newly ready output to switch to its version group
      if (newlyReadyOutputs.length > 0) {
        setSelectedOutputId(newlyReadyOutputs[0]);
      }
    }
    
    if (newFailedCount > 0) {
      toast({
        title: 'Render Failed',
        description: newFailedCount === 1
          ? `A video in "${project.name}" failed to render.`
          : `${newFailedCount} videos in "${project.name}" failed to render.`,
        variant: 'destructive',
        isImportant: true,
        relatedId: id,
        relatedType: 'project',
      });
    }
  }, [outputs, project, id, toast]);

  // =============================================
  // MUTATIONS - PROJECT UPDATE
  // =============================================

  /**
   * Updates project settings (brief configuration)
   * Used for video_type, target_platform, duration, tone, CTA, num_variants
   */
  const updateProject = useMutation({
    mutationFn: async (updates: Record<string, unknown>) => {
      const { error } = await supabase
        .from('projects')
        .update(updates)
        .eq('id', id);
      if (error) throw error;
      return updates;
    },
    onSuccess: (updates) => {
      queryClient.invalidateQueries({ queryKey: ['project', id] });
      toast({ title: 'Settings saved' });
      
      // Cache brief settings for new projects
      if (project) {
        const briefData = {
          video_type: updates.video_type !== undefined ? updates.video_type as string : project.video_type,
          target_platform: updates.target_platform !== undefined ? updates.target_platform as string : project.target_platform,
          target_duration_seconds: updates.target_duration_seconds !== undefined ? updates.target_duration_seconds as number : project.target_duration_seconds,
          tone: updates.tone !== undefined ? updates.tone as string : project.tone,
          call_to_action: updates.call_to_action !== undefined ? updates.call_to_action as string : project.call_to_action,
          num_variants: updates.num_variants !== undefined ? updates.num_variants as number : project.num_variants,
        };
        saveBriefToCache(briefData);
      }
    },
    onError: (error: Error) => {
      toast({ title: 'Error', description: error.message, variant: 'destructive' });
    },
  });

  // =============================================
  // MUTATIONS - PROJECT SUBTITLE SETTINGS
  // =============================================

  /**
   * Saves project-level subtitle settings
   * Only used when allow_project_subtitle_overrides is enabled
   */
  const [savingSubtitleSettings, setSavingSubtitleSettings] = useState(false);

  const saveProjectSubtitleSettings = async (settings: SubtitleSettingsData | null) => {
    setSavingSubtitleSettings(true);
    try {
      // Cast to any to handle Json type compatibility with Supabase
      const { error } = await supabase
        .from('projects')
        .update({ subtitle_settings: settings } as any)
        .eq('id', id);
      
      if (error) throw error;
      
      queryClient.invalidateQueries({ queryKey: ['project', id] });
      toast({ title: settings ? 'Custom subtitle settings saved' : 'Using global subtitle defaults' });
    } catch (error) {
      toast({ 
        title: 'Error saving subtitle settings', 
        description: error instanceof Error ? error.message : 'Unknown error',
        variant: 'destructive' 
      });
    } finally {
      setSavingSubtitleSettings(false);
    }
  };

  // =============================================
  // MUTATIONS - CLIP DELETE
  // =============================================
  
  /**
   * Deletes a clip from the project
   * Also removes clip from database (RLS protected)
   * Note: Does not delete file from GCS (handled by cleanup job)
   */
  const deleteClip = useMutation({
    mutationFn: async (clipId: string) => {
      const { error } = await supabase
        .from('clips')
        .delete()
        .eq('id', clipId);
      if (error) throw error;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['clips', id] });
      toast({ title: 'Clip deleted' });
    },
    onError: (error: Error) => {
      toast({ title: 'Error', description: error.message, variant: 'destructive' });
    },
  });

  // =============================================
  // HANDLERS - PROJECT DELETE
  // =============================================
  
  /**
   * Deletes the entire project and navigates to dashboard
   * First cancels all running jobs to avoid resource wastage, then cascade deletes all data
   */
  const handleDeleteProject = async () => {
    if (!id) return;
    setDeleting(true);
    try {
      // Step 1: Cancel all running/pending jobs to avoid wastage
      console.log('[Delete] Cancelling running jobs for project:', id);
      await supabase
        .from('jobs')
        .update({ status: 'cancelled', error: 'Project deleted' })
        .eq('project_id', id)
        .in('status', ['pending', 'running']);
      
      // Step 2: Mark any analyzing clips as cancelled to prevent Cloud Run from continuing
      await supabase
        .from('clips')
        .update({ status: 'cancelled' })
        .eq('project_id', id)
        .eq('status', 'analyzing');
      
      // Step 3: Mark any pending/rendering outputs as cancelled
      const { data: projectPlans } = await supabase
        .from('edit_plans')
        .select('id')
        .eq('project_id', id);
      
      if (projectPlans && projectPlans.length > 0) {
        const planIds = projectPlans.map(p => p.id);
        // CRITICAL: Set BOTH status AND cancelled_at for cancel-before-success enforcement
        await supabase
          .from('outputs')
          .update({ status: 'cancelled', cancelled_at: new Date().toISOString() })
          .in('edit_plan_id', planIds)
          .in('status', ['pending', 'rendering', 'queued']);
      }
      
      // Step 4: Delete the project (cascade deletes all related data)
      console.log('[Delete] Deleting project:', id);
      const { error } = await supabase
        .from('projects')
        .delete()
        .eq('id', id);
      if (error) throw error;
      
      toast({ title: 'Project deleted', description: 'All running processes have been cancelled.' });
      navigate('/dashboard');
    } catch (error) {
      toast({ 
        title: 'Error', 
        description: error instanceof Error ? error.message : 'Failed to delete project',
        variant: 'destructive' 
      });
    } finally {
      setDeleting(false);
      setDeleteDialogOpen(false);
    }
  };

  // =============================================
  // HANDLERS - FILE UPLOAD TO GCS
  // =============================================
  
  /**
   * Get optimal upload configuration based on connection type and device
   * Balances speed (larger chunks) with reliability (smaller chunks for weak connections)
   */
  const getUploadConfig = useCallback(() => {
    const isMobile = /iPhone|iPad|iPod|Android/i.test(navigator.userAgent);
    
    // Try to detect connection quality using Network Information API
    const connection = (navigator as Navigator & { connection?: { effectiveType?: string; downlink?: number } }).connection;
    const effectiveType = connection?.effectiveType || '4g';
    const downlink = connection?.downlink || 10; // Mbps estimate
    
    // Adaptive chunk sizing based on connection quality
    let chunkSize: number;
    let maxRetries: number;
    let retryDelay: number;
    let chunkTimeout: number;
    
    if (effectiveType === '4g' && downlink >= 5) {
      // Fast connection: maximize speed with large chunks
      chunkSize = isMobile ? 32 * 1024 * 1024 : 64 * 1024 * 1024; // 32MB mobile, 64MB desktop
      maxRetries = 3;
      retryDelay = 500;
      chunkTimeout = isMobile ? 2 * 60 * 1000 : 3 * 60 * 1000; // 2-3 min per chunk
    } else if (effectiveType === '3g' || (effectiveType === '4g' && downlink < 5)) {
      // Medium connection: balanced approach
      chunkSize = isMobile ? 16 * 1024 * 1024 : 32 * 1024 * 1024; // 16MB mobile, 32MB desktop
      maxRetries = 5;
      retryDelay = 1000;
      chunkTimeout = isMobile ? 4 * 60 * 1000 : 5 * 60 * 1000; // 4-5 min per chunk
    } else {
      // Slow/unstable connection: prioritize reliability with smaller chunks
      chunkSize = isMobile ? 8 * 1024 * 1024 : 16 * 1024 * 1024; // 8MB mobile, 16MB desktop
      maxRetries = 8;
      retryDelay = 2000;
      chunkTimeout = isMobile ? 6 * 60 * 1000 : 8 * 60 * 1000; // 6-8 min per chunk
    }
    
    console.log(`[Upload Config] Connection: ${effectiveType}, Downlink: ${downlink}Mbps, Chunk: ${chunkSize / (1024 * 1024)}MB, Mobile: ${isMobile}`);
    
    return { chunkSize, maxRetries, retryDelay, chunkTimeout, isMobile };
  }, []);

  /**
   * Cancel an upload
   */
  const cancelUpload = useCallback(async (fileIndex: number) => {
    const state = uploadStatesRef.current.get(fileIndex);
    if (!state) return;
    
    state.isCancelled = true;
    state.abortController.abort();
    
    // Get clipId from progress
    const progress = uploadProgress.find((_, idx) => idx === fileIndex);
    const clipId = progress?.clipId;
    
    // Delete the clip record from database if it was created
    if (clipId) {
      try {
        await supabase.from('clips').delete().eq('id', clipId);
      } catch (err) {
        console.error('Failed to delete cancelled clip:', err);
      }
    }
    
    setUploadProgress(prev => prev.map((p, idx) => 
      idx === fileIndex ? { ...p, status: 'cancelled', error: 'Upload cancelled' } : p
    ));
    
    uploadStatesRef.current.delete(fileIndex);
    toast({ title: 'Upload Cancelled', description: `${state.file.name} cancelled` });
    
    // Clear cancelled uploads after a delay
    setTimeout(() => {
      setUploadProgress(prev => prev.filter((_, idx) => idx !== fileIndex));
    }, 2000);
  }, [uploadProgress, toast]);

  /**
   * Upload a chunk using XMLHttpRequest for real-time progress tracking
   */
  const uploadChunkWithProgress = (
    url: string,
    chunk: Blob,
    contentType: string,
    contentRange: string | null,
    fileIndex: number,
    baseUploadedBytes: number,
    totalFileSize: number,
    abortController: AbortController,
    timeoutMs: number
  ): Promise<{ status: number; rangeHeader: string | null }> => {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      
      // Handle abort from AbortController
      const abortHandler = () => {
        xhr.abort();
        reject(new Error('Upload aborted'));
      };
      abortController.signal.addEventListener('abort', abortHandler);
      
      // Timeout handling
      const timeoutId = setTimeout(() => {
        xhr.abort();
        reject(new Error('Upload timeout'));
      }, timeoutMs);
      
      // Track upload progress in real-time
      xhr.upload.onprogress = (event) => {
        if (event.lengthComputable) {
          const totalUploaded = baseUploadedBytes + event.loaded;
          const progressPercent = Math.round((totalUploaded / totalFileSize) * 95);
          setUploadProgress(prev => prev.map((p, idx) => 
            idx === fileIndex ? { 
              ...p, 
              progress: progressPercent,
              uploadedBytes: totalUploaded,
              totalBytes: totalFileSize
            } : p
          ));
        }
      };
      
      xhr.onload = () => {
        clearTimeout(timeoutId);
        abortController.signal.removeEventListener('abort', abortHandler);
        resolve({
          status: xhr.status,
          rangeHeader: xhr.getResponseHeader('Range')
        });
      };
      
      xhr.onerror = () => {
        clearTimeout(timeoutId);
        abortController.signal.removeEventListener('abort', abortHandler);
        reject(new Error('Network error during upload'));
      };
      
      xhr.onabort = () => {
        clearTimeout(timeoutId);
        abortController.signal.removeEventListener('abort', abortHandler);
        reject(new Error('Upload aborted'));
      };
      
      xhr.open('PUT', url);
      xhr.setRequestHeader('Content-Type', contentType);
      if (contentRange) {
        xhr.setRequestHeader('Content-Range', contentRange);
      }
      xhr.send(chunk);
    });
  };

  /**
   * Continue chunked upload from current position
   */
  const continueChunkedUpload = async (fileIndex: number): Promise<void> => {
    const state = uploadStatesRef.current.get(fileIndex);
    if (!state) throw new Error('Upload state not found');
    
    const { chunkSize, maxRetries, retryDelay, chunkTimeout } = getUploadConfig();
    const { file, uploadUrl } = state;
    
    while (state.uploadedBytes < file.size) {
      // Check for cancel between chunks
      if (state.isCancelled) {
        throw new Error('Upload cancelled');
      }
      
      const chunkEnd = Math.min(state.uploadedBytes + chunkSize, file.size);
      const chunk = file.slice(state.uploadedBytes, chunkEnd);
      const contentRange = `bytes ${state.uploadedBytes}-${chunkEnd - 1}/${file.size}`;
      
      // Upload chunk with retries
      let chunkUploaded = false;
      for (let attempt = 0; attempt < maxRetries && !chunkUploaded; attempt++) {
        if (state.isCancelled) break;
        
        try {
          state.abortController = new AbortController();
          
          const result = await uploadChunkWithProgress(
            uploadUrl,
            chunk,
            file.type || 'video/mp4',
            contentRange,
            fileIndex,
            state.uploadedBytes,
            file.size,
            state.abortController,
            chunkTimeout
          );
          
          if (result.status === 200 || result.status === 201) {
            state.uploadedBytes = file.size;
            chunkUploaded = true;
          } else if (result.status === 308) {
            if (result.rangeHeader) {
              const match = result.rangeHeader.match(/bytes=0-(\d+)/);
              if (match) {
                state.uploadedBytes = parseInt(match[1], 10) + 1;
              } else {
                state.uploadedBytes = chunkEnd;
              }
            } else {
              state.uploadedBytes = chunkEnd;
            }
            chunkUploaded = true;
          } else {
            throw new Error(`Upload failed with status ${result.status}`);
          }
        } catch (error) {
          if (state.isCancelled) break;
          
          const isAbort = error instanceof Error && (error.name === 'AbortError' || error.message.includes('abort'));
          if (isAbort && state.isCancelled) break;
          
          if (attempt < maxRetries - 1) {
            const delay = retryDelay * Math.pow(1.5, attempt) + Math.random() * 500;
            await new Promise(resolve => setTimeout(resolve, delay));
          } else {
            throw error;
          }
        }
      }
      
      if (state.isCancelled) return;
    }
  };

  /**
   * Uploads a single file to Google Cloud Storage using chunked resumable upload
   * with adaptive configuration based on connection quality
   * Supports pause/resume and cancel functionality
   */
  const uploadFileToGCS = async (file: File, clipId: string, fileIndex: number): Promise<void> => {
    const { chunkSize, maxRetries, retryDelay, isMobile } = getUploadConfig();
    
    // Validate file using centralized validation
    const fileValidation = validateVideoFile(file);
    if (!fileValidation.isValid) {
      throw new Error(fileValidation.error);
    }

    const { data: { session } } = await supabase.auth.getSession();
    if (!session) throw new Error('Not authenticated');

    // Step 1: Get resumable upload URL from edge function
    const { data: getUrlData, error: getUrlError } = await supabase.functions.invoke('upload-clip', {
      body: {
        action: 'get-upload-url',
        projectId: id,
        clipId,
        filename: file.name,
        contentType: file.type || 'video/mp4',
        fileSize: file.size,
      },
    });

    if (getUrlError) {
      throw new Error(getUrlError.message || 'Failed to get upload URL');
    }

    const { uploadUrl } = getUrlData as { uploadUrl: string };
    
    // Store upload state for cancel functionality
    const uploadState: UploadState = {
      file,
      uploadUrl,
      uploadedBytes: 0,
      abortController: new AbortController(),
      isCancelled: false,
    };
    uploadStatesRef.current.set(fileIndex, uploadState);

    // Step 2: Upload file using XMLHttpRequest for real-time progress
    if (file.size <= chunkSize) {
      // Single upload for small/medium files with real-time progress
      const timeoutMs = isMobile ? 10 * 60 * 1000 : 15 * 60 * 1000;
      
      let lastError: Error | null = null;
      for (let attempt = 0; attempt < maxRetries; attempt++) {
        if (uploadState.isCancelled) throw new Error('Upload cancelled');
        
        try {
          uploadState.abortController = new AbortController();
          
          const result = await uploadChunkWithProgress(
            uploadUrl,
            file,
            file.type || 'video/mp4',
            null, // No content-range for single upload
            fileIndex,
            0,
            file.size,
            uploadState.abortController,
            timeoutMs
          );
          
          if (result.status === 200 || result.status === 201) {
            uploadState.uploadedBytes = file.size;
            setUploadProgress(prev => prev.map((p, idx) => 
              idx === fileIndex ? { ...p, progress: 95, uploadedBytes: file.size, totalBytes: file.size } : p
            ));
            break;
          } else {
            throw new Error(`Upload failed with status ${result.status}`);
          }
        } catch (error) {
          if (uploadState.isCancelled) return;
          
          lastError = error instanceof Error ? error : new Error('Upload failed');
          if (attempt < maxRetries - 1) {
            const delay = retryDelay * Math.pow(1.5, attempt);
            await new Promise(resolve => setTimeout(resolve, delay));
          }
        }
      }
      
      if (lastError && !uploadState.isCancelled) {
        throw lastError;
      }
    } else {
      // Chunked upload for large files
      await continueChunkedUpload(fileIndex);
    }
    
    // Check if cancelled before confirming
    if (uploadState.isCancelled) throw new Error('Upload cancelled');

    // Step 3: Confirm upload with edge function to update database
    const { error: confirmError } = await supabase.functions.invoke('upload-clip', {
      body: {
        action: 'confirm-upload',
        projectId: id,
        clipId,
        filename: file.name,
      },
    });

    if (confirmError) {
      throw new Error(confirmError.message || 'Failed to confirm upload');
    }
    
    // Clean up upload state
    uploadStatesRef.current.delete(fileIndex);
  };

  // =============================================
  // HANDLERS - FILE INPUT CHANGE
  // =============================================
  
  /**
   * Handles file selection from the file input
   * Processes multiple files IN PARALLEL for faster uploads
   * 
   * @param {React.ChangeEvent<HTMLInputElement>} e - File input change event
   */
  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;

    // Check if this is a retry/replace operation
    const replaceClipId = (e.target as HTMLInputElement).dataset.replaceClipId;
    if (replaceClipId) {
      // Delete the failed clip first
      await supabase.from('clips').delete().eq('id', replaceClipId);
      queryClient.invalidateQueries({ queryKey: ['clips', id] });
      // Clear the dataset
      delete (e.target as HTMLInputElement).dataset.replaceClipId;
    }

    const fileArray = Array.from(files);
    
    // Validate clip count before proceeding
    const existingClipCount = clips?.length || 0;
    const clipCountValidation = validateClipCount(existingClipCount, fileArray.length);
    if (!clipCountValidation.isValid) {
      toast({ 
        title: 'Upload Limit Exceeded', 
        description: clipCountValidation.error,
        variant: 'destructive' 
      });
      e.target.value = '';
      return;
    }
    
    // Pre-validate all files before uploading any
    const invalidFiles: string[] = [];
    for (const file of fileArray) {
      const validation = validateVideoFile(file);
      if (!validation.isValid) {
        invalidFiles.push(validation.error || `${file.name}: Invalid file`);
      }
    }
    
    if (invalidFiles.length > 0) {
      toast({ 
        title: 'Invalid Files', 
        description: invalidFiles.length === 1 
          ? invalidFiles[0] 
          : `${invalidFiles.length} files failed validation. ${invalidFiles[0]}`,
        variant: 'destructive' 
      });
      e.target.value = '';
      return;
    }

    setUploading(true);
    
    // Initialize batch counter for consolidated toast
    completedUploadsRef.current = { success: 0, failed: 0, total: fileArray.length };
    
    // Initialize progress tracking for all files
    const initialProgress: UploadProgress[] = fileArray.map((file) => ({
      clipId: '',
      filename: file.name,
      progress: 0,
      status: 'pending',
    }));
    setUploadProgress(initialProgress);

    const { data: { session } } = await supabase.auth.getSession();
    if (!session) {
      toast({ title: 'Error', description: 'Please log in to upload files', variant: 'destructive' });
      setUploading(false);
      e.target.value = '';
      return;
    }

    // Queue all files for guaranteed upload
    for (let i = 0; i < fileArray.length; i++) {
      const file = fileArray[i];
      
      try {
        // Create clip record in database
        const { data: clipData, error: clipError } = await supabase
          .from('clips')
          .insert({ 
            project_id: id, 
            original_filename: file.name.trim(), 
            status: 'uploading',
            file_size_bytes: file.size
          })
          .select('id')
          .single();

        if (clipError) throw clipError;

        // Mark clip as "being queued" to prevent orphan detection race condition
        clipsBeingQueuedRef.current.add(clipData.id);

        // Update progress with clip ID
        setUploadProgress(prev => prev.map((p, idx) => 
          idx === i ? { ...p, clipId: clipData.id, status: 'uploading' } : p
        ));

        // Get upload URL from edge function
        const { data: responseData, error: responseError } = await supabase.functions.invoke('upload-clip', {
          body: {
            action: 'get-upload-url',
            projectId: id,
            clipId: clipData.id,
            filename: file.name,
            contentType: file.type || 'video/mp4',
            fileSize: file.size,
          },
        });

        if (responseError) {
          clipsBeingQueuedRef.current.delete(clipData.id);
          throw new Error(responseError.message || 'Failed to get upload URL');
        }

        const { uploadUrl } = responseData as { uploadUrl: string };

        // Queue for guaranteed upload (persists to IndexedDB, retries until success)
        await uploadQueue.queueUpload(file, clipData.id, uploadUrl);
        
        // Now safely queued to IndexedDB, remove from "being queued" tracking
        clipsBeingQueuedRef.current.delete(clipData.id);
        
      } catch (error) {
        console.error(`Failed to queue ${file.name}:`, error);
        completedUploadsRef.current.failed++;
        setUploadProgress(prev => prev.map((p, idx) => 
          idx === i ? { ...p, status: 'error', error: error instanceof Error ? error.message : 'Failed' } : p
        ));
      }
    }

    // Trigger queue processing
    uploadQueue.startProcessing();
    
    e.target.value = '';
  };

  // =============================================
  // HANDLERS - STAGE 1: ANALYZE CLIPS
  // =============================================
  
  /** Whether clip analysis is being initiated */
  const [analyzing, setAnalyzing] = useState(false);
  
  /** Ref to track if analysis continuation polling is active */
  const analysisContinuationRef = useRef<boolean>(false);

  /**
   * Initiates Stage 1 clip analysis via edge function
   * 
   * ARCHITECTURE: Uses PARALLEL processing for maximum speed:
   * - Gets all clips that need analysis
   * - Spawns N parallel edge function calls (one per clip)
   * - Each edge function call analyzes one specific clip
   * - All clips are analyzed simultaneously
   * 
   * This is MUCH faster than sequential processing.
   */
  const handleAnalyze = async () => {
    // Prevent duplicate analysis runs
    if (analysisContinuationRef.current) {
      console.log('[Analyze] Analysis already in progress');
      return;
    }
    
    try {
      setAnalyzing(true);
      analysisContinuationRef.current = true;
      
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) {
        toast({ title: 'Error', description: 'Please log in to analyze clips', variant: 'destructive' });
        analysisContinuationRef.current = false;
        setAnalyzing(false);
        return;
      }

      // Get all clips that need analysis (new uploads or previously failed)
      const { data: clipsToAnalyze, error: clipsError } = await supabase
        .from('clips')
        .select('id, original_filename, status')
        .eq('project_id', id)
        .in('status', ['uploaded', 'error']);

      if (clipsError) {
        throw new Error(`Failed to fetch clips: ${clipsError.message}`);
      }

      // By default, analyze only new/failed clips.
      // If none exist, fall back to RE-ANALYZING already analyzed clips so you can test changes.
      let effectiveClipsToAnalyze = clipsToAnalyze;

      if (!effectiveClipsToAnalyze || effectiveClipsToAnalyze.length === 0) {
        const analyzedClips = (clips || []).filter(c => c.status === 'analyzed');

        if (!analyzedClips || analyzedClips.length === 0) {
          toast({ title: 'No clips found', description: 'Please upload clips before analyzing.' });
          analysisContinuationRef.current = false;
          setAnalyzing(false);
          return;
        }

        effectiveClipsToAnalyze = analyzedClips.map((c) => ({
          id: c.id,
          // original_filename may not be selected in the main clips query type, so guard it
          original_filename: (c as any).original_filename || 'Clip',
          status: c.status,
        }));

        toast({
          title: 'Re-analysis Started',
          description: `Re-analyzing ${effectiveClipsToAnalyze.length} previously analyzed clip(s) in parallel...`,
        });
      } else {
        toast({ 
          title: 'Analysis Started', 
          description: `Analyzing ${effectiveClipsToAnalyze.length} clip(s) in parallel...` 
        });
      }

      console.log(`[Analyze] Starting PARALLEL analysis of ${effectiveClipsToAnalyze.length} clips`);

      // Create a job for tracking
      const { data: job } = await supabase
        .from('jobs')
        .insert({ project_id: id, type: 'stage1', status: 'running' })
        .select('id')
        .single();

      // Trigger Cloud Run analysis for ALL clips in PARALLEL
      // NOTE: Cloud Run returns 202 immediately - actual analysis runs in background
      // Real-time subscriptions will update the UI when clips finish analyzing
      const triggerPromises = effectiveClipsToAnalyze.map(async (clip) => {
        try {
          console.log(`[Analyze] Triggering Cloud Run for clip ${clip.id}: ${clip.original_filename}`);
          
          const isReanalysis = clip.status === 'analyzed';
          
          const { data, error } = await supabase.functions.invoke('analyze-clips', {
            body: { projectId: id, clipId: clip.id, forceReanalyze: isReanalysis },
          });
          
          if (error) {
            console.error(`[Analyze] Failed to trigger clip ${clip.id}:`, error.message);
            return { clipId: clip.id, triggered: false, error: error.message };
          }

          const result = data as { status?: string };
          console.log(`[Analyze] Cloud Run triggered for clip ${clip.id}:`, result.status);
          return { clipId: clip.id, triggered: true };
          
        } catch (error) {
          console.error(`[Analyze] Exception triggering clip ${clip.id}:`, error);
          return { clipId: clip.id, triggered: false, error: error instanceof Error ? error.message : 'Unknown error' };
        }
      });

      // Wait for all Cloud Run triggers to complete (NOT the actual analysis)
      const results = await Promise.allSettled(triggerPromises);
      
      // Count how many were successfully triggered
      let triggeredCount = 0;
      let failedToTriggerCount = 0;
      
      results.forEach((result) => {
        if (result.status === 'fulfilled' && result.value.triggered) {
          triggeredCount++;
        } else {
          failedToTriggerCount++;
        }
      });

      console.log(`[Analyze] Triggered ${triggeredCount} clips, ${failedToTriggerCount} failed to trigger`);

      // Update job to running (don't mark complete - real-time will handle that)
      // Job will be marked complete by monitoring clip status changes
      
      // Refresh UI to show analyzing status
      await refetchStage1Job();
      queryClient.invalidateQueries({ queryKey: ['clips', id] });
      
      // Show status - NOTE: This is "triggered", NOT "complete"
      if (failedToTriggerCount > 0 && triggeredCount === 0) {
        // All failed to even trigger
        if (job) {
          await supabase
            .from('jobs')
            .update({ status: 'failed', error: 'Failed to trigger analysis', updated_at: new Date().toISOString() })
            .eq('id', job.id);
        }
        toast({ 
          title: 'Analysis Failed', 
          description: 'Could not start analysis. Please try again.',
          variant: 'destructive' 
        });
      } else if (failedToTriggerCount > 0) {
        toast({ 
          title: 'Analysis Partially Started', 
          description: `${triggeredCount} clip(s) analyzing, ${failedToTriggerCount} failed to start.`,
          variant: 'destructive'
        });
      }
      // If all triggered successfully, DON'T show any toast here.
      // The real-time subscription will update the UI as clips finish.
      // User sees the spinner and "analyzing" status until completion.

    } catch (error) {
      console.error('Failed to start analysis:', error);
      toast({ 
        title: 'Error', 
        description: error instanceof Error ? error.message : 'Failed to start analysis',
        variant: 'destructive'
      });
    } finally {
      analysisContinuationRef.current = false;
      setAnalyzing(false);
    }
  };

  /**
   * Cancels all active Stage 1 (analyze clips) jobs
   * Updates job status to 'cancelled' and resets analyzing clips to 'uploaded'
   */
  const handleCancelStage1 = async () => {
    try {
      setCancellingStage1(true);
      
      // Cancel all active stage1 jobs
      const activeJobs = activeStage1Jobs || [];
      if (activeJobs.length > 0) {
        await supabase
          .from('jobs')
          .update({ status: 'cancelled', error: 'Cancelled by user', updated_at: new Date().toISOString() })
          .eq('project_id', id)
          .eq('type', 'stage1')
          .in('status', ['pending', 'running']);
      }
      
      // Reset any analyzing clips back to 'uploaded' so they can be re-analyzed
      const analyzingClips = clips?.filter(c => c.status === 'analyzing') || [];
      if (analyzingClips.length > 0) {
        await supabase
          .from('clips')
          .update({ status: 'uploaded' })
          .eq('project_id', id)
          .eq('status', 'analyzing');
      }
      
      toast({ title: 'Analysis Cancelled', description: 'Clip analysis has been stopped.' });
      
      // Refresh data
      await refetchStage1Job();
      queryClient.invalidateQueries({ queryKey: ['clips', id] });
      
    } catch (error) {
      console.error('Failed to cancel analysis:', error);
      toast({ title: 'Error', description: 'Failed to cancel analysis', variant: 'destructive' });
    } finally {
      setCancellingStage1(false);
      setAnalyzing(false);
    }
  };

  /**
   * Resets stuck clips (status = 'analyzing' but no active Stage 1 job)
   * back to 'uploaded' so they can be re-analyzed.
   * Also cancels any lingering Stage 1 jobs for this project.
   */
  const handleResetStuckClips = async () => {
    if (!id) return;

    try {
      // Identify clips that are currently stuck in analyzing state
      const stuckClips = (clips || []).filter((c) => {
        const hasActiveStage1Job = stage1Jobs?.some(
          (j) => j.status === 'pending' || j.status === 'running',
        );
        return c.status === 'analyzing' && !hasActiveStage1Job && !isAutoProcessing;
      });

      if (stuckClips.length === 0) {
        toast({ title: 'No Stuck Clips', description: 'No clips are stuck in analyzing state.' });
        return;
      }

      // 1) Cancel any lingering Stage 1 jobs for this project
      await supabase
        .from('jobs')
        .update({
          status: 'cancelled',
          error: 'Cancelled by user via Reset',
          updated_at: new Date().toISOString(),
        })
        .eq('project_id', id)
        .eq('type', 'stage1')
        .in('status', ['pending', 'running']);

      // 2) Reset ALL analyzing clips for this project back to 'uploaded'
      await supabase
        .from('clips')
        .update({ status: 'uploaded' })
        .eq('project_id', id)
        .eq('status', 'analyzing');

      // 3) Optimistically update local cache so UI reflects changes immediately
      queryClient.setQueryData(['clips', id], (oldData: typeof clips) => {
        if (!oldData) return oldData;
        return oldData.map((clip) =>
          clip.status === 'analyzing' ? { ...clip, status: 'uploaded' } : clip,
        );
      });

      toast({
        title: 'Clips Reset',
        description: `Reset ${stuckClips.length} stuck clip${stuckClips.length !== 1 ? 's' : ''} for re-analysis.`,
      });

      // 4) Refetch from server to ensure perfect sync
      queryClient.invalidateQueries({ queryKey: ['clips', id] });
      queryClient.invalidateQueries({ queryKey: ['stage1-jobs', id] });
    } catch (error) {
      console.error('Failed to reset stuck clips:', error);
      toast({
        title: 'Error',
        description: 'Failed to reset stuck clips',
        variant: 'destructive',
      });
    }
  };

  // =============================================
  // HANDLERS - CLEANUP OLD VERSIONS
  // =============================================
  
  /**
   * Deletes all edit plans and outputs except the latest batch
   * Used when user wants to clean up old generations
   */
  const handleDeleteOldVersions = async () => {
    if (!allEditPlans || allEditPlans.length === 0) return;
    
    try {
      // Get the latest batch plan IDs (within 2 min window)
      const latestTime = new Date(allEditPlans[0].created_at).getTime();
      const BATCH_WINDOW_MS = 2 * 60 * 1000;
      const latestBatchIds = new Set(
        allEditPlans
          .filter(p => latestTime - new Date(p.created_at).getTime() <= BATCH_WINDOW_MS)
          .map(p => p.id)
      );
      
      // Get old plan IDs (not in latest batch)
      const oldPlanIds = allEditPlans
        .filter(p => !latestBatchIds.has(p.id))
        .map(p => p.id);
      
      if (oldPlanIds.length === 0) {
        toast({ title: 'No Old Versions', description: 'There are no old versions to delete.' });
        return;
      }
      
      // Delete outputs for old plans first (foreign key constraint)
      await supabase.from('outputs').delete().in('edit_plan_id', oldPlanIds);
      
      // Delete old edit plans
      await supabase.from('edit_plans').delete().in('id', oldPlanIds);
      
      toast({ title: 'Cleaned Up', description: `Deleted ${oldPlanIds.length} old plan(s) and their videos.` });
      
      // Refresh data
      queryClient.invalidateQueries({ queryKey: ['edit_plans', id] });
      queryClient.invalidateQueries({ queryKey: ['outputs', id] });
      
    } catch (error) {
      console.error('Failed to delete old versions:', error);
      toast({ 
        title: 'Error', 
        description: 'Failed to delete old versions',
        variant: 'destructive' 
      });
    }
  };

  // =============================================
  // HANDLERS - BATCH DOWNLOAD
  // =============================================
  
  /**
   * Downloads all ready videos from a version as a ZIP file
   * Uses client-side JSZip for efficiency (no server load)
   */
  const handleBatchDownload = async (versionIndex: number, outputs: Array<{ id: string; rendered_url?: string | null; edit_plan_id: string; status: string }>) => {
    const readyOutputs = outputs.filter(o => o.status === 'ready' && o.rendered_url);
    if (readyOutputs.length === 0) {
      toast({ title: 'No Videos', description: 'No ready videos to download in this version.', variant: 'destructive' });
      return;
    }
    
    setDownloadingVersionIndex(versionIndex);
    setBatchDownloadProgress(0);
    
    try {
      const zip = new JSZip();
      const projectName = project?.name || 'Project';
      const versionLabel = versionIndex === 0 ? 'Latest' : `V${versionIndex + 1}`;
      
      // Download each video and add to ZIP
      for (let i = 0; i < readyOutputs.length; i++) {
        const output = readyOutputs[i];
        const letter = String.fromCharCode(65 + i); // A, B, C...
        const filename = `${projectName.replace(/[^a-zA-Z0-9]/g, '_')}_${letter}.mp4`;
        
        const response = await fetch(output.rendered_url!);
        if (!response.ok) throw new Error(`Failed to fetch ${filename}`);
        const blob = await response.blob();
        zip.file(filename, blob);
        
        // Update progress
        setBatchDownloadProgress(Math.round(((i + 1) / readyOutputs.length) * 90));
      }
      
      // Generate ZIP
      setBatchDownloadProgress(95);
      const zipBlob = await zip.generateAsync({ type: 'blob' });
      
      // Download ZIP
      const zipFilename = `${projectName.replace(/[^a-zA-Z0-9]/g, '_')}_${versionLabel}_Videos.zip`;
      const url = window.URL.createObjectURL(zipBlob);
      const a = document.createElement('a');
      a.href = url;
      a.download = zipFilename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      window.URL.revokeObjectURL(url);
      
      setBatchDownloadProgress(100);
      toast({ title: 'Downloaded', description: `${readyOutputs.length} video${readyOutputs.length !== 1 ? 's' : ''} saved as ZIP.` });
      
    } catch (error) {
      console.error('Batch download failed:', error);
      toast({ title: 'Download Failed', description: 'Could not download videos. Please try again.', variant: 'destructive' });
    } finally {
      setTimeout(() => {
        setDownloadingVersionIndex(null);
        setBatchDownloadProgress(0);
      }, 500);
    }
  };

  // =============================================
  // HANDLERS - STAGE 2: GENERATE PLANS
  // =============================================
  
  /** Whether plan generation is being initiated */
  const [generatingPlans, setGeneratingPlans] = useState(false);

  /**
   * Initiates Stage 2 edit plan generation via edge function
   * Optionally cleans up old plans first if cleanupOldVersions is true
   */
  const handleGeneratePlans = async () => {
    try {
      setGeneratingPlans(true);
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) {
        toast({ title: 'Error', description: 'Please log in to generate plans', variant: 'destructive' });
        return;
      }

      // Check if Stage 1 analysis is complete
      const hasAnalyzedClips = clips?.some(c => c.status === 'analyzed');
      if (!hasAnalyzedClips) {
        toast({ 
          title: 'Analysis Required', 
          description: 'Please run Stage 1 analysis first before generating plans.',
          variant: 'destructive' 
        });
        return;
      }

      // If cleanup is requested, delete all existing plans first
      if (cleanupOldVersions && allEditPlans && allEditPlans.length > 0) {
        const allPlanIds = allEditPlans.map(p => p.id);
        await supabase.from('outputs').delete().in('edit_plan_id', allPlanIds);
        await supabase.from('edit_plans').delete().in('id', allPlanIds);
        setCleanupOldVersions(false); // Reset for next time
      }

      const { data, error } = await supabase.functions.invoke('generate-plans', {
        body: { 
          projectId: id,
          brief: {
            video_type: project?.video_type || 'general',
            target_platform: project?.target_platform || 'general',
            target_duration_seconds: project?.target_duration_seconds || 60,
            tone: project?.tone || 'neutral',
            call_to_action: project?.call_to_action || '',
            num_variants: project?.num_variants || 1
          },
          // PHASE 4: Pass user's preferred AI model for Stage 2
          stage2Model: userSettings?.stage2_model || undefined
        },
      });

      if (error) {
        throw new Error(error.message || 'Failed to start plan generation');
      }

      toast({ 
        title: 'Plan Generation Started', 
        description: `Generating ${project?.num_variants || 1} variant(s). This may take a minute.` 
      });

      // Trigger refetch to get the new job, then clear generating state
      await refetchStage2Job();
      queryClient.invalidateQueries({ queryKey: ['edit_plans', id] });
      setGeneratingPlans(false);

    } catch (error) {
      console.error('Failed to start plan generation:', error);
      toast({ 
        title: 'Error', 
        description: error instanceof Error ? error.message : 'Failed to start plan generation',
        variant: 'destructive' 
      });
      setGeneratingPlans(false);
    }
  };

  /**
   * Cancels all active Stage 2 (plan generation) jobs
   * Updates job status to 'cancelled'
   */
  const handleCancelStage2 = async () => {
    try {
      setCancellingStage2(true);
      
      // Cancel all active stage2 jobs
      const activeJobs = activeStage2Jobs || [];
      if (activeJobs.length > 0) {
        await supabase
          .from('jobs')
          .update({ status: 'cancelled', error: 'Cancelled by user', updated_at: new Date().toISOString() })
          .eq('project_id', id)
          .eq('type', 'stage2')
          .in('status', ['pending', 'running']);
      }
      
      toast({ title: 'Plan Generation Cancelled', description: 'Plan generation has been stopped.' });
      
      // Refresh data
      await refetchStage2Job();
      queryClient.invalidateQueries({ queryKey: ['edit_plans', id] });
      
    } catch (error) {
      console.error('Failed to cancel plan generation:', error);
      toast({ title: 'Error', description: 'Failed to cancel plan generation', variant: 'destructive' });
    } finally {
      setCancellingStage2(false);
      setGeneratingPlans(false);
    }
  };

  /**
   * Cancels all active Stage 3 (video rendering) by updating pending/rendering outputs to 'cancelled'
   */
  const handleCancelStage3 = async () => {
    try {
      setCancellingStage3(true);
      
      // Get all edit plan IDs for this project
      const planIds = editPlans?.map(p => p.id) || [];
      
      if (planIds.length > 0) {
        // Cancel all pending/rendering outputs for this project's plans
        // CRITICAL: Set BOTH status AND cancelled_at for cancel-before-success enforcement
        await supabase
          .from('outputs')
          .update({ status: 'cancelled', cancelled_at: new Date().toISOString() })
          .in('edit_plan_id', planIds)
          .in('status', ['pending', 'rendering', 'queued']);
      }
      
      toast({ title: 'Rendering Cancelled', description: 'Video rendering has been stopped.' });
      
      // Refresh outputs
      queryClient.invalidateQueries({ queryKey: ['outputs', id] });
      
    } catch (error) {
      console.error('Failed to cancel rendering:', error);
      toast({ title: 'Error', description: 'Failed to cancel rendering', variant: 'destructive' });
    } finally {
      setCancellingStage3(false);
      setRenderingAll(false);
      setRenderingPlanIds(new Map());
    }
  };

  // =============================================
  // HANDLERS - STAGE 3: RENDER VIDEO
  // =============================================
  
  /** Map of edit plan IDs to render start timestamp (optimistic tracking) */
  const [renderingPlanIds, setRenderingPlanIds] = useState<Map<string, number>>(new Map());
  
  /** Whether all variants are being rendered simultaneously */
  const [renderingAll, setRenderingAll] = useState(false);
  
  /** Whether auto-processing is currently starting (brief moment before job is created) */
  const [autoProcessStarting, setAutoProcessStarting] = useState(false);
  
  /** 
   * Derived: Auto processing is considered "active" when:
   * 1. We're starting it (optimistic state before job is created)
   * 2. The job is pending or running
   * 3. The job completed but NOT ALL edit plans have terminal outputs (ready/failed)
   * This ensures buttons stay disabled until ALL videos are fully rendered.
   */
  const autoProcessJobActive = autoProcessJob?.status === 'pending' || autoProcessJob?.status === 'running';
  
  // Auto process is "recently completed" only if it completed AFTER the current plans were created
  // This prevents stale auto-process jobs from affecting newly regenerated plans
  const oldestPlanCreatedAt = editPlans && editPlans.length > 0
    ? Math.min(...editPlans.map(p => new Date(p.created_at).getTime()))
    : Infinity;
  const autoProcessCompletedAt = autoProcessJob?.updated_at 
    ? new Date(autoProcessJob.updated_at).getTime() 
    : 0;
  const autoProcessRecentlyCompleted = autoProcessJob?.status === 'complete' && 
    autoProcessCompletedAt > oldestPlanCreatedAt;
  
  // Check if ALL edit plans have terminal outputs (ready or failed)
  // This is more reliable than checking for "rendering in progress" which can miss timing gaps
  const allEditPlansHaveTerminalOutput = editPlans && editPlans.length > 0 
    ? editPlans.every(plan => {
        const planOutputs = outputs?.filter(o => o.edit_plan_id === plan.id) || [];
        // Plan has a terminal output if any output is 'ready' or 'failed'
        return planOutputs.some(o => o.status === 'ready' || o.status === 'failed');
      })
    : false;
  
  // Check if there are renders still in progress
  // IMPORTANT: Only consider outputs as "rendering" if:
  // 1. There's an active auto_process job, OR
  // 2. There's a manual render in progress (renderingAll/renderingPlanIds), OR
  // 3. The output was updated recently (compositor heartbeats update updated_at)
  // Using updated_at instead of created_at catches long-running renders that are still being processed
  // Threshold set to 30 minutes to accommodate long video renders
  const RECENT_OUTPUT_THRESHOLD_MS = 30 * 60 * 1000; // 30 minutes
  const hasActiveRenderJob = autoProcessJobActive || renderingAll || renderingPlanIds.size > 0;
  
  const hasRenderingInProgress = editPlans?.some(plan => {
    const planOutputs = outputs?.filter(o => o.edit_plan_id === plan.id) || [];
    return planOutputs.some(o => {
      const isRenderingStatus = o.status === 'rendering' || o.status === 'pending';
      if (!isRenderingStatus) return false;
      
      // If there's an active job, trust the database status
      if (hasActiveRenderJob) return true;
      
      // Otherwise, only consider it rendering if updated recently
      // Use updated_at (reflects compositor heartbeats) with fallback to created_at
      const lastActivity = new Date((o as { updated_at?: string }).updated_at || o.created_at).getTime();
      const now = Date.now();
      return (now - lastActivity) < RECENT_OUTPUT_THRESHOLD_MS;
    });
  }) || false;
  
  // Detect "recovery mode" - auto_process job failed but clips are still analyzing
  // This happens when the Reaper picks up clips after an edge function timeout
  const hasAnalyzingClips = clips?.some(c => c.status === 'analyzing') || false;
  const autoProcessJobFailed = autoProcessJob?.status === 'failed';
  const isRecoveryInProgress = autoProcessJobFailed && hasAnalyzingClips;
  
  // Auto-processing is active until:
  // - We're starting (optimistic)
  // - Job is pending/running
  // - Job completed (relative to current plans) but NOT all edit plans have terminal outputs yet
  // - Job completed and there are still renders in progress (verified as recent)
  // - Job FAILED but clips are still analyzing (Reaper recovery)
  // SAFETY NET: If ALL outputs for ALL plans are terminal, force complete regardless of job status
  // This prevents UI from getting stuck when job fails but renders succeed
  // IMPORTANT: Only apply forcedComplete when there's NO active auto-process job
  // Otherwise it incorrectly marks old completed outputs as "forcing" the new run to complete
  const forcedComplete = !autoProcessStarting && !autoProcessJobActive && 
    editPlans && editPlans.length > 0 && editPlans.every(plan => {
      const planOutputs = outputs?.filter(o => o.edit_plan_id === plan.id) || [];
      return planOutputs.length > 0 && planOutputs.every(o => 
        o.status === 'ready' || o.status === 'failed' || o.status === 'cancelled'
      );
    });

  const isAutoProcessing = autoProcessStarting || 
    autoProcessJobActive || 
    (autoProcessRecentlyCompleted && !allEditPlansHaveTerminalOutput) ||
    (autoProcessRecentlyCompleted && hasRenderingInProgress) ||
    isRecoveryInProgress;
  
  // Effective auto-processing: FALSE if forcedComplete (all outputs terminal)
  const isAutoProcessingEffective = isAutoProcessing && !forcedComplete;

  /**
   * Initialize collapsed state based on auto-processing status
   * Only sets initial value if no persisted value exists (null state)
   */
  useEffect(() => {
    if (clipsCollapsed === null) {
      setClipsCollapsed(isAutoProcessingEffective);
    }
    if (briefCollapsed === null) {
      setBriefCollapsed(isAutoProcessingEffective);
    }
  }, [isAutoProcessingEffective, clipsCollapsed, briefCollapsed]);

  /**
   * Persist collapsed state to localStorage when it changes
   */
  useEffect(() => {
    if (clipsCollapsed !== null) {
      localStorage.setItem(`project-${id}-clipsCollapsed`, String(clipsCollapsed));
    }
  }, [clipsCollapsed, id]);

  useEffect(() => {
    if (briefCollapsed !== null) {
      localStorage.setItem(`project-${id}-briefCollapsed`, String(briefCollapsed));
    }
  }, [briefCollapsed, id]);

  /**
   * Continuously refetch data while auto-process is running
   * This ensures UI stays updated during background processing
   */
  useEffect(() => {
    if (!isAutoProcessingEffective) return;
    
    // Poll all related data every 2 seconds while auto-processing for faster UI updates
    const interval = setInterval(() => {
      queryClient.invalidateQueries({ queryKey: ['clips', id] });
      queryClient.invalidateQueries({ queryKey: ['edit_plans', id] });
      queryClient.invalidateQueries({ queryKey: ['stage1-jobs', id] });
      queryClient.invalidateQueries({ queryKey: ['stage2-jobs', id] });
      queryClient.invalidateQueries({ queryKey: ['outputs', id] });
    }, 2000);
    
    return () => clearInterval(interval);
  }, [isAutoProcessingEffective, queryClient, id]);

  // Show success toast only when ALL renders are complete (terminal output state)
  // Only triggers if user witnessed the job running (prevents toast on page refresh)
  useEffect(() => {
    const jobComplete = autoProcessJob?.status === 'complete';
    const shouldShowToast = jobComplete && 
      allEditPlansHaveTerminalOutput && 
      !autoProcessCompletionToastShownRef.current &&
      userWitnessedAutoProcessRunningRef.current;
      
    if (shouldShowToast) {
      autoProcessCompletionToastShownRef.current = true;
      toast({ 
        title: 'Auto Process Complete', 
        description: 'All videos have been rendered successfully.',
        variant: 'success',
        isImportant: true,
        relatedId: id,
        relatedType: 'project',
      });
    }
  }, [autoProcessJob?.status, allEditPlansHaveTerminalOutput, toast, id]);

  // SELF-HEALING FOR STUCK CLIP STATES
  // =============================================
  
  // If the UI ever detects clips that look "stuck" in analyzing state while
  // no Stage 1 jobs are active, force a fresh refetch of clips + jobs so the
  // card cannot get permanently out of sync with the database.
  const hasAnyStuckClipsGlobal = useMemo(() => {
    if (!clips || clips.length === 0) return false;
    const hasActiveJobs = activeStage1Jobs.length > 0;
    return clips.some((c) => c.status === 'analyzing' && !(hasActiveJobs || analyzing || isAutoProcessingEffective));
  }, [clips, activeStage1Jobs, analyzing, isAutoProcessing]);

  useEffect(() => {
    if (!id) return;
    if (!hasAnyStuckClipsGlobal) return;

    console.warn('[Stage1] Detected stuck analyzing clips, forcing refetch of clips & stage1-jobs');
    refetchClips();
    refetchStage1Job();
  }, [hasAnyStuckClipsGlobal, id, refetchClips, refetchStage1Job]);

  /**
   * Subscribe to real-time job status updates for instant UI feedback
   * This provides faster updates than polling alone
   */
  useEffect(() => {
    if (!id) return;

    const channel: RealtimeChannel = supabase
      .channel(`jobs-status-${id}`)
      .on(
        'postgres_changes',
        {
          event: 'UPDATE',
          schema: 'public',
          table: 'jobs',
          filter: `project_id=eq.${id}`,
        },
        (payload) => {
          const jobType = payload.new.type;
          // Instantly refetch the relevant job query
          if (jobType === 'stage1') {
            queryClient.invalidateQueries({ queryKey: ['stage1-jobs', id] });
            queryClient.invalidateQueries({ queryKey: ['clips', id] });
          } else if (jobType === 'stage2') {
            queryClient.invalidateQueries({ queryKey: ['stage2-jobs', id] });
            queryClient.invalidateQueries({ queryKey: ['edit_plans', id] });
          } else if (jobType === 'auto_process') {
            queryClient.invalidateQueries({ queryKey: ['auto-process-job', id] });
          }
        }
      )
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'jobs',
          filter: `project_id=eq.${id}`,
        },
        (payload) => {
          const jobType = payload.new.type;
          if (jobType === 'stage1') {
            queryClient.invalidateQueries({ queryKey: ['stage1-jobs', id] });
          } else if (jobType === 'stage2') {
            queryClient.invalidateQueries({ queryKey: ['stage2-jobs', id] });
          } else if (jobType === 'auto_process') {
            queryClient.invalidateQueries({ queryKey: ['auto-process-job', id] });
          }
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [id, queryClient]);

  /** Refs for all video player elements to control playback */
  const videoRefs = useRef<Map<string, HTMLVideoElement>>(new Map());
  
  /** Track if the video is currently playing */
  const [isVideoPlaying, setIsVideoPlaying] = useState(false);
  
  /** Track if video controls should be shown (hidden on initial play, shown on tap) */
  const [showVideoControls, setShowVideoControls] = useState(false);
  
  /** Track if selected video is buffering/loading */
  const [isVideoBuffering, setIsVideoBuffering] = useState(false);

  /** Optimistic outputs (shown immediately when render starts, before DB confirms) */
  const [optimisticOutputs, setOptimisticOutputs] = useState<Array<{
    id: string;
    edit_plan_id: string;
    status: 'pending';
    created_at: string;
  }>>([]);

  /**
   * Clear optimistic renderingPlanIds ONLY when the LATEST output reaches TERMINAL status (ready/failed)
   * Keep the plan in the set while pending/rendering to prevent UI flickering
   * This ensures Stage 3 shows as "Running" continuously from click until video is done
   * 
   * IMPORTANT: When re-rendering, a plan may have old outputs in terminal state.
   * We must check the MOST RECENT output, not just any output.
   */
  useEffect(() => {
    if (outputs && outputs.length > 0 && renderingPlanIds.size > 0) {
      setRenderingPlanIds(prev => {
        const newMap = new Map<string, number>();
        prev.forEach((renderStartTime, planId) => {
          // Get all outputs for this plan
          const planOutputs = outputs.filter(o => o.edit_plan_id === planId);
          if (planOutputs.length === 0) {
            // No outputs yet - keep in rendering map
            newMap.set(planId, renderStartTime);
            return;
          }
          
          // Find outputs created AFTER the render was started
          const outputsAfterRenderStart = planOutputs.filter(o => 
            new Date(o.created_at).getTime() >= renderStartTime
          );
          
          if (outputsAfterRenderStart.length === 0) {
            // No new outputs since render started - keep in map
            newMap.set(planId, renderStartTime);
            return;
          }
          
          // Check if any new output is in terminal state
          const latestNewOutput = outputsAfterRenderStart.sort((a, b) => 
            new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
          )[0];
          
          const isLatestTerminal = latestNewOutput.status === 'ready' || latestNewOutput.status === 'failed';
          if (!isLatestTerminal) {
            // Latest new output is still pending/rendering - keep in map
            newMap.set(planId, renderStartTime);
          }
          // If terminal, don't add to newMap (remove from tracking)
        });
        return newMap;
      });
    }
  }, [outputs, renderingPlanIds.size]);

  /**
   * Initiates Stage 3 video rendering for a specific edit plan
   * 
   * The edge function (render-video):
   * 1. Loads the edit plan JSON
   * 2. Generates signed URLs for all video clips
   * 3. Synthesizes voiceover audio with ElevenLabs TTS
   * 4. Builds Shotstack edit JSON with video, audio, and subtitles
   * 5. Submits to Shotstack for rendering
   * 6. Creates output record with 'rendering' status
   * 
   * @param {string} editPlanId - ID of the edit plan to render
   */
  const handleRenderPlan = async (editPlanId: string) => {
    try {
      // Optimistically add to rendering map with current timestamp
      const renderStartTime = Date.now();
      setRenderingPlanIds(prev => new Map(prev).set(editPlanId, renderStartTime));
      const optimisticId = `optimistic-${editPlanId}-${Date.now()}`;
      setOptimisticOutputs(prev => [...prev, {
        id: optimisticId,
        edit_plan_id: editPlanId,
        status: 'pending' as const,
        created_at: new Date().toISOString(),
      }]);
      
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) {
        toast({ title: 'Error', description: 'Please log in to render videos', variant: 'destructive' });
        // Remove optimistic state on error
        setRenderingPlanIds(prev => { const n = new Map(prev); n.delete(editPlanId); return n; });
        setOptimisticOutputs(prev => prev.filter(o => o.id !== optimisticId));
        return;
      }

      const { error } = await supabase.functions.invoke('render-video', {
        body: { 
          projectId: id,
          editPlanId: editPlanId
        },
      });

      if (error) {
        throw new Error(error.message || 'Failed to start render');
      }

      toast({ 
        title: 'Render Started', 
        description: 'Your video is being rendered. This may take a few minutes.' 
      });

      // Refetch outputs - will replace optimistic with real data
      await refetchOutputs();
      
      // Clear optimistic output (real one now exists)
      setOptimisticOutputs(prev => prev.filter(o => o.id !== optimisticId));
      // Keep in renderingPlanIds until output query shows rendering/ready status

    } catch (error) {
      console.error('Failed to start render:', error);
      toast({ 
        title: 'Error', 
        description: error instanceof Error ? error.message : 'Failed to start render',
        variant: 'destructive' 
      });
      // Remove from rendering set on error
      setRenderingPlanIds(prev => { const n = new Map(prev); n.delete(editPlanId); return n; });
      setOptimisticOutputs(prev => prev.filter(o => o.edit_plan_id !== editPlanId));
    }
  };

  /**
   * Manually checks the render status for a specific output
   * Called when user clicks "Refresh" on a rendering output
   * 
   * @param {string} outputId - ID of the output to check
   */
  const handleCheckRenderStatus = async (outputId: string) => {
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) return;

      const response = await fetch(
        'https://brudehyljuveopcugwxm.supabase.co/functions/v1/check-render-status',
        {
          method: 'POST',
          headers: {
            'Authorization': `Bearer ${session.access_token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ outputId }),
        }
      );

      if (response.ok) {
        refetchOutputs();
      }
    } catch (error) {
      console.error('Failed to check render status:', error);
    }
  };

  // =============================================
  // HELPER FUNCTIONS
  // =============================================
  
  /**
   * Gets all outputs associated with a specific edit plan
   * 
   * @param {string} editPlanId - The edit plan ID to filter by
   * @returns {Array} Outputs for the specified plan
   */
  const getOutputsForPlan = (editPlanId: string) => {
    return outputs?.filter(o => o.edit_plan_id === editPlanId) || [];
  };

  /**
   * Shows a hint toast about using individual plan render buttons
   * Kept for backwards compatibility with the "Render Videos" button
   */
  const handleRender = () => {
    toast({ title: 'Render Videos', description: 'Use the Render button on each edit plan to render videos.' });
  };

  /**
   * Renders ALL edit plans simultaneously in parallel
   * Only available when there are multiple edit plans
   */
  const handleRenderAllPlans = async () => {
    if (!editPlans || editPlans.length === 0) return;
    
    try {
      setRenderingAll(true);
      
      // Optimistically add all plans to rendering map with current timestamp
      const planIds = editPlans.map(p => p.id);
      const renderStartTime = Date.now();
      setRenderingPlanIds(prev => {
        const newMap = new Map(prev);
        planIds.forEach(id => newMap.set(id, renderStartTime));
        return newMap;
      });
      
      const newOptimisticOutputs = planIds.map(planId => ({
        id: `optimistic-${planId}-${Date.now()}`,
        edit_plan_id: planId,
        status: 'pending' as const,
        created_at: new Date().toISOString(),
      }));
      setOptimisticOutputs(prev => [...prev, ...newOptimisticOutputs]);
      
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) {
        toast({ title: 'Error', description: 'Please log in to render videos', variant: 'destructive' });
        // Clear optimistic state on error
        setRenderingPlanIds(new Map());
        setOptimisticOutputs([]);
        setRenderingAll(false);
        return;
      }

      // Render all plans in parallel
      const renderPromises = editPlans.map(async (plan) => {
        try {
          const { error } = await supabase.functions.invoke('render-video', {
            body: { 
              projectId: id,
              editPlanId: plan.id
            },
          });
          
          if (error) {
            throw new Error(error.message || 'Failed to start render');
          }
          return { success: true, planId: plan.id };
        } catch (error) {
          console.error(`Failed to render plan ${plan.id}:`, error);
          return { success: false, planId: plan.id, error };
        }
      });

      const results = await Promise.all(renderPromises);
      const successCount = results.filter(r => r.success).length;
      const errorCount = results.filter(r => !r.success).length;

      toast({ 
        title: 'Render Started', 
        description: `${successCount} video(s) are being rendered.${errorCount > 0 ? ` ${errorCount} failed to start.` : ''}`
      });

      // Refetch outputs to show the new rendering outputs
      await refetchOutputs();
      
      // Clear optimistic outputs (real ones now exist in DB)
      // Keep renderingPlanIds populated - they'll be cleared by the useEffect when outputs confirm
      setOptimisticOutputs([]);
      setRenderingAll(false);

    } catch (error) {
      console.error('Failed to start batch render:', error);
      toast({ 
        title: 'Error', 
        description: error instanceof Error ? error.message : 'Failed to start renders',
        variant: 'destructive' 
      });
      // Clear optimistic state on error
      setRenderingPlanIds(new Map());
      setOptimisticOutputs([]);
      setRenderingAll(false);
    }
  };

  /**
   * Renders specific edit plans by their IDs
   * Used by the RerenderDialog for selective re-rendering
   */
  const handleRenderSpecificPlans = async (planIds: string[]) => {
    if (planIds.length === 0) return;
    
    try {
      setRenderingAll(true);
      
      // Optimistically add plans to rendering map with current timestamp
      const renderStartTime = Date.now();
      setRenderingPlanIds(prev => {
        const newMap = new Map(prev);
        planIds.forEach(id => newMap.set(id, renderStartTime));
        return newMap;
      });
      
      const newOptimisticOutputs = planIds.map(planId => ({
        id: `optimistic-${planId}-${Date.now()}`,
        edit_plan_id: planId,
        status: 'pending' as const,
        created_at: new Date().toISOString(),
      }));
      setOptimisticOutputs(prev => [...prev, ...newOptimisticOutputs]);
      
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) {
        toast({ title: 'Error', description: 'Please log in to render videos', variant: 'destructive' });
        setRenderingPlanIds(new Map());
        setOptimisticOutputs([]);
        setRenderingAll(false);
        return;
      }

      // Render selected plans in parallel
      const renderPromises = planIds.map(async (planId) => {
        try {
          const { error } = await supabase.functions.invoke('render-video', {
            body: { 
              projectId: id,
              editPlanId: planId
            },
          });
          
          if (error) {
            throw new Error(error.message || 'Failed to start render');
          }
          return { success: true, planId };
        } catch (error) {
          console.error(`Failed to render plan ${planId}:`, error);
          return { success: false, planId, error };
        }
      });

      const results = await Promise.all(renderPromises);
      const successCount = results.filter(r => r.success).length;
      const errorCount = results.filter(r => !r.success).length;

      toast({ 
        title: 'Render Started', 
        description: `${successCount} video(s) are being rendered.${errorCount > 0 ? ` ${errorCount} failed to start.` : ''}`
      });

      await refetchOutputs();
      setOptimisticOutputs([]);
      setRenderingAll(false);

    } catch (error) {
      console.error('Failed to start renders:', error);
      toast({ 
        title: 'Error', 
        description: error instanceof Error ? error.message : 'Failed to start renders',
        variant: 'destructive' 
      });
      setRenderingPlanIds(new Map());
      setOptimisticOutputs([]);
      setRenderingAll(false);
    }
  };

  /**
   * Resumes rendering for edit plans that have no outputs
   * This is a manual recovery option when Stage 3 never started (e.g., auto-process timeout)
   */
  const handleResumeRendering = async () => {
    if (!editPlans || editPlans.length === 0) return;
    
    // Find plans that have no outputs at all
    const plansWithoutOutputs = editPlans.filter(plan => {
      const planOutputs = outputs?.filter(o => o.edit_plan_id === plan.id) || [];
      // Also check optimistic outputs
      const optimisticPlanOutputs = optimisticOutputs.filter(o => o.edit_plan_id === plan.id);
      return planOutputs.length === 0 && optimisticPlanOutputs.length === 0;
    });
    
    if (plansWithoutOutputs.length === 0) {
      toast({ title: 'No plans to resume', description: 'All plans already have renders in progress or completed.' });
      return;
    }
    
    // Use existing handler to render these plans
    await handleRenderSpecificPlans(plansWithoutOutputs.map(p => p.id));
  };

  // =============================================
  // HANDLERS - AUTO PROCESS ALL STAGES
  // =============================================
  
  /**
   * Automatically runs all three stages sequentially:
   * 1. Analyze Clips - waits for completion
   * 2. Generate Plans - waits for completion  
   * 3. Render Videos - starts render for all plans
   * 
   * Monitors job statuses and waits for each stage to complete
   * before proceeding to the next stage.
   */
  const handleAutoProcess = async (startFromStage?: 1 | 2 | 3) => {
    if (!clips || clips.length === 0) {
      toast({ title: 'No Clips', description: 'Please upload clips before auto-processing.', variant: 'destructive' });
      return;
    }

    try {
      setAutoProcessStarting(true);
      setClipsCollapsed(true); // Collapse clips section
      setBriefCollapsed(true); // Collapse brief section
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) {
        toast({ title: 'Error', description: 'Please log in to process videos', variant: 'destructive' });
        setAutoProcessStarting(false);
        return;
      }

      // Call the server-side auto-process function
      // This runs all stages in the background so user doesn't need to stay on page
      const { error } = await supabase.functions.invoke('auto-process', {
        body: { 
          projectId: id,
          ...(startFromStage && { startFromStage })
        },
      });

      if (error) {
        throw new Error(error.message || 'Failed to start auto process');
      }

      const stageNames: Record<number, string> = { 1: 'Analysis', 2: 'Plan Generation', 3: 'Rendering' };
      toast({ 
        title: 'Auto Process Started', 
        description: startFromStage 
          ? `Starting from ${stageNames[startFromStage]}. Subsequent stages will run automatically.`
          : 'All stages will run in the background. You can navigate away - videos will be ready when complete.' 
      });

      // Refetch job status to show progress - this will update isAutoProcessing
      await refetchAutoProcessJob();
      await refetchStage1Job();
      await refetchStage2Job();

    } catch (error) {
      console.error('Auto process failed:', error);
      toast({ 
        title: 'Auto Process Failed', 
        description: error instanceof Error ? error.message : 'An error occurred during processing',
        variant: 'destructive' 
      });
    } finally {
      setAutoProcessStarting(false);
    }
  };

  // =============================================
  // LOADING STATE
  // =============================================
  
  if (projectLoading) {
    return (
      <div className="min-h-dvh flex flex-col items-center justify-center bg-background gap-3">
        <img src={viralnowLogo} alt="ViralNow" className="h-12 w-auto object-contain animate-pulse" />
        <Loader2 className="h-5 w-5 animate-spin text-primary" />
      </div>
    );
  }

  // =============================================
  // NOT FOUND STATE
  // =============================================
  
  if (!project) {
    return (
      <div className="min-h-dvh flex items-center justify-center bg-background px-4">
        <div className="text-center p-6 w-full max-w-sm">
          <div className="h-14 w-14 rounded-2xl bg-secondary flex items-center justify-center mx-auto mb-4">
            <FileVideo className="h-7 w-7 text-muted-foreground" />
          </div>
          <h2 className="text-xl font-bold mb-2">Project not found</h2>
          <p className="text-muted-foreground text-sm mb-6">
            This project may have been deleted or you don't have access.
          </p>
          <Button size="lg" onClick={() => navigate('/dashboard')} className="w-full">
            Go to Dashboard
          </Button>
        </div>
      </div>
    );
  }

  // =============================================
  // MAIN RENDER
  // =============================================
  
  return (
    <div className="min-h-dvh bg-background flex flex-col relative overflow-hidden">
      {/* Decorative orb - matches Dashboard styling */}
      <div className="absolute -top-32 -right-32 w-96 h-96 bg-gradient-to-br from-primary/15 to-accent-vibrant/10 rounded-full blur-3xl pointer-events-none" />
      
      {/* Header - Compact mobile-first sticky header */}
      <PageHeader
        title={project.name}
        backTo="/dashboard"
        logo={
          <img 
            src={zapLogo} 
            alt="Zap" 
            className="h-8 w-8 flex-shrink-0 -translate-y-[1px]"
          />
        }
        actions={
          <Button
            variant="ghost"
            size="icon"
            onClick={() => setDeleteDialogOpen(true)}
            className="h-9 w-9 flex-shrink-0 text-muted-foreground hover:text-destructive hover:bg-destructive/10 transition-colors"
          >
            <Trash2 className="h-4 w-4" />
          </Button>
        }
      />

      {/* Main Content */}
      <main className="flex-1 container-mobile py-4 space-y-4 relative">
        {/* =============================================
         * CLIPS SECTION
         * - Upload new video clips
         * - View and manage existing clips
         * - Shows upload progress during file uploads
         * ============================================= */}
        <Collapsible open={clipsCollapsed === null ? true : !clipsCollapsed} onOpenChange={(open) => setClipsCollapsed(!open)}>
          <section className="bg-card rounded-2xl border border-border/40 shadow-card overflow-hidden animate-fade-in-up">
            {/* Section Header - Always clickable for expand/collapse */}
            <CollapsibleTrigger asChild>
              <div className={`p-4 ${clipsCollapsed !== true ? 'border-b border-border/30' : ''} cursor-pointer hover:bg-muted/30 transition-colors`}>
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5 min-w-0 flex-1">
                    <div className="h-8 w-8 rounded-lg bg-gradient-to-br from-primary/20 via-primary/10 to-transparent border border-primary/20 flex items-center justify-center flex-shrink-0 shadow-[0_0_12px_-3px_hsl(var(--primary)/0.3)]">
                      <FileVideo className="h-4 w-4 text-primary" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <h2 className="text-base font-semibold">Video Clips</h2>
                        {/* Collapsed summary badge */}
                        {clipsCollapsed === true && clips && clips.length > 0 && (
                          <span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium bg-primary/10 text-primary">
                            {clips.length} clip{clips.length !== 1 ? 's' : ''}
                          </span>
                        )}
                      </div>
                      {clipsCollapsed !== true && (
                        <p className="text-xs text-muted-foreground hidden sm:block">Upload your raw video clips</p>
                      )}
                      {/* Collapsed preview text */}
                      {clipsCollapsed === true && clips && clips.length > 0 && (
                        <p className="text-xs text-muted-foreground truncate max-w-[200px] sm:max-w-none">
                          {clips.slice(0, 2).map(c => c.original_filename).join(', ')}
                          {clips.length > 2 && ` +${clips.length - 2} more`}
                        </p>
                      )}
                    </div>
                  </div>
                  <div className="flex items-center gap-2 flex-shrink-0">
                    {/* Expand/Collapse indicator - always visible, rotates based on state */}
                    <ChevronDown className={`h-4 w-4 text-muted-foreground transition-transform duration-200 ${clipsCollapsed !== true ? 'rotate-180' : ''}`} />
                    {/* Upload button - always visible, stop propagation to prevent collapse toggle */}
                    <label 
                      className="relative cursor-pointer"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <Input
                        type="file"
                        accept="video/*"
                        multiple
                        onChange={handleFileUpload}
                        className="sr-only"
                        disabled={uploading}
                        id="clip-upload-input"
                      />
                      <span 
                        className={`inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-lg text-sm font-semibold gradient-vibrant animate-gradient text-white h-9 px-4 shadow-glow hover:shadow-glow-lg hover:scale-[1.02] active:scale-[0.98] transition-all duration-200 ${uploading ? 'opacity-50 pointer-events-none' : ''}`}
                      >
                        {uploading ? (
                          <Loader2 className="h-4 w-4 animate-spin" />
                        ) : (
                          <Upload className="h-4 w-4" />
                        )}
                        <span className="hidden sm:inline">{uploading ? 'Uploading...' : 'Upload'}</span>
                      </span>
                    </label>
                  </div>
                </div>
              </div>
            </CollapsibleTrigger>
            
            {/* Section Content - Collapsible */}
            <CollapsibleContent>
              <div className="p-4">
                {/* Upload Progress Indicators - Only show active uploads (not complete) since completed uploads appear in the clips list */}
                {(() => {
                  const activeUploads = uploadProgress.filter(item => item.status !== 'complete');
                  return activeUploads.length > 0 && (
                    <div className="space-y-2.5 mb-3">
                      {uploadProgress.map((item, index) => {
                        if (item.status === 'complete') return null;
                        const isCancelled = item.status === 'cancelled';
                        const isError = item.status === 'error';
                        const isUploading = item.status === 'uploading' || item.status === 'pending';
                        
                        return (
                          <div 
                            key={`upload-${index}`}
                            className={`p-3 rounded-xl animate-fade-in-up ${
                              isError || isCancelled
                                ? 'bg-destructive/10 border border-destructive/20' 
                                : 'bg-secondary/60 border border-border/30'
                            }`}
                          >
                            <div className="flex items-center gap-2.5">
                              {/* Status Icon */}
                              {isError || isCancelled ? (
                                <AlertCircle className="h-4 w-4 text-destructive flex-shrink-0" />
                              ) : (
                                <CloudUpload className="h-4 w-4 text-primary animate-pulse flex-shrink-0" />
                              )}
                              
                              {/* File Info & Progress */}
                              <div className="flex-1 min-w-0">
                                <p className="text-sm font-medium truncate">{item.filename}</p>
                                {!isError && !isCancelled && (
                                  <div className="flex items-center gap-2 mt-1.5">
                                    <Progress value={item.progress} className="h-1.5 flex-1" />
                                    <span className="text-xs text-muted-foreground flex-shrink-0 w-10 text-right">
                                      {item.progress}%
                                    </span>
                                  </div>
                                )}
                                {(isError || isCancelled) && item.error && (
                                  <p className="text-xs text-destructive/80 mt-0.5">{item.error}</p>
                                )}
                              </div>
                              
                              {/* Cancel Button */}
                              {isUploading && (
                                <Button
                                  variant="ghost"
                                  size="icon"
                                  onClick={() => cancelUpload(index)}
                                  className="h-7 w-7 text-muted-foreground hover:text-destructive hover:bg-destructive/10 flex-shrink-0"
                                  title="Cancel upload"
                                >
                                  <X className="h-3.5 w-3.5" />
                                </Button>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  );
                })()}

                {/* Clips List */}
                {clipsLoading ? (
                  <div className="flex items-center justify-center py-8">
                    <Loader2 className="h-5 w-5 animate-spin text-primary" />
                  </div>
                ) : clips?.length === 0 && uploadProgress.filter(u => u.status !== 'complete').length === 0 ? (
                  <div className="text-center py-8">
                    <div className="h-12 w-12 rounded-xl bg-secondary flex items-center justify-center mx-auto mb-3">
                      <FileVideo className="h-6 w-6 text-muted-foreground" />
                    </div>
                    <p className="text-sm text-muted-foreground">
                      No clips uploaded yet. Upload some video files to get started.
                    </p>
                  </div>
                ) : (
                  <div className="space-y-2">
                    {clips?.filter(clip => {
                      // Hide clips that are currently tracked in uploadProgress (any status except complete)
                      // to avoid duplicate display (upload progress cards + database clips)
                      // This covers: uploading, pending, error, cancelled states
                      const isTrackedInProgress = uploadProgress.some(
                        up => up.filename === clip.original_filename && up.status !== 'complete'
                      );
                      return !isTrackedInProgress;
                    }).map((clip, index) => {
                      // Detect STUCK clips: uses heartbeat-aware detection for Reaper compatibility
                      const isAnalyzingJobActive = stage1Job?.status === 'pending' || stage1Job?.status === 'running';
                      const isClipStuck = isClipTrulyStuck(clip, isAnalyzingJobActive, analyzing, isAutoProcessing);
                      // Determine effective status for display
                      const displayStatus = isClipStuck ? 'stuck' : clip.status;
                      // Calculate ETA for analyzing clips
                      const analysisETA = displayStatus === 'analyzing' 
                        ? calculateAnalysisETA((clip as { file_size_bytes?: number }).file_size_bytes) 
                        : '';
                      
                      return (
                        <div 
                          key={clip.id} 
                          className="flex items-center justify-between p-3 bg-secondary/40 rounded-xl gap-3 animate-fade-in-up"
                          style={{ animationDelay: `${index * 0.03}s` }}
                        >
                          <div className="min-w-0 flex-1">
                            <p className="text-sm font-medium truncate">{clip.original_filename}</p>
                            <div className="flex items-center gap-2 mt-1">
                              {/* Clip Status Badge with ETA */}
                              <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium ${
                                displayStatus === 'uploaded' ? 'bg-success/15 text-success' :
                                displayStatus === 'analyzed' ? 'bg-primary/15 text-primary' :
                                displayStatus === 'error' ? 'bg-destructive/15 text-destructive' :
                                displayStatus === 'stuck' ? 'bg-destructive/15 text-destructive' :
                                displayStatus === 'analyzing' ? 'bg-amber-500/15 text-amber-600 dark:text-amber-400' :
                                displayStatus === 'uploading' ? 'bg-warning/15 text-warning' :
                                'bg-secondary text-secondary-foreground'
                              }`}>
                                {displayStatus === 'analyzing' && (
                                  <Loader2 className="h-3 w-3 mr-1 animate-spin" />
                                )}
                                {displayStatus === 'stuck' && (
                                  <AlertCircle className="h-3 w-3 mr-1" />
                                )}
                                {displayStatus === 'uploading' && (
                                  <Loader2 className="h-3 w-3 mr-1 animate-spin" />
                                )}
                                {displayStatus === 'error' && (
                                  <AlertCircle className="h-3 w-3 mr-1" />
                                )}
                                {displayStatus === 'error' ? 'Interrupted' : 
                                 displayStatus === 'stuck' ? 'stuck - retry' : 
                                 displayStatus}
                                {/* Show ETA for analyzing clips */}
                                {displayStatus === 'analyzing' && analysisETA && (
                                  <span className="ml-1 opacity-80">{analysisETA}</span>
                                )}
                              </span>
                              {/* Show re-upload action for failed clips */}
                              {displayStatus === 'error' && (
                                <button
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    e.preventDefault();
                                    // Open file picker first, then delete on selection
                                    const fileInput = document.getElementById('clip-upload-input') as HTMLInputElement;
                                    if (fileInput) {
                                      // Store clip ID to delete after user selects file
                                      fileInput.dataset.replaceClipId = clip.id;
                                      fileInput.click();
                                    }
                                  }}
                                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium bg-primary/15 text-primary hover:bg-primary/25 active:scale-95 transition-all"
                                >
                                  <Upload className="h-3 w-3" />
                                  Re-upload
                                </button>
                              )}
                              {/* Cloud indicator */}
                              {clip.gcs_uri && (
                                <CloudUpload className="h-3 w-3 text-muted-foreground" />
                              )}
                            </div>
                          </div>
                          {/* Delete Button */}
                          <Button
                            variant="ghost"
                            size="icon"
                            onClick={() => deleteClip.mutate(clip.id)}
                            className="h-8 w-8 flex-shrink-0 text-muted-foreground hover:text-destructive hover:bg-destructive/10"
                          >
                            <Trash2 className="h-4 w-4" />
                          </Button>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </CollapsibleContent>
          </section>
        </Collapsible>

        {/* =============================================
         * BRIEF SETTINGS SECTION
         * - Configure video type, platform, duration
         * - Set tone and call-to-action
         * - Specify number of variant plans to generate
         * ============================================= */}
        <Collapsible open={briefCollapsed === null ? true : !briefCollapsed} onOpenChange={(open) => setBriefCollapsed(!open)}>
          <section className="bg-card rounded-2xl border border-border/40 shadow-card overflow-hidden animate-fade-in-up stagger-1">
            {/* Section Header - Always clickable for expand/collapse */}
            <CollapsibleTrigger asChild>
              <div className={`p-4 ${briefCollapsed !== true ? 'border-b border-border/30' : ''} cursor-pointer hover:bg-muted/30 transition-colors`}>
                <div className="flex items-center justify-between gap-2.5">
                  <div className="flex items-center gap-2.5 min-w-0 flex-1">
                    <div className="h-8 w-8 rounded-lg bg-gradient-to-br from-primary/20 via-primary/10 to-transparent border border-primary/20 flex items-center justify-center flex-shrink-0 shadow-[0_0_12px_-3px_hsl(var(--primary)/0.3)]">
                      <FileText className="h-4 w-4 text-primary" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <h2 className="text-base font-semibold">Target Brief</h2>
                      {briefCollapsed !== true && (
                        <p className="text-xs text-muted-foreground hidden sm:block">Configure your video editing parameters</p>
                      )}
                      {/* Collapsed preview - show key settings */}
                      {briefCollapsed === true && (
                        <p className="text-xs text-muted-foreground truncate">
                          {[
                            project.video_type,
                            project.target_platform,
                            project.target_duration_seconds ? `${project.target_duration_seconds}s` : null,
                            project.tone,
                            project.num_variants ? `${project.num_variants} variant${project.num_variants !== 1 ? 's' : ''}` : null
                          ].filter(Boolean).join(' • ') || 'Tap to configure'}
                        </p>
                      )}
                    </div>
                  </div>
                  {/* Expand/Collapse indicator - always visible, rotates based on state */}
                  <ChevronDown className={`h-4 w-4 text-muted-foreground flex-shrink-0 transition-transform duration-200 ${briefCollapsed !== true ? 'rotate-180' : ''}`} />
                </div>
              </div>
            </CollapsibleTrigger>
            
            {/* Section Content - Collapsible */}
            <CollapsibleContent>
              <div className="p-4">
                <div className="grid gap-3 grid-cols-2 sm:grid-cols-3">
                  {/* Video Type */}
                  <div className="space-y-1.5">
                    <Label className="text-xs font-medium text-muted-foreground">Type</Label>
                    <Select
                      value={project.video_type || ''}
                      onValueChange={(value) => updateProject.mutate({ video_type: value })}
                    >
                      <SelectTrigger className="h-10 bg-secondary/40 border-0">
                        <SelectValue placeholder="Select" />
                      </SelectTrigger>
                      <SelectContent className="bg-popover border-border z-50">
                        <SelectItem value="tutorial">Tutorial</SelectItem>
                        <SelectItem value="promo">Promo</SelectItem>
                        <SelectItem value="vlog">Vlog</SelectItem>
                        <SelectItem value="review">Review</SelectItem>
                        <SelectItem value="story">Story</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>

                  {/* Platform */}
                  <div className="space-y-1.5">
                    <Label className="text-xs font-medium text-muted-foreground">Platform</Label>
                    <Select
                      value={project.target_platform || ''}
                      onValueChange={(value) => updateProject.mutate({ target_platform: value })}
                    >
                      <SelectTrigger className="h-10 bg-secondary/40 border-0">
                        <SelectValue placeholder="Select" />
                      </SelectTrigger>
                      <SelectContent className="bg-popover border-border z-50">
                        <SelectItem value="tiktok">TikTok</SelectItem>
                        <SelectItem value="instagram">Instagram</SelectItem>
                        <SelectItem value="youtube_shorts">YT Shorts</SelectItem>
                        <SelectItem value="youtube">YouTube</SelectItem>
                        <SelectItem value="twitter">Twitter/X</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>

                  {/* Duration */}
                  <div className="space-y-1.5">
                    <Label className="text-xs font-medium text-muted-foreground">Duration (s)</Label>
                    <Input
                      type="number"
                      inputMode="numeric"
                      placeholder="60"
                      min="1"
                      max="99"
                      value={localDuration}
                      onChange={(e) => {
                        const val = e.target.value;
                        if (val === '' || (parseInt(val) >= 1 && parseInt(val) <= 99)) {
                          setLocalDuration(val);
                        }
                      }}
                      onBlur={() => {
                        const val = parseInt(localDuration);
                        const dbVal = val >= 1 && val <= 99 ? val : null;
                        if (dbVal !== project.target_duration_seconds) {
                          updateProject.mutate({ target_duration_seconds: dbVal });
                        }
                      }}
                      className="h-10 bg-secondary/40 border-0"
                    />
                  </div>

                  {/* Tone */}
                  <div className="space-y-1.5">
                    <Label className="text-xs font-medium text-muted-foreground">Tone</Label>
                    <Select
                      value={project.tone || ''}
                      onValueChange={(value) => updateProject.mutate({ tone: value })}
                    >
                      <SelectTrigger className="h-10 bg-secondary/40 border-0">
                        <SelectValue placeholder="Select" />
                      </SelectTrigger>
                      <SelectContent className="bg-popover border-border z-50">
                        <SelectItem value="energetic">Energetic</SelectItem>
                        <SelectItem value="calm">Calm</SelectItem>
                        <SelectItem value="professional">Professional</SelectItem>
                        <SelectItem value="funny">Funny</SelectItem>
                        <SelectItem value="dramatic">Dramatic</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>

                  {/* Video Style (Logic Set) */}
                  {logicSets && logicSets.length > 0 && (
                    <div className="space-y-1.5">
                      <Label className="text-xs font-medium text-muted-foreground">Style</Label>
                      <Select
                        value={project.logic_set_id || 'default'}
                        onValueChange={(value) => updateProject.mutate({ logic_set_id: value === 'default' ? null : value })}
                      >
                        <SelectTrigger className="h-10 bg-secondary/40 border-0">
                          <SelectValue placeholder="Default" />
                        </SelectTrigger>
                        <SelectContent className="bg-popover border-border z-50">
                          <SelectItem value="default">
                            {logicSets.find(ls => ls.is_default)?.name || 'Default'}
                          </SelectItem>
                          {logicSets.filter(ls => !ls.is_default).map(ls => (
                            <SelectItem key={ls.id} value={ls.id}>
                              {ls.name}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                  )}

                  {/* Variants */}
                  <div className="space-y-1.5">
                    <Label className="text-xs font-medium text-muted-foreground">Variants</Label>
                    <Input
                      type="number"
                      inputMode="numeric"
                      min="1"
                      max="99"
                      placeholder="1"
                      value={localVariants}
                      onChange={(e) => {
                        const val = e.target.value;
                        if (val === '' || (parseInt(val) >= 1 && parseInt(val) <= 99)) {
                          setLocalVariants(val);
                        }
                      }}
                      onBlur={() => {
                        const val = parseInt(localVariants);
                        const dbVal = val >= 1 ? val : 1;
                        if (dbVal !== project.num_variants) {
                          updateProject.mutate({ num_variants: dbVal });
                        }
                      }}
                      className="h-10 bg-secondary/40 border-0"
                    />
                  </div>

                  {/* CTA */}
                  <div className="space-y-1.5 col-span-2 sm:col-span-1">
                    <Label className="text-xs font-medium text-muted-foreground">Call to Action</Label>
                    <Textarea
                      placeholder="e.g., Visit our website!"
                      value={localCTA}
                      onChange={(e) => setLocalCTA(e.target.value)}
                      onBlur={() => {
                        if (localCTA !== (project.call_to_action || '')) {
                          updateProject.mutate({ call_to_action: localCTA });
                        }
                      }}
                      className="bg-secondary/40 border-0 resize-none min-h-[40px] text-sm"
                      rows={1}
                    />
                  </div>
                </div>
              </div>
            </CollapsibleContent>
          </section>
        </Collapsible>

        {/* Project Subtitle Settings - Only shown when overrides are enabled */}
        {userSettings?.allow_project_subtitle_overrides && (
          <div className="animate-fade-in-up stagger-2">
            <ProjectSubtitleSettings
              projectId={id!}
              currentSettings={(project?.subtitle_settings as unknown as SubtitleSettingsData) || null}
              globalSettings={(userSettings?.subtitle_settings as unknown as SubtitleSettingsData) || null}
              onSave={saveProjectSubtitleSettings}
              isSaving={savingSubtitleSettings}
            />
          </div>
        )}

        {/* =============================================
         * PROCESSING STAGES SECTION
         * - Stage 1: Analyze clips with AI
         * - Stage 2: Generate edit plans
         * - Stage 3: Render final videos
         * ============================================= */}
        <section className="bg-card rounded-2xl border border-border/40 shadow-card overflow-hidden animate-fade-in-up stagger-2">
          {/* Section Header */}
          <div className="p-4 border-b border-border/30">
            <div className="flex items-center gap-2.5">
              <div className="h-8 w-8 rounded-lg bg-gradient-to-br from-primary/20 via-primary/10 to-transparent border border-primary/20 flex items-center justify-center flex-shrink-0 shadow-[0_0_12px_-3px_hsl(var(--primary)/0.3)]">
                <Play className="h-4 w-4 text-primary" />
              </div>
              <div>
                <h2 className="text-base font-semibold">Processing</h2>
                <p className="text-xs text-muted-foreground hidden sm:block">AI-powered video creation pipeline</p>
              </div>
            </div>
          </div>
          
          {/* Section Content - Vertical Stage Cards */}
          <div className="p-4 space-y-3">
            {/* Auto Process Button - Elegant Full Width */}
            {(() => {
              // During auto-processing, this is the ONLY place to stop
              const isButtonDisabled = !clips || clips.length === 0;
              const isCountingDown = countdownAutoProcess !== null;
              
              // Determine current stage for status display
              const getCurrentStage = () => {
                const hasAnalyzingClips = clips?.some(c => c.status === 'analyzing');
                const allClipsAnalyzed = clips && clips.length > 0 && clips.every(c => c.status === 'analyzed');
                const hasActivePlanning = activeStage2Jobs.length > 0 || generatingPlans;
                const hasRenderingOutputs = outputs?.some(o => o.status === 'rendering' || o.status === 'pending') || false;
                const plansGenerated = editPlans && editPlans.length > 0;
                const allPlansHaveTerminalOutput = plansGenerated && editPlans.every(plan => {
                  const planOutputs = outputs?.filter(o => o.edit_plan_id === plan.id) || [];
                  return planOutputs.some(o => o.status === 'ready' || o.status === 'failed');
                });
                
                // Recovery mode - auto_process failed but clips still analyzing
                if (isRecoveryInProgress && hasAnalyzingClips) return { stage: 1, label: 'Recovering analysis...', isRecovery: true };
                if (hasAnalyzingClips) return { stage: 1, label: 'Analyzing clips...', isRecovery: false };
                if (hasActivePlanning || (allClipsAnalyzed && !plansGenerated)) return { stage: 2, label: 'Generating plans...', isRecovery: false };
                // Stage 3: rendering in progress OR plans exist but not all have terminal outputs yet
                if (hasRenderingOutputs || (plansGenerated && !allPlansHaveTerminalOutput)) return { stage: 3, label: 'Rendering videos...', isRecovery: false };
                return { stage: 0, label: 'Processing...', isRecovery: false };
              };
              
              // Handle button click - different behavior based on state
              const handleClick = () => {
                if (isCountingDown) {
                  cancelCountdownAutoProcess();
                } else if (isAutoProcessing) {
                  // Cancel the auto-process job and all running stages
                  const cancelAutoProcess = async () => {
                    try {
                      // Cancel the auto-process job in database
                      if (autoProcessJob?.id) {
                        await supabase
                          .from('jobs')
                          .update({ status: 'cancelled', error: 'Cancelled by user', updated_at: new Date().toISOString() })
                          .eq('id', autoProcessJob.id);
                      }
                      // Also cancel any running stage jobs
                      await supabase
                        .from('jobs')
                        .update({ status: 'cancelled', error: 'Cancelled by user', updated_at: new Date().toISOString() })
                        .eq('project_id', id)
                        .in('type', ['stage1', 'stage2'])
                        .in('status', ['pending', 'running']);
                      // Reset analyzing clips
                      await supabase
                        .from('clips')
                        .update({ status: 'uploaded' })
                        .eq('project_id', id)
                        .eq('status', 'analyzing');
                      
                      // Cancel rendering outputs AND render_queue entries
                      const planIds = editPlans?.map(p => p.id) || [];
                      if (planIds.length > 0) {
                        // First get output IDs for queue cancellation
                        const { data: outputsToCancel } = await supabase
                          .from('outputs')
                          .select('id')
                          .in('edit_plan_id', planIds)
                          .in('status', ['pending', 'rendering', 'queued']);
                        
                        const outputIds = outputsToCancel?.map(o => o.id) || [];
                        
                        // Cancel outputs (including queued which are stuck)
                        // CRITICAL: Set BOTH status AND cancelled_at for cancel-before-success enforcement
                        await supabase
                          .from('outputs')
                          .update({ status: 'cancelled', cancelled_at: new Date().toISOString() })
                          .in('edit_plan_id', planIds)
                          .in('status', ['pending', 'rendering', 'queued']);
                        
                        // CRITICAL: Also cancel render_queue entries directly
                        // This prevents queue-processor from submitting new jobs
                        if (outputIds.length > 0) {
                          await supabase
                            .from('render_queue')
                            .update({ 
                              status: 'failed', 
                              last_error: 'Cancelled by user',
                              completed_at: new Date().toISOString()
                            })
                            .in('output_id', outputIds)
                            .in('status', ['pending', 'claimed', 'processing']);
                        }
                        
                        // Also cancel any queue entries for this project that are still pending
                        await supabase
                          .from('render_queue')
                          .update({ 
                            status: 'failed', 
                            last_error: 'Cancelled by user',
                            completed_at: new Date().toISOString()
                          })
                          .eq('project_id', id)
                          .in('status', ['pending', 'claimed']);
                      }
                      
                      toast({ title: 'Processing Stopped', description: 'Auto process has been cancelled.' });
                      
                      // Refresh all data
                      queryClient.invalidateQueries({ queryKey: ['auto-process-job', id] });
                      queryClient.invalidateQueries({ queryKey: ['stage1-jobs', id] });
                      queryClient.invalidateQueries({ queryKey: ['stage2-jobs', id] });
                      queryClient.invalidateQueries({ queryKey: ['clips', id] });
                      queryClient.invalidateQueries({ queryKey: ['outputs', id] });
                    } catch (error) {
                      console.error('Failed to cancel auto-process:', error);
                      toast({ title: 'Error', description: 'Failed to cancel processing', variant: 'destructive' });
                    }
                  };
                  cancelAutoProcess();
                } else if (!isButtonDisabled) {
                  // Check if this is a "re-process" scenario (all clips analyzed OR has existing plans OR has completed outputs)
                  const allClipsAnalyzed = clips && clips.length > 0 && clips.every(c => c.status === 'analyzed');
                  const hasExistingPlans = editPlans && editPlans.length > 0;
                  const hasCompletedOutputs = outputs?.some(o => o.status === 'ready');
                  
                  // Show stage selection dialog if project has been processed before
                  if (allClipsAnalyzed || hasExistingPlans || hasCompletedOutputs) {
                    // Reset to stage 1 by default, update based on what's available
                    setSelectedStartStage(1);
                    setStageSelectDialogOpen(true);
                  } else {
                    // First time: start from Stage 1 directly
                    startCountdownAutoProcess(() => handleAutoProcess());
                  }
                }
              };
              
              const currentStage = getCurrentStage();
              
              return (
                <button
                  onClick={handleClick}
                  disabled={isButtonDisabled && !isCountingDown && !isAutoProcessing}
                  className={`relative overflow-hidden w-full py-3.5 px-6 rounded-xl transition-all duration-300 flex items-center justify-center gap-3 font-semibold text-sm tracking-wide ${
                    isCountingDown 
                      ? 'bg-amber-500 text-white hover:bg-amber-600 shadow-md' 
                      : isAutoProcessing 
                        ? 'bg-destructive/90 text-destructive-foreground hover:bg-destructive shadow-md' 
                        : isButtonDisabled 
                          ? 'bg-muted/40 text-muted-foreground cursor-not-allowed opacity-50' 
                          : 'gradient-vibrant animate-gradient text-white shadow-glow hover:shadow-glow-lg hover:scale-[1.01] active:scale-[0.99] btn-glow'
                  }`}
                >
                  {isCountingDown ? (
                    <>
                      <div className="flex items-center gap-2">
                        <div className="h-6 w-6 rounded-full border-2 border-white/30 flex items-center justify-center">
                          <span className="text-sm font-bold tabular-nums">{countdownAutoProcess}</span>
                        </div>
                        <span>Starting auto process...</span>
                      </div>
                      <span className="text-xs opacity-80">(tap to cancel)</span>
                    </>
                  ) : isAutoProcessing ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" />
                      <span>{currentStage.isRecovery ? 'Recovering...' : 'Stop Processing'}</span>
                      <span className="text-xs opacity-80 ml-1">• {currentStage.label}</span>
                    </>
                  ) : (
                    <>
                      <Zap className="h-4 w-4" />
                      <span>Auto Process All Stages</span>
                    </>
                  )}
                </button>
              );
            })()}
            {/* Stage 1: Analyze Clips */}
            {(() => {
              // Use actual job status for accurate stage-by-stage progress
              // Support parallel jobs - check if ANY job is active
              const hasAnalyzingClips = clips?.some(c => c.status === 'analyzing');
              const analyzingClipsCount = clips?.filter(c => c.status === 'analyzing').length || 0;
              const hasActiveJobs = activeStage1Jobs.length > 0;
              const isActiveIndependent = hasActiveJobs || analyzing || hasAnalyzingClips;
              
              // During auto-processing, show running status based on clip states
              const isActiveInAutoProcess = isAutoProcessing && hasAnalyzingClips;
              const isActive = isActiveIndependent || isActiveInAutoProcess;
              
              // Stage 1 is complete ONLY when ALL clips are successfully analyzed (no errors)
              const allClipsSuccessfullyAnalyzed = clips && clips.length > 0 && clips.every(c => c.status === 'analyzed');
              const analyzedCount = clips?.filter(c => c.status === 'analyzed').length || 0;
              const hasAnyAnalyzed = clips?.some(c => c.status === 'analyzed');
              const hasAnyErrors = clips?.some(c => c.status === 'error');
              const errorCount = clips?.filter(c => c.status === 'error').length || 0;
              const isComplete = allClipsSuccessfullyAnalyzed && hasAnyAnalyzed && !hasAnyErrors;
              
              // Show as failed if any clips have errors OR if the job failed
              const isFailed = stage1Job?.status === 'failed' || hasAnyErrors;
              // Allow starting new analysis even while one is running (parallel support)
              const hasUnanalyzedClips = clips?.some(c => c.status === 'uploaded' || c.status === 'error');
              
              // Detect stuck clips - uses heartbeat-aware detection for Reaper compatibility
              const stuckClipsCount = clips?.filter(c => {
                return isClipTrulyStuck(c, hasActiveJobs || analyzing, analyzing, isAutoProcessing);
              }).length || 0;
              const hasStuckClips = stuckClipsCount > 0;
              
              // During auto-processing, buttons are always disabled (control via Auto Process button only)
              const isDisabledDuringAutoProcess = isAutoProcessing;
              const isDisabled = isDisabledDuringAutoProcess || !clips || clips.length === 0 || (!hasUnanalyzedClips && isActive);
              
              // Countdown state for Stage 1 - not applicable during auto-processing
              const isCountingDown = countdownStage1 !== null && !isAutoProcessing;
              
              // Generate detailed status message
              const totalClips = clips?.length || 0;
              const getStatusMessage = () => {
                if (isCountingDown) return `Starting in ${countdownStage1}...`;
                if (hasStuckClips && !isAutoProcessing) return `${stuckClipsCount} clip${stuckClipsCount !== 1 ? 's' : ''} stuck - click Reset`;
                if (isActive) {
                  const parts = [];
                  // Show "Recovering" prefix when in recovery mode (job failed but clips still analyzing)
                  if (isRecoveryInProgress) {
                    parts.push('Recovering');
                  }
                  if (analyzingClipsCount > 0) parts.push(`${analyzingClipsCount} analyzing`);
                  if (analyzedCount > 0) parts.push(`${analyzedCount} done`);
                  return parts.length > 0 ? parts.join(', ') : 'Processing with AI...';
                }
                if (isComplete) return `${analyzedCount} of ${totalClips} analyzed`;
                if (hasAnyErrors) return `${analyzedCount} done, ${errorCount} failed`;
                if (isFailed) return stage2Job?.error || 'Analysis failed';
                return 'Extract scenes & metadata';
              };
              
              return (
                <div className={`p-3.5 rounded-xl border transition-colors ${
                  isCountingDown ? 'bg-amber-500/10 border-amber-500/30' :
                  hasStuckClips && !isAutoProcessing ? 'bg-destructive/5 border-destructive/30' :
                  isActive ? 'bg-primary/5 border-primary/30' :
                  isComplete ? 'bg-success/5 border-success/30' :
                  isFailed ? 'bg-destructive/5 border-destructive/30' :
                  'bg-secondary/40 border-border/30'
                }`}>
                  <div className="flex items-center gap-3">
                    {/* Step Number / Status Icon */}
                    <div className={`h-9 w-9 rounded-lg flex items-center justify-center flex-shrink-0 font-bold text-sm ${
                      isCountingDown ? 'bg-amber-500 text-white' :
                      hasStuckClips && !isAutoProcessing ? 'bg-destructive text-destructive-foreground' :
                      isActive ? 'bg-primary text-primary-foreground' :
                      isComplete ? 'bg-success text-success-foreground' :
                      isFailed ? 'bg-destructive text-destructive-foreground' :
                      (clips && clips.length > 0) ? 'bg-muted text-muted-foreground' : 'bg-muted/50 text-muted-foreground/50'
                    }`}>
                      {isCountingDown ? (
                        <span className="text-base font-bold tabular-nums">{countdownStage1}</span>
                      ) : hasStuckClips && !isAutoProcessing ? (
                        <AlertCircle className="h-4 w-4" />
                      ) : isActive ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : isComplete ? (
                        <CheckCircle2 className="h-4 w-4" />
                      ) : isFailed ? (
                        <AlertCircle className="h-4 w-4" />
                      ) : (
                        '1'
                      )}
                    </div>
                    
                    {/* Stage Info */}
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-semibold">Analyze Clips</p>
                      <p className={`text-xs truncate ${isCountingDown ? 'text-amber-600 dark:text-amber-400 font-medium' : 'text-muted-foreground'}`}>
                        {getStatusMessage()}
                      </p>
                    </div>
                    
                    {/* Single Dynamic Action Button */}
                    <div className="flex items-center">
                      {hasStuckClips && !isAutoProcessing ? (
                        <Button
                          onClick={handleResetStuckClips}
                          size="sm"
                          variant="destructive"
                          className="h-9 min-w-[90px] flex-shrink-0"
                        >
                          <RefreshCw className="h-4 w-4" />
                          <span className="ml-1.5">Reset</span>
                        </Button>
                      ) : isAutoProcessing ? (
                        // During auto-processing: show status only, no stop button
                        <Button
                          disabled
                          size="sm"
                          variant={isActive ? "secondary" : isComplete ? "outline" : "secondary"}
                          className={`h-9 min-w-[112px] px-3.5 flex-shrink-0 opacity-60 cursor-not-allowed ${isComplete ? 'border-muted-foreground/30' : ''}`}
                        >
                          {isActive ? (
                            <>
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              <span>Running...</span>
                            </>
                          ) : isComplete ? (
                            <>
                              <CheckCircle2 className="h-3.5 w-3.5" />
                              <span>Done</span>
                            </>
                          ) : (
                            <>
                              <span className="text-muted-foreground">Waiting...</span>
                            </>
                          )}
                        </Button>
                      ) : (
                        <Button
                          onClick={() => {
                            if (isCountingDown) {
                              cancelCountdownStage1();
                            } else if (isActive) {
                              handleCancelStage1();
                            } else {
                              startCountdownStage1(handleAnalyze);
                            }
                          }}
                          disabled={isDisabled && !isCountingDown && !isActive}
                          size="sm"
                          variant={isCountingDown || isActive ? "destructive" : isComplete ? "outline" : "default"}
                          className={`h-9 min-w-[112px] px-3.5 flex-shrink-0 ${isComplete && !isCountingDown && !isActive ? 'border-muted-foreground/30' : ''}`}
                        >
                          {isCountingDown ? (
                            <>
                              <X className="h-3.5 w-3.5" />
                              <span>Stop ({countdownStage1})</span>
                            </>
                          ) : isActive ? (
                            <>
                              {cancellingStage1 ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              ) : (
                                <X className="h-3.5 w-3.5" />
                              )}
                              <span>Stop</span>
                            </>
                          ) : isComplete ? (
                            <>
                              <RefreshCw className="h-3.5 w-3.5" />
                              <span>Redo</span>
                            </>
                          ) : (
                            <>
                              <Play className="h-3.5 w-3.5 fill-current" />
                              <span>Analyze</span>
                            </>
                          )}
                        </Button>
                      )}
                    </div>
                  </div>
                </div>
              );
            })()}
            
            {/* Stage 2: Generate Plans */}
            {(() => {
              // Support parallel plan generation - check ALL active jobs
              const hasActiveJobs = activeStage2Jobs.length > 0;
              const isActiveIndependent = hasActiveJobs || generatingPlans;
              
              // During auto-processing, show running when Stage 1 is complete and we're generating
              const allClipsAnalyzed = clips && clips.length > 0 && clips.every(c => c.status === 'analyzed');
              const hasNoPlansYet = !editPlans || editPlans.length === 0;
              const isActiveInAutoProcess = isAutoProcessing && allClipsAnalyzed && (hasActiveJobs || hasNoPlansYet);
              const isActive = isActiveIndependent || isActiveInAutoProcess;
              
              const isComplete = (editPlans && editPlans.length > 0);
              const isFailed = stage2Job?.status === 'failed' && !isComplete;
              const hasAnalyzedClips = clips && clips.some(c => c.status === 'analyzed');
              
              // Count total plans across all batches
              const totalPlansCount = allEditPlans?.length || 0;
              const latestBatchCount = editPlans?.length || 0;
              
              // During auto-processing, buttons are always disabled (control via Auto Process button only)
              const isDisabledDuringAutoProcess = isAutoProcessing;
              const isDisabled = isDisabledDuringAutoProcess || !hasAnalyzedClips;
              
              // Countdown state for Stage 2 - not applicable during auto-processing
              const isCountingDown = countdownStage2 !== null && !isAutoProcessing;
              
              // Generate detailed status message
              const getStatusMessage = () => {
                if (isCountingDown) return `Starting in ${countdownStage2}...`;
                if (isActive) {
                  const parts = [];
                  if (activeStage2Jobs.length > 0) parts.push(`${activeStage2Jobs.length} batch${activeStage2Jobs.length !== 1 ? 'es' : ''} generating`);
                  if (latestBatchCount > 0) parts.push(`${totalPlansCount} total plans`);
                  return parts.length > 0 ? parts.join(' • ') : 'Creating edit plans...';
                }
                if (isComplete) {
                  if (totalPlansCount > latestBatchCount) {
                    return `${latestBatchCount} new, ${totalPlansCount} total`;
                  }
                  return `${latestBatchCount} variant${latestBatchCount !== 1 ? 's' : ''} ready`;
                }
                if (isFailed) return stage2Job?.error || 'Generation failed';
                if (isAutoProcessing && !allClipsAnalyzed) return 'Waiting for analysis...';
                return 'Create video edit plans';
              };
              
              return (
                <div className={`p-3.5 rounded-xl border transition-colors ${
                  isCountingDown ? 'bg-amber-500/10 border-amber-500/30' :
                  isActive ? 'bg-primary/5 border-primary/30' :
                  isComplete ? 'bg-success/5 border-success/30' :
                  isFailed ? 'bg-destructive/5 border-destructive/30' :
                  'bg-secondary/40 border-border/30'
                }`}>
                  <div className="flex items-center gap-3">
                    {/* Step Number / Status Icon */}
                    <div className={`h-9 w-9 rounded-lg flex items-center justify-center flex-shrink-0 font-bold text-sm ${
                      isCountingDown ? 'bg-amber-500 text-white' :
                      isActive ? 'bg-primary text-primary-foreground' :
                      isComplete ? 'bg-success text-success-foreground' :
                      isFailed ? 'bg-destructive text-destructive-foreground' :
                      hasAnalyzedClips ? 'bg-muted text-muted-foreground' : 'bg-muted/50 text-muted-foreground/50'
                    }`}>
                      {isCountingDown ? (
                        <span className="text-base font-bold tabular-nums">{countdownStage2}</span>
                      ) : isActive ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : isComplete ? (
                        <CheckCircle2 className="h-4 w-4" />
                      ) : isFailed ? (
                        <AlertCircle className="h-4 w-4" />
                      ) : (
                        '2'
                      )}
                    </div>
                    
                    {/* Stage Info */}
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-semibold">Generate Plans</p>
                      <p className={`text-xs truncate ${isCountingDown ? 'text-amber-600 dark:text-amber-400 font-medium' : 'text-muted-foreground'}`}>
                        {getStatusMessage()}
                      </p>
                    </div>
                    
                    {/* Single Dynamic Action Button */}
                    <div className="flex items-center">
                      {isAutoProcessing ? (
                        // During auto-processing: show status only, no stop button
                        <Button
                          disabled
                          size="sm"
                          variant={isActive ? "secondary" : isComplete ? "outline" : "secondary"}
                          className={`h-9 min-w-[112px] px-3.5 flex-shrink-0 opacity-60 cursor-not-allowed ${isComplete ? 'border-muted-foreground/30' : ''}`}
                        >
                          {isActive ? (
                            <>
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              <span>Running...</span>
                            </>
                          ) : isComplete ? (
                            <>
                              <CheckCircle2 className="h-3.5 w-3.5" />
                              <span>Done</span>
                            </>
                          ) : (
                            <>
                              <span className="text-muted-foreground">Waiting...</span>
                            </>
                          )}
                        </Button>
                      ) : (
                        <Button
                          onClick={() => {
                            if (isCountingDown) {
                              cancelCountdownStage2();
                            } else if (isActive) {
                              handleCancelStage2();
                            } else if (isComplete) {
                              setRedoChoiceDialogOpen(true);
                            } else {
                              startCountdownStage2(handleGeneratePlans);
                            }
                          }}
                          disabled={isDisabled && !isCountingDown && !isActive}
                          size="sm"
                          variant={isCountingDown || isActive ? "destructive" : isComplete ? "outline" : "default"}
                          className={`h-9 min-w-[112px] px-3.5 flex-shrink-0 ${isComplete && !isCountingDown && !isActive ? 'border-muted-foreground/30' : ''}`}
                        >
                          {isCountingDown ? (
                            <>
                              <X className="h-3.5 w-3.5" />
                              <span>Stop ({countdownStage2})</span>
                            </>
                          ) : isActive ? (
                            <>
                              {cancellingStage2 ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              ) : (
                                <X className="h-3.5 w-3.5" />
                              )}
                              <span>Stop</span>
                            </>
                          ) : isComplete ? (
                            <>
                              <RefreshCw className="h-3.5 w-3.5" />
                              <span>Redo</span>
                            </>
                          ) : (
                            <>
                              <Play className="h-3.5 w-3.5 fill-current" />
                              <span>Generate</span>
                            </>
                          )}
                        </Button>
                      )}
                    </div>
                  </div>
                </div>
              );
            })()}
            
            {/* Coherence Warning Banner - shows when Stage 2 job has a coherence mismatch */}
            {stage2Job?.coherence_result && (
              <CoherenceWarningBanner 
                coherenceResult={stage2Job.coherence_result as unknown as CoherenceResult}
                className="mx-1"
              />
            )}
            
            {/* Stage 3: Render Videos */}
            {(() => {
              const hasPlans = editPlans && editPlans.length > 0;
              // Count rendering states across ALL outputs
              const pendingOutputs = outputs?.filter(o => o.status === 'pending') || [];
              const renderingOutputs = outputs?.filter(o => o.status === 'rendering') || [];
              const readyOutputs = outputs?.filter(o => o.status === 'ready') || [];
              const failedOutputs = outputs?.filter(o => o.status === 'failed') || [];
              const cancelledOutputs = outputs?.filter(o => o.status === 'cancelled') || [];
              const queuedOutputs = outputs?.filter(o => o.status === 'queued') || [];
              
              // Use stable rendering state
              // Only consider outputs as "rendering" if there's an active job or output is recent
              // Use updated_at (compositor heartbeat) with 30min threshold for long renders
              const hasActiveJob = autoProcessJobActive || renderingAll || renderingPlanIds.size > 0;
              const hasRenderingOutputs = (pendingOutputs.length > 0 || renderingOutputs.length > 0) && (
                hasActiveJob || 
                [...pendingOutputs, ...renderingOutputs].some(o => {
                  const lastActivity = new Date((o as { updated_at?: string }).updated_at || o.created_at).getTime();
                  return (Date.now() - lastActivity) < 30 * 60 * 1000; // 30 minutes
                })
              );
              const isRenderingIndependent = renderingPlanIds.size > 0 || renderingAll || hasRenderingOutputs;
              
              // During auto-processing, show Stage 3 as "Running" when:
              // 1. All clips analyzed AND Stage 2 job is complete (not just plans appearing)
              // 2. AND either:
              //    a) Auto-process job is still running (Stage 3 is executing or about to)
              //    b) There are outputs in pending/rendering state
              //    c) Not all plans have terminal outputs yet (rendering hasn't finished)
              const allClipsAnalyzed = clips && clips.length > 0 && clips.every(c => c.status === 'analyzed');
              // Stage 2 is complete when there are no active Stage 2 jobs AND plans exist
              const stage2Complete = editPlans && editPlans.length > 0 && activeStage2Jobs.length === 0;
              const autoProcessStillRunning = autoProcessJob?.status === 'running' || autoProcessJob?.status === 'pending';
              
              // Stage 3 is "active" during auto-processing when Stage 1 & 2 are done
              // This covers the timing gap before outputs appear in the database
              // BUT: if forcedComplete, renders are done regardless of job status
              const isRenderingInAutoProcess = isAutoProcessingEffective && allClipsAnalyzed && stage2Complete && (
                hasRenderingOutputs || 
                autoProcessStillRunning || 
                !allEditPlansHaveTerminalOutput
              ) && !forcedComplete;
              const isRendering = (isRenderingIndependent || isRenderingInAutoProcess) && !forcedComplete;
              
              // Check completion status - a plan is "complete" if it has either a ready OR failed output
              // (failed outputs are terminal states that shouldn't block completion)
              const allCurrentPlansHaveTerminalOutput = hasPlans && !isRendering && editPlans.every(plan => {
                const planOutputs = getOutputsForPlan(plan.id);
                return planOutputs.some(o => o.status === 'ready' || o.status === 'failed');
              });
              
              // During auto-processing, buttons are always disabled (control via Auto Process button only)
              // BUT: if forcedComplete, unlock buttons since processing is done
              const isDisabledDuringAutoProcess = isAutoProcessingEffective && !forcedComplete;
              const isDisabled = isDisabledDuringAutoProcess || !hasPlans;
              
              // Countdown state for Stage 3 - not applicable during auto-processing
              const isCountingDown = countdownStage3 !== null && !isAutoProcessing;
              
              // Generate detailed status message
              const totalOutputs = outputs?.length || 0;
              const latestBatchOutputs = editPlans?.reduce((count, plan) => {
                return count + getOutputsForPlan(plan.id).length;
              }, 0) || 0;
              const getStatusMessage = () => {
                if (isCountingDown) return `Starting in ${countdownStage3}...`;
                if (isRendering) {
                  const parts = [];
                  if (pendingOutputs.length + renderingOutputs.length > 0) parts.push(`${pendingOutputs.length + renderingOutputs.length} rendering`);
                  if (readyOutputs.length > 0) parts.push(`${readyOutputs.length} ready`);
                  return parts.length > 0 ? parts.join(', ') : 'Rendering in progress...';
                }
                // Build comprehensive status showing all terminal states
                const parts: string[] = [];
                if (readyOutputs.length > 0) parts.push(`${readyOutputs.length} ready`);
                if (failedOutputs.length > 0) parts.push(`${failedOutputs.length} failed`);
                if (cancelledOutputs.length > 0) parts.push(`${cancelledOutputs.length} stopped`);
                if (queuedOutputs.length > 0) parts.push(`${queuedOutputs.length} pending`);
                
                if (parts.length > 0) return parts.join(', ');
                if (isAutoProcessing && !stage2Complete) return 'Waiting for plans...';
                return 'Export final videos';
              };
              
              // Calculate retryable outputs count for button label
              const retryableCount = failedOutputs.length + cancelledOutputs.length + queuedOutputs.length;
              
              // Determine visual state: use "complete" styling if all plans have terminal output
              // but show warning styling ONLY if CURRENT generation has failures
              // Get failed outputs only from current generation (latest batch of plans)
              const currentGenerationFailedOutputs = editPlans?.reduce((failed, plan) => {
                const planOutputs = getOutputsForPlan(plan.id);
                return failed + planOutputs.filter(o => o.status === 'failed').length;
              }, 0) || 0;
              const hasCurrentGenerationFailures = currentGenerationFailedOutputs > 0;
              const isComplete = allCurrentPlansHaveTerminalOutput || forcedComplete;
              
              return (
                <div className={`p-3.5 rounded-xl border transition-colors ${
                  isCountingDown ? 'bg-amber-500/10 border-amber-500/30' :
                  isRendering ? 'bg-primary/5 border-primary/30' :
                  isComplete && hasCurrentGenerationFailures ? 'bg-amber-500/5 border-amber-500/30' :
                  isComplete ? 'bg-success/5 border-success/30' :
                  'bg-secondary/40 border-border/30'
                }`}>
                  <div className="flex items-center gap-3">
                    {/* Step Number / Status Icon */}
                    <div className={`h-9 w-9 rounded-lg flex items-center justify-center flex-shrink-0 font-bold text-sm ${
                      isCountingDown ? 'bg-amber-500 text-white' :
                      isRendering ? 'bg-primary text-primary-foreground' :
                      isComplete && hasCurrentGenerationFailures ? 'bg-amber-500 text-white' :
                      isComplete ? 'bg-success text-success-foreground' :
                      hasPlans ? 'bg-muted text-muted-foreground' : 'bg-muted/50 text-muted-foreground/50'
                    }`}>
                      {isCountingDown ? (
                        <span className="text-base font-bold tabular-nums">{countdownStage3}</span>
                      ) : isRendering ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : isComplete && hasCurrentGenerationFailures ? (
                        <AlertCircle className="h-4 w-4" />
                      ) : isComplete ? (
                        <CheckCircle2 className="h-4 w-4" />
                      ) : (
                        '3'
                      )}
                    </div>
                    
                    {/* Stage Info */}
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-semibold">Render Videos</p>
                      <p className={`text-xs truncate ${isCountingDown ? 'text-amber-600 dark:text-amber-400 font-medium' : 'text-muted-foreground'}`}>
                        {getStatusMessage()}
                      </p>
                    </div>
                    
                    {/* Single Dynamic Action Button */}
                    <div className="flex items-center">
                      {isAutoProcessing ? (
                        // During auto-processing: show status only, no stop button
                        // CRITICAL: Check if Stage 2 is ACTIVELY running (jobs pending/running)
                        // Not just whether old plans exist - this catches the timing when new plans are being generated
                        (() => {
                          // Stage 2 is actively generating if there are pending/running Stage 2 jobs
                          const stage2StillRunning = activeStage2Jobs.length > 0;
                          // Also consider "waiting" if all clips are analyzed but no Stage 2 job started yet
                          // (brief moment between Stage 1 complete and Stage 2 starting)
                          const waitingForStage2ToStart = allClipsAnalyzed && autoProcessStillRunning && !stage2StillRunning && !isRendering;
                          const shouldShowWaiting = stage2StillRunning || waitingForStage2ToStart || (!isRendering && !isComplete);
                          
                          return (
                            <Button
                              disabled
                              size="sm"
                              variant={isRendering ? "secondary" : (!shouldShowWaiting && isComplete) ? "outline" : "secondary"}
                              className={`h-9 min-w-[112px] px-3.5 flex-shrink-0 opacity-60 cursor-not-allowed ${(!shouldShowWaiting && isComplete) ? 'border-muted-foreground/30' : ''}`}
                            >
                              {isRendering ? (
                                <>
                                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                  <span>Running...</span>
                                </>
                              ) : shouldShowWaiting ? (
                                <>
                                  <span className="text-muted-foreground">Waiting...</span>
                                </>
                              ) : isComplete ? (
                                <>
                                  <CheckCircle2 className="h-3.5 w-3.5" />
                                  <span>Done</span>
                                </>
                              ) : (
                                <>
                                  <span className="text-muted-foreground">Waiting...</span>
                                </>
                              )}
                            </Button>
                          );
                        })()
                      ) : (
                        <Button
                          onClick={() => {
                            if (isCountingDown) {
                              cancelCountdownStage3();
                            } else if (isComplete && editPlans && editPlans.length > 1) {
                              setRerenderDialogOpen(true);
                            } else if (!isRendering) {
                              startCountdownStage3(handleRenderAllPlans);
                            }
                            // When isRendering (after countdown), button is disabled - no action
                          }}
                          disabled={(isDisabled && !isCountingDown) || isRendering}
                          size="sm"
                          variant={isCountingDown ? "destructive" : isRendering ? "secondary" : isComplete ? "outline" : "default"}
                          className={`h-9 min-w-[112px] px-3.5 flex-shrink-0 ${isComplete && !isCountingDown && !isRendering ? 'border-muted-foreground/30' : ''} ${isRendering ? 'opacity-60 cursor-not-allowed' : ''}`}
                        >
                          {isCountingDown ? (
                            <>
                              <X className="h-3.5 w-3.5" />
                              <span>Stop ({countdownStage3})</span>
                            </>
                          ) : isRendering ? (
                            <>
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              <span>Rendering...</span>
                            </>
                          ) : isComplete ? (
                            retryableCount > 0 ? (
                              <>
                                <RefreshCw className="h-3.5 w-3.5" />
                                <span>Retry {retryableCount}</span>
                              </>
                            ) : (
                              <>
                                <RefreshCw className="h-3.5 w-3.5" />
                                <span>Redo</span>
                              </>
                            )
                          ) : (
                            <>
                              <Play className="h-3.5 w-3.5 fill-current" />
                              <span>Render</span>
                            </>
                          )}
                        </Button>
                      )}
                    </div>
                  </div>
                </div>
              );
            })()}
          </div>
        </section>

        {/* =============================================
         * VIDEOS SECTION - Redesigned with Version Grouping
         * - Groups outputs by render session/version
         * - Latest version prominent, history collapsible
         * - Mobile-first, intuitive navigation
         * ============================================= */}
        {(() => {
          // Merge real outputs with optimistic outputs
          const realOutputs = outputs || [];
          const mergedOutputs = [
            ...realOutputs,
            ...optimisticOutputs.filter(opt => 
              !realOutputs.some(real => real.edit_plan_id === opt.edit_plan_id)
            )
          ];
          const allOutputs = mergedOutputs;
          const readyOutputs = realOutputs.filter(o => o.status === 'ready');
          const selectedOutput = realOutputs.find(o => o.id === selectedOutputId);
          const hasPlans = editPlans && editPlans.length > 0;
          const hasAnalyzedClips = clips && clips.some(c => c.status === 'analyzed');
          
          // Helper functions
          const getVariantLabel = (editPlanId: string) => {
            const plan = allEditPlans?.find(p => p.id === editPlanId);
            return plan?.variant_label || 'Video';
          };
          
          // Extract short version from variant_label like "v1 • 2025-01-15 14:30"
          const getShortVariantName = (variantLabel: string | null | undefined) => {
            if (!variantLabel) return 'Video';
            // Handle new format: "v1 • 2025-01-15 14:30"
            const match = variantLabel.match(/^(v\d+)/);
            if (match) return match[1].toUpperCase();
            // Handle old format: "variant_1"
            const oldMatch = variantLabel.match(/variant_(\d+)/);
            if (oldMatch) return `V${oldMatch[1]}`;
            return 'Video';
          };
          
          const formatDate = (dateString: string) => {
            const date = new Date(dateString);
            return date.toLocaleDateString('en-US', { 
              month: 'short', 
              day: 'numeric',
              hour: 'numeric',
              minute: '2-digit'
            });
          };
          
          const formatShortDate = (dateString: string) => {
            const date = new Date(dateString);
            return date.toLocaleDateString('en-US', { 
              month: 'short', 
              day: 'numeric'
            });
          };
          
          const formatTimeOnly = (dateString: string) => {
            const date = new Date(dateString);
            return date.toLocaleTimeString('en-US', { 
              hour: 'numeric',
              minute: '2-digit'
            });
          };
          
          const getVideoName = (_output: typeof allOutputs[0], indexInGroup: number) => {
            // Simple, predictable naming based on position within the generation
            const letter = String.fromCharCode(65 + (indexInGroup % 26)); // A, B, C...
            return `Video ${letter}`;
          };
          
          const getDownloadFilename = (_output: typeof allOutputs[0], indexInGroup: number) => {
            const projectSlug = project?.name
              ?.replace(/[^a-zA-Z0-9\s]/g, '')
              .trim()
              .replace(/\s+/g, '-')
              || 'Video';
            const letter = String.fromCharCode(65 + (indexInGroup % 26));
            return `${projectSlug}-Video-${letter}.mp4`;
          };

          // Group edit plans into "generations" using their created_at timestamps (2 min window)
          const groupPlansByVersion = (plans: typeof allEditPlans) => {
            if (!plans || plans.length === 0) return [] as { version: number; timestamp: string; planIds: string[] }[];
            
            const sortedPlans = [...plans].sort((a, b) =>
              new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
            );
            const BATCH_WINDOW_MS = 2 * 60 * 1000; // 2 minutes
            const groups: { version: number; timestamp: string; planIds: string[] }[] = [];
            let currentGroup: typeof sortedPlans = [];
            let currentGroupTime: Date | null = null;
            
            sortedPlans.forEach((plan) => {
              const planTime = new Date(plan.created_at);
              if (!currentGroupTime || Math.abs(planTime.getTime() - currentGroupTime.getTime()) > BATCH_WINDOW_MS) {
                // Start new group
                if (currentGroup.length > 0) {
                  groups.push({
                    version: groups.length + 1,
                    timestamp: currentGroup[0].created_at,
                    planIds: currentGroup.map(p => p.id),
                  });
                }
                currentGroup = [plan];
                currentGroupTime = planTime;
              } else {
                currentGroup.push(plan);
              }
            });
            
            // Add last group
            if (currentGroup.length > 0) {
              groups.push({
                version: groups.length + 1,
                timestamp: currentGroup[0].created_at,
                planIds: currentGroup.map(p => p.id),
              });
            }
            
            // Assign version numbers (newest = highest version)
            const totalGroups = groups.length;
            return groups.map((g, idx) => ({
              ...g,
              version: totalGroups - idx,
            }));
          };
          
          // Build version groups for outputs based on render sessions (2 min window).
          // This groups outputs by when they were rendered, showing all re-renders as separate versions.
          const buildVersionGroups = () => {
            if (!allOutputs.length) return [] as { version: number; timestamp: string; outputs: typeof allOutputs }[];
            
            // Sort outputs by created_at descending (newest first)
            const sortedOutputs = [...allOutputs].sort((a, b) =>
              new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
            );
            
            // Group outputs by render session (2 min window)
            const BATCH_WINDOW_MS = 2 * 60 * 1000; // 2 minutes
            const groups: { timestamp: string; outputs: typeof allOutputs }[] = [];
            let currentGroup: typeof allOutputs = [];
            let currentGroupTime: Date | null = null;
            
            sortedOutputs.forEach((output) => {
              const outputTime = new Date(output.created_at);
              if (!currentGroupTime || Math.abs(outputTime.getTime() - currentGroupTime.getTime()) > BATCH_WINDOW_MS) {
                // Start new group
                if (currentGroup.length > 0) {
                  groups.push({
                    timestamp: currentGroup[0].created_at,
                    outputs: [...currentGroup].sort((a, b) => 
                      new Date(a.created_at).getTime() - new Date(b.created_at).getTime()
                    ),
                  });
                }
                currentGroup = [output];
                currentGroupTime = outputTime;
              } else {
                currentGroup.push(output);
              }
            });
            
            // Add last group
            if (currentGroup.length > 0) {
              groups.push({
                timestamp: currentGroup[0].created_at,
                outputs: [...currentGroup].sort((a, b) => 
                  new Date(a.created_at).getTime() - new Date(b.created_at).getTime()
                ),
              });
            }
            
            // Assign version numbers (newest = highest version)
            const totalGroups = groups.length;
            return groups.map((g, idx) => ({
              version: totalGroups - idx,
              timestamp: g.timestamp,
              outputs: g.outputs,
            }));
          };
          
          const allVersionGroups = buildVersionGroups();
          // Only show version groups that have at least one ready video
          // This prevents empty "Latest" tabs when processing is stopped before completion
          const versionGroups = allVersionGroups.filter(group => 
            group.outputs.some(o => o.status === 'ready')
          );
          const hasMultipleVersions = versionGroups.length > 1;
          
          // Find the currently selected version based on selected output
          const getSelectedVersionIndex = () => {
            if (!selectedOutputId) return 0;
            const idx = versionGroups.findIndex(g => g.outputs.some(o => o.id === selectedOutputId));
            return idx >= 0 ? idx : 0;
          };
          const selectedVersionIndex = getSelectedVersionIndex();
          const activeVersionGroup = versionGroups[selectedVersionIndex] || versionGroups[0];

          // Only show section if there are plans or outputs
          if (!hasPlans && allOutputs.length === 0) return null;
          
          return (
            <section className="bg-card rounded-2xl border border-border/40 shadow-card overflow-hidden animate-fade-in" style={{ animationDuration: '0.3s' }}>
              {/* Section Header with Version Tabs */}
              <div className="px-4 py-3 border-b border-border/30">
                <div className="flex items-center justify-between gap-3 mb-3">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <div className="h-8 w-8 rounded-lg bg-gradient-to-br from-primary/20 via-primary/10 to-transparent border border-primary/20 flex items-center justify-center flex-shrink-0 shadow-[0_0_12px_-3px_hsl(var(--primary)/0.3)]">
                      <Video className="h-4 w-4 text-primary" />
                    </div>
                    <div>
                      <h2 className="text-base font-semibold">Videos</h2>
                      <p className="text-xs text-muted-foreground">
                        {readyOutputs.length > 0 
                          ? `${readyOutputs.length} ready${hasMultipleVersions ? ` · ${versionGroups.length} generations` : ''}`
                          : hasPlans 
                          ? `${editPlans.length} plan${editPlans.length > 1 ? 's' : ''} ready`
                          : 'Generate plans first'
                        }
                      </p>
                    </div>
                  </div>
                  
                  {/* Action Buttons */}
                  <div className="flex items-center gap-2">
                    {/* Delete Old Versions Button - Only show if multiple versions exist */}
                    {hasMultipleVersions && (
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => setDeleteVersionsDialogOpen(true)}
                        className="h-8 px-2.5 text-xs text-muted-foreground hover:text-destructive hover:bg-destructive/10 flex-shrink-0"
                        title="Delete old versions"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    )}
                    
                    {/* Resume Rendering Button - Show when plans exist but some have no outputs */}
                    {(() => {
                      const plansWithoutOutputs = editPlans.filter(plan => {
                        const planOutputs = allOutputs.filter(o => o.edit_plan_id === plan.id);
                        return planOutputs.length === 0;
                      });
                      const hasOrphanedPlans = plansWithoutOutputs.length > 0 && !isAutoProcessing && !renderingAll && renderingPlanIds.size === 0;
                      
                      if (!hasOrphanedPlans) return null;
                      
                      return (
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={handleResumeRendering}
                          disabled={renderingAll || renderingPlanIds.size > 0}
                          className="h-8 px-3 text-xs gap-1.5 flex-shrink-0 border-amber-500/50 text-amber-600 dark:text-amber-400 hover:bg-amber-500/10"
                          title={`${plansWithoutOutputs.length} plan(s) have no renders - click to resume`}
                        >
                          <RefreshCw className="h-3.5 w-3.5" />
                          <span className="hidden xs:inline">Resume</span>
                        </Button>
                      );
                    })()}
                    
                    {/* Regenerate Button */}
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        setRegenerateBrief({
                          video_type: project?.video_type || '',
                          target_platform: project?.target_platform || '',
                          target_duration_seconds: project?.target_duration_seconds?.toString() || '',
                          tone: project?.tone || '',
                          call_to_action: project?.call_to_action || '',
                          num_variants: project?.num_variants?.toString() || '1',
                          auto_balance_brightness: (project as { auto_balance_brightness?: boolean })?.auto_balance_brightness ?? true
                        });
                        setCleanupOldVersions(false); // Reset cleanup state
                        setRegenerateDialogOpen(true);
                      }}
                      disabled={generatingPlans || activeStage2Jobs.length > 0 || isAutoProcessing || !hasAnalyzedClips}
                      className="h-8 px-3 text-xs gap-1.5 flex-shrink-0"
                    >
                      <Sparkles className="h-3.5 w-3.5" />
                      <span className="hidden xs:inline">New</span>
                    </Button>
                  </div>
                </div>
                
                {/* Version Tabs - Only show if multiple versions exist */}
                {hasMultipleVersions && (
                  <div className="flex gap-1 overflow-x-auto pb-1 -mb-1 scrollbar-none">
                    {versionGroups.map((group, idx) => {
                      const isActive = idx === selectedVersionIndex;
                      const isLatest = idx === 0;
                      const readyCount = group.outputs.filter(o => o.status === 'ready').length;
                      return (
                        <button
                          key={group.version}
                          onClick={() => {
                            // Select the first ready output in this group
                            const firstReady = group.outputs.find(o => o.status === 'ready');
                            if (firstReady) {
                              const currentVideoEl = videoRefs.current.get(selectedOutputId || '');
                              if (currentVideoEl) currentVideoEl.pause();
                              setSelectedOutputId(firstReady.id);
                              setIsVideoPlaying(false);
                              setShowVideoControls(false);
                            }
                          }}
                          className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium transition-all flex-shrink-0 ${
                            isActive 
                              ? 'bg-primary text-primary-foreground shadow-sm' 
                              : 'bg-muted/50 text-muted-foreground hover:bg-muted hover:text-foreground'
                          }`}
                        >
                          <span>{isLatest ? 'Latest' : formatTimeOnly(group.timestamp)}</span>
                          <span className={`px-1 py-0.5 rounded text-[10px] ${isActive ? 'bg-primary-foreground/20' : 'bg-background/50'}`}>
                            {readyCount}/{group.outputs.length}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
              
              {/* Section Content - Optimized for dozens of videos on all screen sizes */}
              <div className="p-4 sm:p-5">
                
                {/* Two-column layout: Player left, Thumbnails right - aligned tops */}
                <div className="flex flex-col lg:flex-row gap-4 lg:gap-6 lg:items-start">
                  
                  {/* LEFT: Video Player - Fixed width, natural height */}
                  <div className="flex-shrink-0 lg:w-[320px] xl:w-[340px]">
                    <div className="flex justify-center lg:justify-start">
                    {allOutputs.length > 0 ? (
                      (() => {
                        const hasReadySelected = selectedOutput?.status === 'ready' && selectedOutput.rendered_url;
                        const indexInGroup = activeVersionGroup?.outputs.findIndex(o => o.id === selectedOutputId) ?? 0;
                        
                        return (
                          <div className="w-full max-w-[240px] sm:max-w-[280px] lg:max-w-none">
                            <div 
                              className="relative w-full overflow-hidden rounded-2xl bg-black shadow-xl cursor-pointer"
                              style={{ aspectRatio: '9/16' }}
                              onClick={() => {
                                if (hasReadySelected) {
                                  setShowVideoControls(prev => !prev);
                                }
                              }}
                            >
                              {/* Render all ready videos */}
                              {readyOutputs.map((output) => {
                                const isSelected = output.id === selectedOutputId;
                                return (
                                  <video
                                    key={output.id}
                                    ref={(el) => {
                                      if (el) videoRefs.current.set(output.id, el);
                                      else videoRefs.current.delete(output.id);
                                    }}
                                    src={output.rendered_url!}
                                    controls={isSelected && showVideoControls}
                                    playsInline
                                    preload="auto"
                                    className={`absolute inset-0 w-full h-full object-contain transition-opacity duration-150 ${
                                      isSelected ? 'opacity-100 z-10' : 'opacity-0 z-0 pointer-events-none'
                                    }`}
                                    onPlay={() => isSelected && setIsVideoPlaying(true)}
                                    onPause={() => isSelected && setIsVideoPlaying(false)}
                                    onEnded={() => isSelected && setIsVideoPlaying(false)}
                                    onWaiting={() => isSelected && setIsVideoBuffering(true)}
                                    onTimeUpdate={(e) => {
                                      if (isSelected && isVideoBuffering && e.currentTarget.currentTime > 0) {
                                        setIsVideoBuffering(false);
                                      }
                                    }}
                                  />
                                );
                              })}
                              
                              {/* Loading indicator */}
                              {hasReadySelected && isVideoBuffering && (
                                <div className="absolute inset-0 z-20 flex items-center justify-center bg-black/40 backdrop-blur-sm pointer-events-none">
                                  <div className="flex flex-col items-center gap-3">
                                    <div className="relative">
                                      <div className="h-10 w-10 rounded-full border-2 border-primary/30 border-t-primary animate-spin" />
                                      <Sparkles className="absolute inset-0 m-auto h-4 w-4 text-primary animate-pulse" />
                                    </div>
                                    <span className="text-[10px] font-medium text-white/80">Loading</span>
                                  </div>
                                </div>
                              )}
                              
                              {/* Placeholder */}
                              {!hasReadySelected && (
                                <div className="absolute inset-0 flex flex-col items-center justify-center text-center p-4">
                                  <div className="h-10 w-10 rounded-xl bg-muted flex items-center justify-center mb-2">
                                    <Play className="h-4 w-4 text-muted-foreground" />
                                  </div>
                                  <p className="text-xs font-medium mb-0.5 text-white/80">No video selected</p>
                                  <p className="text-[10px] text-white/50">
                                    {readyOutputs.length === 0 ? 'Rendering...' : 'Select from thumbnails'}
                                  </p>
                                </div>
                              )}
                            </div>
                            
                            {/* Video Info + Download */}
                            {hasReadySelected && (
                              <div className="mt-2 flex items-center justify-between">
                                <div>
                                  <p className="text-[11px] font-medium">{getVideoName(selectedOutput!, indexInGroup)}</p>
                                  <p className="text-[9px] text-muted-foreground">{formatDate(selectedOutput!.created_at)}</p>
                                </div>
                                <button
                                  onClick={async () => {
                                    try {
                                      const response = await fetch(selectedOutput!.rendered_url!);
                                      const blob = await response.blob();
                                      const url = window.URL.createObjectURL(blob);
                                      const a = document.createElement('a');
                                      a.href = url;
                                      a.download = getDownloadFilename(selectedOutput!, indexInGroup);
                                      document.body.appendChild(a);
                                      a.click();
                                      document.body.removeChild(a);
                                      window.URL.revokeObjectURL(url);
                                    } catch (err) {
                                      toast({ title: 'Error', description: 'Failed to download video', variant: 'destructive' });
                                    }
                                  }}
                                  className="h-6 w-6 rounded-lg bg-primary/10 hover:bg-primary/20 flex items-center justify-center transition-colors"
                                >
                                  <Download className="h-3 w-3 text-primary" />
                                </button>
                              </div>
                            )}
                          </div>
                        );
                      })()
                    ) : hasPlans ? (
                      (() => {
                        const isRenderingInProgress = renderingPlanIds.size > 0 || renderingAll || optimisticOutputs.length > 0;
                        
                        return (
                          <div 
                            className="w-full max-w-[240px] sm:max-w-[280px] lg:max-w-none rounded-2xl bg-secondary/40 border border-dashed border-border/50 flex flex-col items-center justify-center py-8 px-4 text-center"
                            style={{ aspectRatio: '9/16' }}
                          >
                            {isRenderingInProgress ? (
                              <>
                                <div className="h-8 w-8 rounded-xl bg-primary/10 flex items-center justify-center mb-2">
                                  <Loader2 className="h-3.5 w-3.5 text-primary animate-spin" />
                                </div>
                                <p className="text-[11px] font-medium mb-0.5">Rendering</p>
                                <p className="text-[9px] text-muted-foreground">This may take a few minutes</p>
                              </>
                            ) : (
                              <>
                                <div className="h-8 w-8 rounded-xl bg-muted flex items-center justify-center mb-2">
                                  <Film className="h-3.5 w-3.5 text-muted-foreground" />
                                </div>
                                <p className="text-[11px] font-medium mb-0.5">Ready to render</p>
                                <p className="text-[9px] text-muted-foreground">Render plans below</p>
                              </>
                            )}
                          </div>
                        );
                      })()
                    ) : null}
                    </div>
                  </div>
                  
                  {/* RIGHT: Thumbnail Grid - Scrollable independently */}
                  <div className="flex-1 min-w-0">
                    {/* Mobile: Horizontal scroll strip */}
                    <div className="lg:hidden">
                      {activeVersionGroup && (
                        <div>
                          <div className="flex items-center justify-between mb-2">
                            <span className="px-1.5 py-0.5 rounded bg-success/15 text-success text-[10px] font-medium">
                              {activeVersionGroup.outputs.filter(o => o.status === 'ready').length} ready
                            </span>
                            {activeVersionGroup.outputs.filter(o => o.status === 'ready').length > 1 && (
                              <button
                                onClick={() => handleBatchDownload(selectedVersionIndex, activeVersionGroup.outputs)}
                                disabled={downloadingVersionIndex !== null}
                                className={`flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-medium transition-all ${
                                  downloadingVersionIndex === selectedVersionIndex 
                                    ? 'bg-primary/15 text-primary' 
                                    : 'bg-muted hover:bg-muted/80 text-muted-foreground hover:text-foreground'
                                }`}
                              >
                                {downloadingVersionIndex === selectedVersionIndex ? (
                                  <>
                                    <Loader2 className="h-3 w-3 animate-spin" />
                                    <span>{batchDownloadProgress}%</span>
                                  </>
                                ) : (
                                  <>
                                    <FolderDown className="h-3 w-3" />
                                    <span>All</span>
                                  </>
                                )}
                              </button>
                            )}
                          </div>
                          
                          {/* Horizontal scrolling thumbnail strip for mobile */}
                          <div className="flex gap-2 overflow-x-auto pb-2 scrollbar-hide -mx-3 px-3">
                            {activeVersionGroup.outputs.map((output, index) => {
                              const isSelected = output.id === selectedOutputId;
                              const isReady = output.status === 'ready';
                              const isRendering = output.status === 'rendering' || output.status === 'pending';
                              const videoName = getVideoName(output, index);
                              const shortId = videoName.replace('Video ', '');
                              
                              return (
                                <button
                                  key={output.id}
                                  onClick={() => {
                                    if (!isReady) return;
                                    const videoEl = videoRefs.current.get(output.id);
                                    if (output.id === selectedOutputId) {
                                      if (videoEl) {
                                        if (isVideoPlaying) videoEl.pause();
                                        else videoEl.play();
                                      }
                                    } else {
                                      const currentVideoEl = videoRefs.current.get(selectedOutputId || '');
                                      if (currentVideoEl) currentVideoEl.pause();
                                      setSelectedOutputId(output.id);
                                      setIsVideoPlaying(false);
                                      setShowVideoControls(false);
                                      setIsVideoBuffering(true);
                                      if (videoEl) {
                                        videoEl.currentTime = 0;
                                        videoEl.play();
                                      }
                                    }
                                  }}
                                  disabled={!isReady}
                                  className={`flex-shrink-0 w-[72px] flex flex-col items-center gap-1 p-1.5 rounded-xl transition-all ${
                                    isSelected ? 'bg-primary/10 ring-2 ring-primary ring-inset' : 
                                    isReady ? 'bg-secondary/40 hover:bg-secondary/60' :
                                    'bg-secondary/30 opacity-70'
                                  }`}
                                >
                                  <VideoThumbnail
                                    src={'rendered_url' in output ? (output.rendered_url || '') : ''}
                                    thumbnailUrl={'thumbnail_url' in output ? (output.thumbnail_url as string | null) : null}
                                    status={output.status}
                                    isSelected={isSelected}
                                    className="w-full aspect-[9/16] rounded-lg"
                                  />
                                  <div className="text-center w-full min-h-[24px] flex flex-col justify-center">
                                    <p className="text-[9px] font-semibold leading-tight">{shortId}</p>
                                    <p className={`text-[8px] leading-tight ${isReady ? 'text-success' : isRendering ? 'text-amber-500' : 'text-destructive'}`}>
                                      {output.status === 'pending' ? 'queued' : output.status}
                                    </p>
                                  </div>
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      )}
                    </div>
                    
                    {/* Desktop: Grid with contained scroll - matches video player height */}
                    <div className="hidden lg:block h-full">
                      {activeVersionGroup && (
                        <div className="h-full flex flex-col">
                          <div className="flex items-center justify-between mb-3 flex-shrink-0">
                            <div className="flex items-center gap-2.5">
                              <span className="px-2 py-1 rounded-md bg-success/15 text-success text-[11px] font-semibold">
                                {activeVersionGroup.outputs.filter(o => o.status === 'ready').length} ready
                              </span>
                              {activeVersionGroup.outputs.filter(o => o.status === 'ready').length > 1 && (
                                <button
                                  onClick={() => handleBatchDownload(selectedVersionIndex, activeVersionGroup.outputs)}
                                  disabled={downloadingVersionIndex !== null}
                                  className={`flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11px] font-medium transition-all ${
                                    downloadingVersionIndex === selectedVersionIndex 
                                      ? 'bg-primary/15 text-primary' 
                                      : 'bg-muted hover:bg-muted/80 text-muted-foreground hover:text-foreground'
                                  }`}
                                >
                                  {downloadingVersionIndex === selectedVersionIndex ? (
                                    <>
                                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                      <span>{batchDownloadProgress}%</span>
                                    </>
                                  ) : (
                                    <>
                                      <FolderDown className="h-3.5 w-3.5" />
                                      <span>Download All</span>
                                    </>
                                  )}
                                </button>
                              )}
                            </div>
                            <span className="text-[11px] text-muted-foreground font-medium">{formatDate(activeVersionGroup.timestamp)}</span>
                          </div>
                          
                          {/* Thumbnail grid - scrollable area matching player height */}
                          <div className="flex-1 max-h-[520px] overflow-y-auto pr-2 scrollbar-thin">
                            <div className="grid grid-cols-4 xl:grid-cols-5 2xl:grid-cols-6 gap-2.5">
                              {activeVersionGroup.outputs.map((output, index) => {
                                const isSelected = output.id === selectedOutputId;
                                const isReady = output.status === 'ready';
                                const isRendering = output.status === 'rendering' || output.status === 'pending';
                                const videoName = getVideoName(output, index);
                                const shortId = videoName.replace('Video ', '');
                                
                                return (
                                  <button
                                    key={output.id}
                                    onClick={() => {
                                      if (!isReady) return;
                                      const videoEl = videoRefs.current.get(output.id);
                                      if (output.id === selectedOutputId) {
                                        if (videoEl) {
                                          if (isVideoPlaying) videoEl.pause();
                                          else videoEl.play();
                                        }
                                      } else {
                                        const currentVideoEl = videoRefs.current.get(selectedOutputId || '');
                                        if (currentVideoEl) currentVideoEl.pause();
                                        setSelectedOutputId(output.id);
                                        setIsVideoPlaying(false);
                                        setShowVideoControls(false);
                                        setIsVideoBuffering(true);
                                        if (videoEl) {
                                          videoEl.currentTime = 0;
                                          videoEl.play();
                                        }
                                      }
                                    }}
                                    disabled={!isReady}
                                    className={`flex flex-col items-center gap-1 p-2 rounded-xl transition-all ${
                                      isSelected ? 'bg-primary/15 ring-2 ring-primary ring-inset shadow-md' : 
                                      isReady ? 'bg-secondary/50 hover:bg-secondary/70 hover:shadow-sm' :
                                      'bg-secondary/30 opacity-60'
                                    }`}
                                  >
                                    <VideoThumbnail
                                      src={'rendered_url' in output ? (output.rendered_url || '') : ''}
                                      thumbnailUrl={'thumbnail_url' in output ? (output.thumbnail_url as string | null) : null}
                                      status={output.status}
                                      isSelected={isSelected}
                                      className="w-full aspect-[9/16] rounded-lg shadow-sm"
                                    />
                                    <div className="text-center w-full min-h-[28px] flex flex-col justify-center">
                                      <p className="text-[11px] font-bold leading-tight">{shortId}</p>
                                      <p className={`text-[10px] font-medium leading-tight ${isReady ? 'text-success' : isRendering ? 'text-amber-500' : 'text-destructive'}`}>
                                        {output.status === 'pending' ? 'queued' : output.status}
                                      </p>
                                    </div>
                                  </button>
                                );
                              })}
                            </div>
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                </div>
                
                {/* Plans for current batch - Below the video section */}
                    {hasPlans && (
                      <details className="group" open={allOutputs.length === 0}>
                        <summary className="flex items-center justify-between cursor-pointer py-2.5 -mx-2 px-3 rounded-xl hover:bg-secondary/40 transition-all">
                          <div className="flex items-center gap-2.5">
                            <div className="h-7 w-7 rounded-lg bg-gradient-to-br from-primary/20 to-primary/5 flex items-center justify-center">
                              <FileText className="h-3.5 w-3.5 text-primary" />
                            </div>
                            <span className="text-sm font-semibold text-muted-foreground group-open:text-foreground transition-colors">
                              Edit Plans
                            </span>
                            <span className="px-2 py-0.5 rounded-full bg-primary/10 text-primary text-[10px] font-semibold">
                              {editPlans.length}
                            </span>
                          </div>
                          <ChevronRight className="h-4 w-4 text-muted-foreground transition-transform duration-200 group-open:rotate-90" />
                        </summary>
                        
                        <div className="mt-3 space-y-4">
                          {editPlans.map((plan) => {
                            const planJson = plan.edit_plan_json as {
                              edit_brief?: { 
                                resolved_video_type?: string; 
                                resolved_target_duration_seconds?: number; 
                                resolved_target_platform?: string;
                                resolved_tone?: string;
                                high_level_summary?: string; 
                              };
                              story_beats?: Array<{
                                label?: string;
                                beat_summary?: string;
                              }>;
                              timeline_segments?: Array<{
                                script?: { spoken_text?: string };
                                clip_id?: string;
                              }>;
                              pacing_profile?: { overall_pace?: string; energy_arc?: string };
                            } | null;
                            // Get all outputs for this plan (across all versions)
                            const allPlanOutputs = getOutputsForPlan(plan.id);
                            
                            // Filter to only outputs in the currently selected version group
                            const activeGroupOutputIds = new Set(activeVersionGroup?.outputs.map(o => o.id) || []);
                            const planOutputsInActiveVersion = allPlanOutputs.filter(o => activeGroupOutputIds.has(o.id));
                            
                            // Use version-filtered outputs for status display
                            const hasRenderingOutput = planOutputsInActiveVersion.some(o => o.status === 'rendering' || o.status === 'pending');
                            const hasReadyOutput = planOutputsInActiveVersion.some(o => o.status === 'ready');
                            const hasFailedOutput = planOutputsInActiveVersion.some(o => o.status === 'failed');
                            const isCurrentlyRendering = renderingPlanIds.has(plan.id);
                            
                            // Show indicator if this plan has multiple renders across different versions
                            const totalRenderCount = allPlanOutputs.length;
                            
                            const planIndex = editPlans.findIndex(p => p.id === plan.id);
                            const letter = String.fromCharCode(65 + planIndex);
                            const displayName = `Video ${letter}`;
                            const duration = planJson?.edit_brief?.resolved_target_duration_seconds;
                            const videoType = planJson?.edit_brief?.resolved_video_type;
                            const platform = planJson?.edit_brief?.resolved_target_platform;
                            const tone = planJson?.edit_brief?.resolved_tone;
                            const summary = planJson?.edit_brief?.high_level_summary;
                            const storyBeats = planJson?.story_beats || [];
                            const segments = planJson?.timeline_segments || [];
                            const pace = planJson?.pacing_profile?.overall_pace;
                            
                            // Calculate total word count from all segments
                            const totalWords = segments.reduce((acc, seg) => {
                              const text = seg.script?.spoken_text || '';
                              return acc + text.split(/\s+/).filter(Boolean).length;
                            }, 0);
                            
                            // Get unique clips used
                            const uniqueClips = new Set(segments.map(s => s.clip_id).filter(Boolean)).size;
                            
                            // Build full script from all segments
                            const fullScript = segments
                              .map(seg => seg.script?.spoken_text || '')
                              .filter(Boolean)
                              .join(' ');
                            
                            return (
                              <details 
                                key={plan.id} 
                                className="group/plan bg-gradient-to-br from-secondary/60 to-secondary/30 rounded-xl border border-border/40 overflow-hidden shadow-sm hover:shadow-md transition-shadow"
                              >
                                <summary className="p-3.5 cursor-pointer">
                                  {/* Header Row */}
                                  <div className="flex items-start justify-between gap-3">
                                    <div className="flex items-center gap-3 min-w-0">
                                      <div className="h-10 w-10 rounded-xl bg-gradient-to-br from-primary/25 to-primary/10 border border-primary/20 flex items-center justify-center flex-shrink-0 shadow-[0_0_12px_-4px_hsl(var(--primary)/0.4)]">
                                        <span className="text-sm font-bold text-primary">{letter}</span>
                                      </div>
                                      <div className="min-w-0">
                                        <p className="text-sm font-semibold">{displayName}</p>
                                        <div className="flex items-center gap-2 mt-0.5">
                                          {duration && (
                                            <span className="text-[11px] text-primary font-medium">{duration}s</span>
                                          )}
                                          {platform && (
                                            <span className="text-[11px] text-muted-foreground capitalize">{platform}</span>
                                          )}
                                          {videoType && (
                                            <span className="text-[11px] text-muted-foreground capitalize">{videoType.replace(/_/g, ' ')}</span>
                                          )}
                                        </div>
                                      </div>
                                    </div>
                                    <div className="flex items-center gap-2 flex-shrink-0">
                                      {/* Multi-version indicator */}
                                      {totalRenderCount > 1 && (
                                        <span className="px-1.5 py-0.5 rounded bg-muted text-muted-foreground text-[9px] font-medium">
                                          {totalRenderCount} renders
                                        </span>
                                      )}
                                      {/* Status badge - version-specific */}
                                      {hasReadyOutput ? (
                                        <span className="px-2.5 py-1 rounded-full bg-success/15 text-success text-[10px] font-semibold flex items-center gap-1.5 shadow-sm">
                                          <CheckCircle2 className="h-3 w-3" />
                                          Ready
                                        </span>
                                      ) : hasRenderingOutput || isCurrentlyRendering ? (
                                        <span className="px-2.5 py-1 rounded-full bg-primary/15 text-primary text-[10px] font-semibold flex items-center gap-1.5 shadow-sm">
                                          <Loader2 className="h-3 w-3 animate-spin" />
                                          Rendering
                                        </span>
                                      ) : hasFailedOutput ? (
                                        <span className="px-2.5 py-1 rounded-full bg-destructive/15 text-destructive text-[10px] font-semibold flex items-center gap-1.5 shadow-sm">
                                          <AlertCircle className="h-3 w-3" />
                                          Failed
                                        </span>
                                      ) : (
                                        <Button 
                                          onClick={(e) => {
                                            e.preventDefault();
                                            e.stopPropagation();
                                            handleRenderPlan(plan.id);
                                          }} 
                                          size="sm" 
                                          className="h-7 px-3 text-[11px] font-semibold shadow-sm"
                                        >
                                          <Play className="h-3 w-3 mr-1 fill-current" />
                                          Render
                                        </Button>
                                      )}
                                      <ChevronRight className="h-4 w-4 text-muted-foreground transition-transform duration-200 group-open/plan:rotate-90" />
                                    </div>
                                  </div>
                                  
                                  {/* Summary Preview - Always visible */}
                                  {summary && (
                                    <p className="text-xs text-muted-foreground mt-2.5 line-clamp-2 group-open/plan:hidden">{summary}</p>
                                  )}
                                </summary>
                                
                                {/* Expanded Content */}
                                <div className="px-3.5 pb-4 pt-0 space-y-4 border-t border-border/30 mt-0 -mt-1 pt-4">
                                  {/* Full Summary */}
                                  {summary && (
                                    <div>
                                      <p className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider mb-1.5">Summary</p>
                                      <p className="text-xs text-foreground leading-relaxed">{summary}</p>
                                    </div>
                                  )}
                                  
                                  {/* Stats Grid */}
                                  <div className="grid grid-cols-3 gap-2">
                                    <div className="bg-background/50 rounded-lg p-2.5 text-center border border-border/30">
                                      <p className="text-lg font-bold text-foreground">{segments.length}</p>
                                      <p className="text-[10px] text-muted-foreground">Segments</p>
                                    </div>
                                    <div className="bg-background/50 rounded-lg p-2.5 text-center border border-border/30">
                                      <p className="text-lg font-bold text-foreground">{totalWords}</p>
                                      <p className="text-[10px] text-muted-foreground">Words</p>
                                    </div>
                                    <div className="bg-background/50 rounded-lg p-2.5 text-center border border-border/30">
                                      <p className="text-lg font-bold text-foreground">{uniqueClips || '-'}</p>
                                      <p className="text-[10px] text-muted-foreground">Clips</p>
                                    </div>
                                  </div>
                                  
                                  {/* Tags Row */}
                                  <div className="flex flex-wrap gap-1.5">
                                    {tone && (
                                      <span className="px-2 py-0.5 rounded-full bg-accent/60 text-accent-foreground text-[10px] font-medium capitalize">
                                        {tone}
                                      </span>
                                    )}
                                    {pace && (
                                      <span className="px-2 py-0.5 rounded-full bg-muted text-muted-foreground text-[10px] font-medium capitalize">
                                        {pace} pace
                                      </span>
                                    )}
                                  </div>
                                  
                                  {/* Story Beats */}
                                  {storyBeats.length > 0 && (
                                    <div>
                                      <p className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider mb-2">Story Beats</p>
                                      <div className="space-y-1.5">
                                        {storyBeats.map((beat, idx) => (
                                          <div 
                                            key={idx}
                                            className="flex items-start gap-2 p-2 rounded-lg bg-background/40 border border-border/20"
                                          >
                                            <span className="h-5 w-5 rounded-full bg-primary/15 text-primary text-[10px] font-bold flex items-center justify-center flex-shrink-0">
                                              {idx + 1}
                                            </span>
                                            <div className="min-w-0">
                                              <p className="text-[11px] font-semibold text-foreground">{beat.label || `Beat ${idx + 1}`}</p>
                                              {beat.beat_summary && (
                                                <p className="text-[10px] text-muted-foreground mt-0.5 leading-relaxed">{beat.beat_summary}</p>
                                              )}
                                            </div>
                                          </div>
                                        ))}
                                      </div>
                                    </div>
                                  )}
                                  
                                  {/* Full Script */}
                                  {fullScript && (
                                    <div>
                                      <p className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider mb-2">Full Script</p>
                                      <div className="bg-background/60 rounded-lg p-3 border border-border/30 max-h-48 overflow-y-auto scrollbar-thin">
                                        <p className="text-xs text-foreground leading-relaxed whitespace-pre-wrap">{fullScript}</p>
                                      </div>
                                    </div>
                                  )}
                                  
                                </div>
                              </details>
                            );
                          })}
                        </div>
                      </details>
                    )}
              </div>
            </section>
          );
        })()}
      </main>

      {/* =============================================
       * DELETE PROJECT CONFIRMATION DIALOG
       * - Confirms project deletion with user
       * - Warns about cascade deletion of all related data
       * ============================================= */}
      <Dialog open={deleteDialogOpen} onOpenChange={setDeleteDialogOpen}>
        <DialogContent className="w-[calc(100%-2rem)] max-w-md mx-auto rounded-xl border-border/50 shadow-xl">
          <DialogHeader>
            <DialogTitle className="text-xl">Delete Project</DialogTitle>
            <DialogDescription>
              Are you sure you want to delete "{project?.name}"? This will also delete all clips, analysis data, and edit plans. This action cannot be undone.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="flex-col sm:flex-row gap-2 pt-4">
            <Button
              variant="outline"
              onClick={() => setDeleteDialogOpen(false)}
              className="w-full sm:w-auto"
            >
              Cancel
            </Button>
            <Button
              variant="destructive"
              onClick={handleDeleteProject}
              disabled={deleting}
              className="w-full sm:w-auto"
            >
              {deleting && <Loader2 className="h-4 w-4 animate-spin mr-2" />}
              Delete Project
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      
      {/* =============================================
       * REGENERATE PLANS DIALOG
       * - Allows editing brief before regenerating plans
       * ============================================= */}
      <Dialog open={regenerateDialogOpen} onOpenChange={setRegenerateDialogOpen}>
        <DialogContent className="w-[calc(100%-1.5rem)] max-w-sm mx-auto rounded-2xl border-border/50 shadow-xl max-h-[90vh] overflow-y-auto p-4">
          <DialogHeader className="pb-2">
            <DialogTitle className="text-base font-semibold">New Edit Plans</DialogTitle>
            <DialogDescription className="text-xs text-muted-foreground">
              Customize the brief for your new plans.
            </DialogDescription>
          </DialogHeader>
          
          <div className="space-y-3">
            {/* Row 1: Video Type + Platform */}
            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1">
                <Label className="text-[11px] font-medium text-muted-foreground">Type</Label>
                <Select
                  value={regenerateBrief.video_type}
                  onValueChange={(value) => setRegenerateBrief(prev => ({ ...prev, video_type: value }))}
                >
                  <SelectTrigger className="h-9 bg-secondary/40 border-0 text-sm">
                    <SelectValue placeholder="Select" />
                  </SelectTrigger>
                  <SelectContent className="bg-popover border-border z-50">
                    <SelectItem value="tutorial">Tutorial</SelectItem>
                    <SelectItem value="promo">Promo</SelectItem>
                    <SelectItem value="vlog">Vlog</SelectItem>
                    <SelectItem value="review">Review</SelectItem>
                    <SelectItem value="story">Story</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1">
                <Label className="text-[11px] font-medium text-muted-foreground">Platform</Label>
                <Select
                  value={regenerateBrief.target_platform}
                  onValueChange={(value) => setRegenerateBrief(prev => ({ ...prev, target_platform: value }))}
                >
                  <SelectTrigger className="h-9 bg-secondary/40 border-0 text-sm">
                    <SelectValue placeholder="Select" />
                  </SelectTrigger>
                  <SelectContent className="bg-popover border-border z-50">
                    <SelectItem value="tiktok">TikTok</SelectItem>
                    <SelectItem value="instagram">Instagram</SelectItem>
                    <SelectItem value="youtube_shorts">YT Shorts</SelectItem>
                    <SelectItem value="youtube">YouTube</SelectItem>
                    <SelectItem value="twitter">Twitter/X</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
            
            {/* Row 2: Duration + Variants + Tone */}
            <div className="grid grid-cols-3 gap-2">
              <div className="space-y-1">
                <Label className="text-[11px] font-medium text-muted-foreground">Duration</Label>
                <Input
                  type="number"
                  inputMode="numeric"
                  placeholder="60"
                  min="5"
                  max="300"
                  value={regenerateBrief.target_duration_seconds}
                  onChange={(e) => setRegenerateBrief(prev => ({ ...prev, target_duration_seconds: e.target.value }))}
                  className="h-9 bg-secondary/40 border-0 text-sm"
                />
              </div>
              <div className="space-y-1">
                <Label className="text-[11px] font-medium text-muted-foreground">Variants</Label>
                <Input
                  type="number"
                  inputMode="numeric"
                  placeholder="1"
                  min="1"
                  max="20"
                  value={regenerateBrief.num_variants}
                  onChange={(e) => setRegenerateBrief(prev => ({ ...prev, num_variants: e.target.value }))}
                  className="h-9 bg-secondary/40 border-0 text-sm"
                />
              </div>
              <div className="space-y-1">
                <Label className="text-[11px] font-medium text-muted-foreground">Tone</Label>
                <Select
                  value={regenerateBrief.tone}
                  onValueChange={(value) => setRegenerateBrief(prev => ({ ...prev, tone: value }))}
                >
                  <SelectTrigger className="h-9 bg-secondary/40 border-0 text-sm">
                    <SelectValue placeholder="Tone" />
                  </SelectTrigger>
                  <SelectContent className="bg-popover border-border z-50">
                    <SelectItem value="energetic">Energetic</SelectItem>
                    <SelectItem value="calm">Calm</SelectItem>
                    <SelectItem value="professional">Professional</SelectItem>
                    <SelectItem value="funny">Funny</SelectItem>
                    <SelectItem value="dramatic">Dramatic</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
            
            {/* CTA */}
            <div className="space-y-1">
              <Label className="text-[11px] font-medium text-muted-foreground">Call to Action</Label>
              <Textarea
                placeholder="e.g., Visit our website!"
                value={regenerateBrief.call_to_action}
                onChange={(e) => setRegenerateBrief(prev => ({ ...prev, call_to_action: e.target.value }))}
                className="bg-secondary/40 border-0 resize-none min-h-[50px] text-sm"
                rows={2}
              />
            </div>
            
            {/* Auto Brightness Balance Toggle */}
            <div className="flex items-center justify-between p-3 bg-secondary/40 rounded-lg">
              <div className="space-y-0.5">
                <Label className="text-sm font-medium">Auto Balance</Label>
                <p className="text-[10px] text-muted-foreground">Normalize brightness & contrast</p>
              </div>
              <Switch
                checked={regenerateBrief.auto_balance_brightness}
                onCheckedChange={(checked) => setRegenerateBrief(prev => ({ ...prev, auto_balance_brightness: checked }))}
              />
            </div>
          </div>
          
          <DialogFooter className="flex-col gap-2 pt-2">
            {/* Action Buttons - stacked on mobile, side by side on larger */}
            <div className="grid grid-cols-2 gap-2 w-full">
              <Button
                variant="secondary"
                onClick={async () => {
                  const updates: Record<string, unknown> = {};
                  if (regenerateBrief.video_type) updates.video_type = regenerateBrief.video_type;
                  if (regenerateBrief.target_platform) updates.target_platform = regenerateBrief.target_platform;
                  if (regenerateBrief.target_duration_seconds) {
                    const dur = parseInt(regenerateBrief.target_duration_seconds);
                    if (dur >= 5 && dur <= 300) updates.target_duration_seconds = dur;
                  }
                  if (regenerateBrief.num_variants) {
                    const num = parseInt(regenerateBrief.num_variants);
                    if (num >= 1 && num <= 20) updates.num_variants = num;
                  }
                  if (regenerateBrief.tone) updates.tone = regenerateBrief.tone;
                  updates.call_to_action = regenerateBrief.call_to_action;
                  updates.auto_balance_brightness = regenerateBrief.auto_balance_brightness;
                  
                  if (Object.keys(updates).length > 0) {
                    await supabase.from('projects').update(updates).eq('id', id);
                    queryClient.invalidateQueries({ queryKey: ['project', id] });
                  }
                  
                  setRegenerateDialogOpen(false);
                  setTimeout(() => handleGeneratePlans(), 300);
                }}
                disabled={generatingPlans || isAutoProcessing}
                className="h-10 gap-1.5 text-sm"
              >
                {generatingPlans ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <FileText className="h-3.5 w-3.5" />}
                Generate
              </Button>
              <Button
                onClick={async () => {
                  const updates: Record<string, unknown> = {};
                  if (regenerateBrief.video_type) updates.video_type = regenerateBrief.video_type;
                  if (regenerateBrief.target_platform) updates.target_platform = regenerateBrief.target_platform;
                  if (regenerateBrief.target_duration_seconds) {
                    const dur = parseInt(regenerateBrief.target_duration_seconds);
                    if (dur >= 5 && dur <= 300) updates.target_duration_seconds = dur;
                  }
                  if (regenerateBrief.num_variants) {
                    const num = parseInt(regenerateBrief.num_variants);
                    if (num >= 1 && num <= 20) updates.num_variants = num;
                  }
                  if (regenerateBrief.tone) updates.tone = regenerateBrief.tone;
                  updates.call_to_action = regenerateBrief.call_to_action;
                  updates.auto_balance_brightness = regenerateBrief.auto_balance_brightness;
                  
                  if (Object.keys(updates).length > 0) {
                    await supabase.from('projects').update(updates).eq('id', id);
                    queryClient.invalidateQueries({ queryKey: ['project', id] });
                  }
                  
                  setRegenerateDialogOpen(false);
                  setTimeout(() => handleAutoProcess(), 300);
                }}
                disabled={generatingPlans || isAutoProcessing}
                className="h-10 gap-1.5 text-sm"
              >
                {isAutoProcessing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Zap className="h-3.5 w-3.5" />}
                Auto Process
              </Button>
            </div>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setRegenerateDialogOpen(false)}
              className="text-xs text-muted-foreground h-8"
            >
              Cancel
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* =============================================
       * REDO CHOICE DIALOG
       * - Asks user whether to use previous brief or customize
       * ============================================= */}
      <Dialog open={redoChoiceDialogOpen} onOpenChange={setRedoChoiceDialogOpen}>
        <DialogContent className="w-[calc(100%-1.5rem)] max-w-xs mx-auto rounded-2xl border-border/50 shadow-xl p-5">
          <DialogHeader className="space-y-1.5 pb-2">
            <DialogTitle className="text-base font-semibold">Regenerate Plans</DialogTitle>
            <DialogDescription className="text-xs">
              How would you like to proceed?
            </DialogDescription>
          </DialogHeader>
          
          <div className="flex flex-col gap-2.5">
            <Button
              onClick={() => {
                setRedoChoiceDialogOpen(false);
                // Start countdown (same as clicking generate button directly)
                setTimeout(() => startCountdownStage2(handleGeneratePlans), 100);
              }}
              className="w-full h-11 text-sm"
            >
              <RefreshCw className="h-4 w-4 mr-2" />
              Use Previous Brief
            </Button>
            
            <Button
              variant="secondary"
              onClick={() => {
                setRedoChoiceDialogOpen(false);
                // Pre-fill with current project values
                setRegenerateBrief({
                  video_type: project?.video_type || '',
                  target_platform: project?.target_platform || '',
                  target_duration_seconds: project?.target_duration_seconds?.toString() || '',
                  tone: project?.tone || '',
                  call_to_action: project?.call_to_action || '',
                  num_variants: project?.num_variants?.toString() || '',
                  auto_balance_brightness: (project as { auto_balance_brightness?: boolean })?.auto_balance_brightness ?? true
                });
                setRegenerateDialogOpen(true);
              }}
              className="w-full h-11 text-sm"
            >
              <FileText className="h-4 w-4 mr-2" />
              Customize Brief
            </Button>
          </div>
          
          <Button
            variant="ghost"
            onClick={() => setRedoChoiceDialogOpen(false)}
            className="text-xs text-muted-foreground h-8 mt-1"
          >
            Cancel
          </Button>
        </DialogContent>
      </Dialog>

      {/* Delete Old Versions Confirmation Dialog */}
      <Dialog open={deleteVersionsDialogOpen} onOpenChange={setDeleteVersionsDialogOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Delete Old Versions?</DialogTitle>
            <DialogDescription>
              This will permanently delete all previous video generations except the latest. This action cannot be undone.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="flex-col gap-2 sm:flex-row">
            <Button
              variant="ghost"
              onClick={() => setDeleteVersionsDialogOpen(false)}
              className="w-full sm:w-auto"
            >
              Cancel
            </Button>
            <Button
              variant="destructive"
              onClick={() => {
                setDeleteVersionsDialogOpen(false);
                handleDeleteOldVersions();
              }}
              className="w-full sm:w-auto"
            >
              <Trash2 className="h-4 w-4 mr-2" />
              Delete Old Versions
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Re-render Dialog */}
      <RerenderDialog
        open={rerenderDialogOpen}
        onOpenChange={setRerenderDialogOpen}
        editPlans={editPlans || []}
        outputs={outputs || []}
        onRender={handleRenderSpecificPlans}
        isRendering={renderingAll || renderingPlanIds.size > 0}
      />

      {/* =============================================
       * STAGE SELECTION DIALOG
       * - Allows user to choose which stage to start auto-processing from
       * ============================================= */}
      <Dialog open={stageSelectDialogOpen} onOpenChange={setStageSelectDialogOpen}>
        <DialogContent className="w-[calc(100%-1.5rem)] max-w-md mx-auto rounded-2xl border-border/50 shadow-xl p-5">
          <DialogHeader className="space-y-1.5 pb-2">
            <DialogTitle className="text-base font-semibold flex items-center gap-2">
              <Zap className="h-5 w-5 text-primary" />
              Start Auto Process
            </DialogTitle>
            <DialogDescription className="text-xs">
              Choose where to begin. All subsequent stages will run automatically.
            </DialogDescription>
          </DialogHeader>
          
          <div className="space-y-2.5 py-3">
            {/* Stage 1 Option */}
            <button
              onClick={() => setSelectedStartStage(1)}
              className={`w-full p-3.5 rounded-xl border-2 transition-all text-left ${
                selectedStartStage === 1 
                  ? 'border-primary bg-primary/5' 
                  : 'border-border hover:border-primary/50 hover:bg-secondary/50'
              }`}
            >
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <span className="h-7 w-7 rounded-full bg-primary/20 flex items-center justify-center text-xs font-bold text-primary flex-shrink-0">1</span>
                  <div>
                    <div className="font-semibold text-sm">Re-analyze All Clips</div>
                    <p className="text-xs text-muted-foreground mt-0.5">
                      Start fresh with new AI analysis
                    </p>
                  </div>
                </div>
                {selectedStartStage === 1 && <CheckCircle2 className="h-5 w-5 text-primary flex-shrink-0" />}
              </div>
            </button>
            
            {/* Stage 2 Option */}
            <button
              onClick={() => setSelectedStartStage(2)}
              disabled={!clips?.every(c => c.status === 'analyzed')}
              className={`w-full p-3.5 rounded-xl border-2 transition-all text-left ${
                !clips?.every(c => c.status === 'analyzed')
                  ? 'opacity-50 cursor-not-allowed border-border/50'
                  : selectedStartStage === 2 
                    ? 'border-primary bg-primary/5' 
                    : 'border-border hover:border-primary/50 hover:bg-secondary/50'
              }`}
            >
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <span className="h-7 w-7 rounded-full bg-amber-500/20 flex items-center justify-center text-xs font-bold text-amber-600 flex-shrink-0">2</span>
                  <div>
                    <div className="font-semibold text-sm">Generate New Plans</div>
                    <p className="text-xs text-muted-foreground mt-0.5">
                      {!clips?.every(c => c.status === 'analyzed') 
                        ? 'Requires all clips to be analyzed first'
                        : 'Use existing analysis to create new edit plans'}
                    </p>
                  </div>
                </div>
                {selectedStartStage === 2 && <CheckCircle2 className="h-5 w-5 text-primary flex-shrink-0" />}
              </div>
            </button>
            
            {/* Stage 3 Option */}
            <button
              onClick={() => setSelectedStartStage(3)}
              disabled={!editPlans || editPlans.length === 0}
              className={`w-full p-3.5 rounded-xl border-2 transition-all text-left ${
                !editPlans || editPlans.length === 0
                  ? 'opacity-50 cursor-not-allowed border-border/50'
                  : selectedStartStage === 3 
                    ? 'border-primary bg-primary/5' 
                    : 'border-border hover:border-primary/50 hover:bg-secondary/50'
              }`}
            >
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <span className="h-7 w-7 rounded-full bg-green-500/20 flex items-center justify-center text-xs font-bold text-green-600 flex-shrink-0">3</span>
                  <div>
                    <div className="font-semibold text-sm">Re-render Videos</div>
                    <p className="text-xs text-muted-foreground mt-0.5">
                      {!editPlans || editPlans.length === 0
                        ? 'Requires edit plans to exist first'
                        : 'Use existing plans to render new videos'}
                    </p>
                  </div>
                </div>
                {selectedStartStage === 3 && <CheckCircle2 className="h-5 w-5 text-primary flex-shrink-0" />}
              </div>
            </button>
          </div>
          
          <DialogFooter className="flex-col gap-2 sm:flex-row pt-2">
            <Button 
              variant="ghost" 
              onClick={() => setStageSelectDialogOpen(false)}
              className="w-full sm:w-auto"
            >
              Cancel
            </Button>
            <Button
              onClick={() => {
                setStageSelectDialogOpen(false);
                startCountdownAutoProcess(() => handleAutoProcess(selectedStartStage));
              }}
              className="w-full sm:w-auto gradient-vibrant text-white"
            >
              <Zap className="h-4 w-4 mr-2" />
              Start from Stage {selectedStartStage}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Bottom Safe Area for Mobile */}
      <div className="safe-bottom" />
    </div>
  );
}
