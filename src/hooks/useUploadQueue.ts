/**
 * @fileoverview High-Performance Upload Queue Hook
 * 
 * Optimized for maximum speed:
 * - Parallel uploads (4 concurrent by default)
 * - Adaptive chunk sizing based on measured bandwidth
 * - 10-second stall detection
 * - Event-driven updates (no polling)
 * 
 * @module hooks/useUploadQueue
 */

import { useState, useEffect, useRef, useCallback } from 'react';
import { supabase } from '@/integrations/supabase/client';
import {
  PendingUpload,
  UPLOAD_CONFIG,
  addToQueue,
  updateInQueue,
  removeFromQueue,
  getProjectUploads,
  queryGCSUploadPosition,
  calculateAdaptiveChunkSize,
  getRetryDelay,
  shouldRetry,
  onUploadEvent,
  emitProgress,
  MAX_RETRIES,
  getUserFriendlyError,
} from '@/lib/uploadQueue';

interface UploadProgress {
  clipId: string;
  progress: number;
}

interface UseUploadQueueOptions {
  projectId: string;
  clipsBeingQueued?: Set<string>;
  onUploadComplete?: (clipId: string, filename: string) => void;
  onUploadFailed?: (clipId: string, filename: string, error: string) => void;
  onProgress?: (clipId: string, progress: number) => void;
}

/**
 * High-performance upload queue with parallel processing
 */
export function useUploadQueue(options: UseUploadQueueOptions) {
  const { projectId, clipsBeingQueued, onUploadComplete, onUploadFailed, onProgress } = options;
  
  const [uploads, setUploads] = useState<PendingUpload[]>([]);
  const [activeCount, setActiveCount] = useState(0);
  
  const isMounted = useRef(true);
  const activeUploads = useRef<Set<string>>(new Set());
  const activeXHRs = useRef<Map<string, XMLHttpRequest>>(new Map());
  const filesRef = useRef<Map<string, File>>(new Map());
  const retryTimeouts = useRef<Map<string, NodeJS.Timeout>>(new Map());
  
  // Event-driven state updates
  useEffect(() => {
    const refreshUploads = async () => {
      if (!isMounted.current) return;
      const pending = await getProjectUploads(projectId);
      setUploads(pending);
    };
    
    // Subscribe to upload events
    const unsubs = [
      onUploadEvent('added', refreshUploads),
      onUploadEvent('updated', refreshUploads),
      onUploadEvent('removed', refreshUploads),
      onUploadEvent('progress', (_, clipId, progress) => {
        if (clipId && progress !== undefined) {
          onProgress?.(clipId, progress);
        }
      }),
    ];
    
    // Initial load
    refreshUploads();
    
    return () => {
      isMounted.current = false;
      unsubs.forEach(unsub => unsub());
      retryTimeouts.current.forEach(t => clearTimeout(t));
    };
  }, [projectId, onProgress]);
  
  /**
   * Sync orphaned uploads: clips stuck in 'uploading' status with no gcs_uri 
   * that are NOT in IndexedDB should be marked as failed
   * 
   * IMPORTANT: Uses multiple safeguards to prevent false positives on slow connections:
   * - 5-second delay before checking (gives time for IndexedDB writes)
   * - 60-second recency filter (clips created in last 60s are NOT considered orphaned)
   * - Excludes clips currently being queued (tracked by parent component)
   * - Only runs once per mount
   */
  const orphanCheckRan = useRef(false);
  
  useEffect(() => {
    // Only run once per mount to prevent duplicate notifications
    if (orphanCheckRan.current) return;
    
    const syncOrphanedUploads = async () => {
      if (!projectId) return;
      
      orphanCheckRan.current = true;
      
      try {
        // Get clips stuck in 'uploading' status with no gcs_uri
        // CRITICAL: Only consider clips older than 60 seconds to avoid race conditions on slow connections
        const sixtySecondsAgo = new Date(Date.now() - 60000).toISOString();
        const { data: stuckClips } = await supabase
          .from('clips')
          .select('id, original_filename, created_at')
          .eq('project_id', projectId)
          .eq('status', 'uploading')
          .is('gcs_uri', null)
          .lt('created_at', sixtySecondsAgo); // Only clips older than 60 seconds
        
        if (!stuckClips || stuckClips.length === 0) return;
        
        // Get uploads currently in IndexedDB
        const queuedUploads = await getProjectUploads(projectId);
        const queuedIds = new Set(queuedUploads.map(u => u.id));
        
        // Find orphaned clips (in DB but not in IndexedDB AND not currently being queued)
        const orphanedClips = stuckClips.filter(clip => 
          !queuedIds.has(clip.id) && 
          !clipsBeingQueued?.has(clip.id)
        );
        
        if (orphanedClips.length > 0) {
          console.log(`[UploadQueue] Found ${orphanedClips.length} orphaned uploads (>60s old), marking as failed`);
          
          // Mark each orphaned clip as failed
          for (const clip of orphanedClips) {
            const errorMsg = 'Upload interrupted - please select the file again';
            await supabase
              .from('clips')
              .update({ status: 'error', error_message: errorMsg })
              .eq('id', clip.id);
            
            onUploadFailed?.(clip.id, clip.original_filename, errorMsg);
          }
        }
      } catch (error) {
        console.error('[UploadQueue] Failed to sync orphaned uploads:', error);
      }
    };
    
    // Run sync after 5-second delay to give slow connections time to complete IndexedDB writes
    const timeout = setTimeout(syncOrphanedUploads, 5000);
    return () => clearTimeout(timeout);
  }, [projectId, clipsBeingQueued, onUploadFailed]);
  
  /**
   * Process a single upload with adaptive chunking
   */
  const processUpload = useCallback(async (upload: PendingUpload) => {
    const { id, filename, uploadUrl, totalBytes } = upload;
    
    // Mark as active
    activeUploads.current.add(id);
    setActiveCount(activeUploads.current.size);
    
    const file = filesRef.current.get(id);
    
    try {
      await updateInQueue(id, { status: 'uploading', lastRetryAt: Date.now() });
      
      // Query GCS for current position
      let uploadedBytes = await queryGCSUploadPosition(uploadUrl);
      
      if (uploadedBytes === -1) {
        await confirmUpload(id, filename);
        return;
      }
      
      let currentUrl = uploadUrl;
      if (uploadedBytes === -2) {
        if (!file) throw new Error('Upload URL expired. Please re-upload.');
        currentUrl = await getNewUploadUrl(id, filename, file);
        await updateInQueue(id, { uploadUrl: currentUrl, uploadedBytes: 0 });
        uploadedBytes = 0;
      }
      
      if (file && uploadedBytes < totalBytes) {
        await uploadWithAdaptiveChunks(id, file, currentUrl, uploadedBytes, totalBytes, upload);
      } else if (!file && uploadedBytes < totalBytes) {
        throw new Error('File not available. Please re-upload.');
      }
      
      await confirmUpload(id, filename);
      
    } catch (error) {
      const errorMsg = error instanceof Error ? error.message : 'Upload failed';
      const userFriendlyError = getUserFriendlyError(errorMsg);
      console.error(`[UploadQueue] ${filename} failed:`, errorMsg);
      
      const newRetryCount = upload.retryCount + 1;
      
      // Check if we should retry (retryable error AND under max retries)
      if (shouldRetry(errorMsg) && newRetryCount <= MAX_RETRIES) {
        await updateInQueue(id, {
          status: 'pending',
          retryCount: newRetryCount,
          lastRetryAt: Date.now(),
          lastError: errorMsg,
        });
        
        // Schedule retry
        const delay = getRetryDelay(newRetryCount);
        console.log(`[UploadQueue] Retry ${newRetryCount}/${MAX_RETRIES} for ${filename} in ${delay}ms`);
        
        const timeout = setTimeout(() => {
          retryTimeouts.current.delete(id);
          getProjectUploads(projectId).then(pending => {
            const toRetry = pending.find(u => u.id === id && u.status === 'pending');
            if (toRetry && !activeUploads.current.has(id)) {
              processUpload(toRetry);
            }
          });
        }, delay);
        retryTimeouts.current.set(id, timeout);
      } else {
        // Permanent failure - either non-retryable error or max retries exceeded
        const finalError = newRetryCount > MAX_RETRIES 
          ? `Upload failed after ${MAX_RETRIES} attempts: ${userFriendlyError}`
          : userFriendlyError;
        
        console.error(`[UploadQueue] Permanent failure for ${filename}: ${finalError}`);
        await removeFromQueue(id);
        filesRef.current.delete(id);
        await supabase.from('clips').update({ status: 'error', error_message: finalError }).eq('id', id);
        onUploadFailed?.(id, filename, finalError);
      }
    } finally {
      activeUploads.current.delete(id);
      setActiveCount(activeUploads.current.size);
    }
  }, [projectId, onUploadFailed]);
  
  /**
   * Upload file with adaptive chunk sizing
   */
  const uploadWithAdaptiveChunks = async (
    clipId: string,
    file: File,
    uploadUrl: string,
    startByte: number,
    totalBytes: number,
    upload: PendingUpload
  ): Promise<void> => {
    let currentByte = startByte;
    let chunkSize = upload.chunkSize || UPLOAD_CONFIG.INITIAL_CHUNK_SIZE;
    let measuredSpeed = upload.measuredSpeed || 0;
    
    while (currentByte < totalBytes) {
      const endByte = Math.min(currentByte + chunkSize, totalBytes);
      const chunk = file.slice(currentByte, endByte);
      
      const { bytesUploaded, speed, elapsed } = await uploadChunk(
        clipId,
        chunk,
        uploadUrl,
        currentByte,
        endByte - 1,
        totalBytes
      );
      
      currentByte = bytesUploaded;
      measuredSpeed = speed;
      
      // Adapt chunk size based on measured speed
      if (elapsed > 0) {
        chunkSize = calculateAdaptiveChunkSize(speed);
        await updateInQueue(clipId, { 
          uploadedBytes: currentByte,
          measuredSpeed: speed,
          chunkSize,
        });
      }
      
      // Emit progress
      const progress = Math.round((currentByte / totalBytes) * 95);
      emitProgress(clipId, progress);
    }
  };
  
  /**
   * Upload a single chunk with stall detection
   */
  const uploadChunk = (
    clipId: string,
    chunk: Blob,
    uploadUrl: string,
    startByte: number,
    endByte: number,
    totalBytes: number
  ): Promise<{ bytesUploaded: number; speed: number; elapsed: number }> => {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      activeXHRs.current.set(clipId, xhr);
      
      const startTime = Date.now();
      let lastProgressTime = startTime;
      let lastBytes = 0;
      
      // Fast stall detection (10 seconds)
      const stallCheck = setInterval(() => {
        if (Date.now() - lastProgressTime > UPLOAD_CONFIG.STALL_TIMEOUT_MS) {
          clearInterval(stallCheck);
          xhr.abort();
          reject(new Error('Upload stalled - no progress for 10 seconds'));
        }
      }, 2000);
      
      xhr.upload.onprogress = (e) => {
        if (e.lengthComputable) {
          lastProgressTime = Date.now();
          lastBytes = e.loaded;
        }
      };
      
      xhr.onload = () => {
        clearInterval(stallCheck);
        activeXHRs.current.delete(clipId);
        
        const elapsed = Date.now() - startTime;
        const speed = chunk.size / (elapsed / 1000);
        
        if (xhr.status === 200 || xhr.status === 201) {
          resolve({ bytesUploaded: totalBytes, speed, elapsed });
        } else if (xhr.status === 308) {
          // Partial - parse Range header
          const range = xhr.getResponseHeader('Range');
          if (range) {
            const match = range.match(/bytes=0-(\d+)/);
            if (match) {
              resolve({ bytesUploaded: parseInt(match[1], 10) + 1, speed, elapsed });
              return;
            }
          }
          resolve({ bytesUploaded: endByte + 1, speed, elapsed });
        } else {
          reject(new Error(`Chunk upload failed: ${xhr.status}`));
        }
      };
      
      xhr.onerror = () => {
        clearInterval(stallCheck);
        activeXHRs.current.delete(clipId);
        reject(new Error('Network error'));
      };
      
      xhr.onabort = () => {
        clearInterval(stallCheck);
        activeXHRs.current.delete(clipId);
        reject(new Error('Upload aborted'));
      };
      
      xhr.open('PUT', uploadUrl);
      xhr.setRequestHeader('Content-Type', 'application/octet-stream');
      xhr.setRequestHeader('Content-Range', `bytes ${startByte}-${endByte}/${totalBytes}`);
      xhr.send(chunk);
    });
  };
  
  /**
   * Get a new upload URL from backend
   */
  const getNewUploadUrl = async (clipId: string, filename: string, file: File): Promise<string> => {
    const { data: { session } } = await supabase.auth.getSession();
    if (!session) throw new Error('Not authenticated');
    
    const { data, error } = await supabase.functions.invoke('upload-clip', {
      body: {
        action: 'get-upload-url',
        projectId,
        clipId,
        filename,
        contentType: file.type || 'video/mp4',
        fileSize: file.size,
      },
    });
    
    if (error) {
      throw new Error(error.message || 'Failed to get upload URL');
    }
    
    const { uploadUrl } = data as { uploadUrl: string };
    return uploadUrl;
  };
  
  /**
   * Confirm upload completion
   */
  const confirmUpload = async (clipId: string, filename: string): Promise<void> => {
    await updateInQueue(clipId, { status: 'confirming' });
    
    const { data: { session } } = await supabase.auth.getSession();
    if (!session) throw new Error('Not authenticated');
    
    const { error } = await supabase.functions.invoke('upload-clip', {
      body: {
        action: 'confirm-upload',
        projectId,
        clipId,
        filename,
      },
    });
    
    if (error) {
      throw new Error(error.message || 'Failed to confirm upload');
    }
    
    await removeFromQueue(clipId);
    filesRef.current.delete(clipId);
    
    onUploadComplete?.(clipId, filename);
    emitProgress(clipId, 100);
    
    console.log(`[UploadQueue] Complete: ${filename}`);
  };
  
  /**
   * Queue a new upload - starts immediately if slots available
   */
  const queueUpload = useCallback(async (file: File, clipId: string, uploadUrl: string) => {
    const upload: PendingUpload = {
      id: clipId,
      projectId,
      filename: file.name,
      contentType: file.type || 'video/mp4',
      totalBytes: file.size,
      uploadedBytes: 0,
      uploadUrl,
      retryCount: 0,
      lastRetryAt: 0,
      status: 'pending',
      createdAt: Date.now(),
      chunkSize: UPLOAD_CONFIG.INITIAL_CHUNK_SIZE,
    };
    
    filesRef.current.set(clipId, file);
    await addToQueue(upload);
    
    console.log(`[UploadQueue] Queued: ${file.name}`);
    
    // Start immediately if under concurrency limit
    if (activeUploads.current.size < UPLOAD_CONFIG.MAX_CONCURRENT) {
      processUpload(upload);
    }
  }, [projectId, processUpload]);
  
  /**
   * Start processing pending uploads (called on mount and visibility change)
   */
  const startProcessing = useCallback(async () => {
    const pending = await getProjectUploads(projectId);
    const available = UPLOAD_CONFIG.MAX_CONCURRENT - activeUploads.current.size;
    
    if (available <= 0) return;
    
    // Get uploads that aren't already being processed
    const toProcess = pending
      .filter(u => !activeUploads.current.has(u.id) && u.status !== 'confirming')
      .filter(u => {
        // Check if retry delay has passed
        if (u.retryCount > 0) {
          const delay = getRetryDelay(u.retryCount);
          return Date.now() - u.lastRetryAt >= delay;
        }
        return true;
      })
      .slice(0, available);
    
    // Start uploads in parallel
    toProcess.forEach(upload => processUpload(upload));
  }, [projectId, processUpload]);
  
  // Start processing on mount and visibility change
  useEffect(() => {
    startProcessing();
    
    const handleVisibility = () => {
      if (!document.hidden) startProcessing();
    };
    
    document.addEventListener('visibilitychange', handleVisibility);
    return () => document.removeEventListener('visibilitychange', handleVisibility);
  }, [startProcessing]);
  
  // Auto-start new uploads when slots become available
  useEffect(() => {
    if (activeCount < UPLOAD_CONFIG.MAX_CONCURRENT && uploads.some(u => u.status === 'pending')) {
      startProcessing();
    }
  }, [activeCount, uploads, startProcessing]);
  
  /**
   * Cancel an upload
   */
  const cancelUpload = useCallback(async (clipId: string) => {
    // Clear any pending retry
    const timeout = retryTimeouts.current.get(clipId);
    if (timeout) {
      clearTimeout(timeout);
      retryTimeouts.current.delete(clipId);
    }
    
    // Abort active XHR
    const xhr = activeXHRs.current.get(clipId);
    if (xhr) {
      xhr.abort();
      activeXHRs.current.delete(clipId);
    }
    
    activeUploads.current.delete(clipId);
    setActiveCount(activeUploads.current.size);
    
    await removeFromQueue(clipId);
    filesRef.current.delete(clipId);
    await supabase.from('clips').delete().eq('id', clipId);
  }, []);
  
  return {
    uploads,
    activeCount,
    isProcessing: activeCount > 0,
    queueUpload,
    cancelUpload,
    startProcessing,
    getFile: (clipId: string) => filesRef.current.get(clipId),
    setFile: (clipId: string, file: File) => filesRef.current.set(clipId, file),
  };
}
