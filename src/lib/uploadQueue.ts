/**
 * @fileoverview High-Performance IndexedDB Upload Queue
 * 
 * Optimized for maximum speed with:
 * - Parallel file uploads (configurable concurrency)
 * - Adaptive chunk sizing based on measured bandwidth
 * - Fast stall detection (10 seconds)
 * - Event-driven architecture (no polling)
 * 
 * @module lib/uploadQueue
 */

const DB_NAME = 'viralnow-uploads';
const DB_VERSION = 2;
const STORE_NAME = 'pending-uploads';

// Performance configuration
export const UPLOAD_CONFIG = {
  /** Maximum concurrent uploads (supports up to 10 files) */
  MAX_CONCURRENT: 10,
  /** Minimum chunk size (1MB) */
  MIN_CHUNK_SIZE: 1 * 1024 * 1024,
  /** Maximum chunk size (64MB) */
  MAX_CHUNK_SIZE: 64 * 1024 * 1024,
  /** Initial chunk size for bandwidth measurement (2MB) */
  INITIAL_CHUNK_SIZE: 2 * 1024 * 1024,
  /** Stall detection timeout (10 seconds) */
  STALL_TIMEOUT_MS: 10000,
  /** Target chunk upload time for adaptive sizing (3 seconds) */
  TARGET_CHUNK_TIME_MS: 3000,
  /** Retry delays: immediate, 2s, 5s, 10s, 30s, 60s, then cap */
  RETRY_DELAYS: [0, 2000, 5000, 10000, 30000, 60000],
} as const;

/**
 * Represents a pending upload in the queue
 */
export interface PendingUpload {
  id: string;
  projectId: string;
  filename: string;
  contentType: string;
  totalBytes: number;
  uploadedBytes: number;
  uploadUrl: string;
  retryCount: number;
  lastRetryAt: number;
  status: 'pending' | 'uploading' | 'paused' | 'confirming';
  lastError?: string;
  createdAt: number;
  /** Measured upload speed in bytes/second */
  measuredSpeed?: number;
  /** Adaptive chunk size based on bandwidth */
  chunkSize?: number;
}

// Event emitter for upload state changes
type UploadEventType = 'added' | 'updated' | 'removed' | 'progress';
type UploadEventHandler = (upload: PendingUpload | null, clipId?: string, progress?: number) => void;

const eventListeners = new Map<UploadEventType, Set<UploadEventHandler>>();

export function onUploadEvent(event: UploadEventType, handler: UploadEventHandler): () => void {
  if (!eventListeners.has(event)) {
    eventListeners.set(event, new Set());
  }
  eventListeners.get(event)!.add(handler);
  return () => eventListeners.get(event)?.delete(handler);
}

function emitEvent(event: UploadEventType, upload: PendingUpload | null, clipId?: string, progress?: number) {
  eventListeners.get(event)?.forEach(handler => {
    try {
      handler(upload, clipId, progress);
    } catch (e) {
      console.error('[UploadQueue] Event handler error:', e);
    }
  });
}

/**
 * Opens the IndexedDB database
 */
function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
    
    request.onupgradeneeded = (event) => {
      const db = (event.target as IDBOpenDBRequest).result;
      
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        const store = db.createObjectStore(STORE_NAME, { keyPath: 'id' });
        store.createIndex('projectId', 'projectId', { unique: false });
        store.createIndex('status', 'status', { unique: false });
      }
    };
  });
}

export async function addToQueue(upload: PendingUpload): Promise<void> {
  const db = await openDatabase();
  
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    const request = store.put(upload);
    
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      emitEvent('added', upload);
      resolve();
    };
    tx.oncomplete = () => db.close();
  });
}

export async function updateInQueue(id: string, updates: Partial<PendingUpload>): Promise<PendingUpload | null> {
  const db = await openDatabase();
  
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    const getReq = store.get(id);
    
    getReq.onerror = () => reject(getReq.error);
    getReq.onsuccess = () => {
      const existing = getReq.result;
      if (!existing) {
        resolve(null);
        return;
      }
      
      const updated = { ...existing, ...updates };
      const putReq = store.put(updated);
      putReq.onerror = () => reject(putReq.error);
      putReq.onsuccess = () => {
        emitEvent('updated', updated);
        resolve(updated);
      };
    };
    tx.oncomplete = () => db.close();
  });
}

export async function removeFromQueue(id: string): Promise<void> {
  const db = await openDatabase();
  
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    const request = store.delete(id);
    
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      emitEvent('removed', null, id);
      resolve();
    };
    tx.oncomplete = () => db.close();
  });
}

export async function getFromQueue(id: string): Promise<PendingUpload | null> {
  const db = await openDatabase();
  
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const store = tx.objectStore(STORE_NAME);
    const request = store.get(id);
    
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result || null);
    tx.oncomplete = () => db.close();
  });
}

export async function getProjectUploads(projectId: string): Promise<PendingUpload[]> {
  const db = await openDatabase();
  
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const store = tx.objectStore(STORE_NAME);
    const index = store.index('projectId');
    const request = index.getAll(projectId);
    
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result || []);
    tx.oncomplete = () => db.close();
  });
}

export async function getAllPendingUploads(): Promise<PendingUpload[]> {
  const db = await openDatabase();
  
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const store = tx.objectStore(STORE_NAME);
    const request = store.getAll();
    
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result || []);
    tx.oncomplete = () => db.close();
  });
}

/**
 * Query GCS for current upload position (true resume capability)
 */
export async function queryGCSUploadPosition(uploadUrl: string): Promise<number> {
  try {
    const response = await fetch(uploadUrl, {
      method: 'PUT',
      headers: {
        'Content-Length': '0',
        'Content-Range': 'bytes */*',
      },
    });
    
    if (response.status === 308) {
      const rangeHeader = response.headers.get('Range');
      if (rangeHeader) {
        const match = rangeHeader.match(/bytes=0-(\d+)/);
        if (match) return parseInt(match[1], 10) + 1;
      }
      return 0;
    } else if (response.status === 200 || response.status === 201) {
      return -1; // Already complete
    }
    return -2; // URL expired
  } catch {
    return -2;
  }
}

/**
 * Calculate adaptive chunk size based on measured bandwidth
 */
export function calculateAdaptiveChunkSize(measuredSpeed: number): number {
  // Target: chunks should take ~3 seconds to upload
  const targetChunkSize = measuredSpeed * (UPLOAD_CONFIG.TARGET_CHUNK_TIME_MS / 1000);
  
  // Clamp to min/max bounds
  return Math.min(
    UPLOAD_CONFIG.MAX_CHUNK_SIZE,
    Math.max(UPLOAD_CONFIG.MIN_CHUNK_SIZE, Math.round(targetChunkSize))
  );
}

/**
 * Get retry delay with fast initial retries
 */
export function getRetryDelay(retryCount: number): number {
  const delays = UPLOAD_CONFIG.RETRY_DELAYS;
  const baseDelay = delays[Math.min(retryCount, delays.length - 1)];
  // Add 0-20% jitter
  return baseDelay + Math.random() * 0.2 * baseDelay;
}

/**
 * Check if error is permanent (no retry)
 */
/** Maximum retries before giving up */
export const MAX_RETRIES = 5;

export function shouldRetry(error: string): boolean {
  const permanentErrors = [
    'Invalid file',
    'File too large',
    'Not authenticated',
    'Project not found',
    'Clip limit exceeded',
    'File not available',
    'Please re-upload',
  ];
  return !permanentErrors.some(e => error.includes(e));
}

/**
 * Convert error to user-friendly message
 */
export function getUserFriendlyError(error: string): string {
  if (error.includes('File not available') || error.includes('Please re-upload')) {
    return 'Upload interrupted - please select the file again';
  }
  if (error.includes('Upload URL expired')) {
    return 'Upload session expired - please try again';
  }
  return error;
}

/**
 * Emit progress event
 */
export function emitProgress(clipId: string, progress: number) {
  emitEvent('progress', null, clipId, progress);
}
