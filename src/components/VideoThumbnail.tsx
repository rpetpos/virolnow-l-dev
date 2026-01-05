/**
 * VideoThumbnail Component
 * 
 * Displays a video thumbnail efficiently:
 * 1. Uses server-generated thumbnail if available (permanent, instant)
 * 2. Falls back to client-side extraction for older videos without thumbnails
 * 
 * Features:
 * - Lazy loading with Intersection Observer
 * - Server thumbnail used when available (no extraction needed)
 * - Client-side extraction as fallback with caching
 * - Automatic retry on transient failures
 */

import { useState, useRef, useEffect, useCallback, memo } from 'react';
import { Play, Loader2, AlertCircle, RefreshCw } from 'lucide-react';

interface VideoThumbnailProps {
  src: string;
  alt?: string;
  className?: string;
  onClick?: () => void;
  isSelected?: boolean;
  status: 'ready' | 'rendering' | 'pending' | 'failed' | string;
  /** Server-generated thumbnail URL (preferred) */
  thumbnailUrl?: string | null;
}

const MAX_RETRIES = 3;
const RETRY_DELAY_MS = 1500;
const LOAD_TIMEOUT_MS = 20000;

// In-memory cache for client-extracted thumbnails (fallback only)
const thumbnailCache = new Map<string, string>();

// Normalize URL for cache key (remove cache-busting params)
function getCacheKey(url: string): string {
  try {
    const parsed = new URL(url);
    parsed.searchParams.delete('t');
    return parsed.toString();
  } catch {
    return url;
  }
}

// Extract a frame from video and return as data URL (fallback for old videos)
async function extractThumbnail(videoUrl: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const video = document.createElement('video');
    video.crossOrigin = 'anonymous';
    video.preload = 'auto';
    video.muted = true;
    video.playsInline = true;
    
    const cleanup = () => {
      video.removeEventListener('loadeddata', onLoadedData);
      video.removeEventListener('seeked', onSeeked);
      video.removeEventListener('error', onError);
      video.src = '';
      video.load();
    };
    
    const timeoutId = setTimeout(() => {
      cleanup();
      reject(new Error('Thumbnail extraction timeout'));
    }, LOAD_TIMEOUT_MS);
    
    const onError = () => {
      clearTimeout(timeoutId);
      cleanup();
      reject(new Error('Video load error'));
    };
    
    const onSeeked = () => {
      clearTimeout(timeoutId);
      try {
        const canvas = document.createElement('canvas');
        canvas.width = video.videoWidth || 320;
        canvas.height = video.videoHeight || 180;
        
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          cleanup();
          reject(new Error('Canvas context unavailable'));
          return;
        }
        
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        const dataUrl = canvas.toDataURL('image/jpeg', 0.8);
        
        cleanup();
        resolve(dataUrl);
      } catch (err) {
        cleanup();
        reject(err);
      }
    };
    
    const onLoadedData = () => {
      video.currentTime = 0.1;
    };
    
    video.addEventListener('loadeddata', onLoadedData);
    video.addEventListener('seeked', onSeeked);
    video.addEventListener('error', onError);
    
    video.src = videoUrl;
    video.load();
  });
}

export const VideoThumbnail = memo(function VideoThumbnail({ 
  src, 
  alt = 'Video thumbnail',
  className = '',
  onClick,
  isSelected = false,
  status,
  thumbnailUrl
}: VideoThumbnailProps) {
  // Use server thumbnail if available, otherwise fallback to client extraction
  const [clientThumbnail, setClientThumbnail] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [isInView, setIsInView] = useState(false);
  const [hasError, setHasError] = useState(false);
  const [retryCount, setRetryCount] = useState(0);
  const [serverThumbnailError, setServerThumbnailError] = useState(false);
  
  const containerRef = useRef<HTMLDivElement>(null);
  const isMountedRef = useRef(true);

  // Determine which thumbnail to display
  const displayThumbnail = thumbnailUrl && !serverThumbnailError 
    ? thumbnailUrl 
    : clientThumbnail;

  // Check cache on mount or when src changes
  useEffect(() => {
    isMountedRef.current = true;
    
    // Reset state when src changes
    setClientThumbnail(null);
    setHasError(false);
    setRetryCount(0);
    setServerThumbnailError(false);
    
    // Check client cache if no server thumbnail
    if (!thumbnailUrl) {
      const cacheKey = getCacheKey(src);
      const cached = thumbnailCache.get(cacheKey);
      if (cached) {
        setClientThumbnail(cached);
      }
    }
    
    return () => {
      isMountedRef.current = false;
    };
  }, [src, thumbnailUrl]);

  // Lazy load with Intersection Observer
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            setIsInView(true);
            observer.unobserve(container);
          }
        });
      },
      { rootMargin: '100px' }
    );

    observer.observe(container);
    return () => observer.disconnect();
  }, []);

  // Client-side extraction (only if no server thumbnail available)
  useEffect(() => {
    // Skip if we have a server thumbnail
    if (thumbnailUrl && !serverThumbnailError) return;
    
    // Skip if not ready for extraction
    if (!isInView || status !== 'ready' || !src || clientThumbnail || isLoading || hasError) {
      return;
    }

    const cacheKey = getCacheKey(src);
    
    // Double-check cache
    const cached = thumbnailCache.get(cacheKey);
    if (cached) {
      setClientThumbnail(cached);
      return;
    }

    setIsLoading(true);

    extractThumbnail(src)
      .then((dataUrl) => {
        if (!isMountedRef.current) return;
        
        thumbnailCache.set(cacheKey, dataUrl);
        setClientThumbnail(dataUrl);
        setIsLoading(false);
        setHasError(false);
        setRetryCount(0);
      })
      .catch((err) => {
        if (!isMountedRef.current) return;
        
        console.warn(`[VideoThumbnail] Client extraction failed: ${err.message}`);
        
        if (retryCount < MAX_RETRIES) {
          setTimeout(() => {
            if (isMountedRef.current) {
              setRetryCount(prev => prev + 1);
              setIsLoading(false);
            }
          }, RETRY_DELAY_MS);
        } else {
          setIsLoading(false);
          setHasError(true);
        }
      });
  }, [isInView, status, src, clientThumbnail, isLoading, hasError, retryCount, thumbnailUrl, serverThumbnailError]);

  // Handle server thumbnail load error - fallback to client extraction
  const handleServerThumbnailError = useCallback(() => {
    console.warn('[VideoThumbnail] Server thumbnail failed to load, falling back to client extraction');
    setServerThumbnailError(true);
  }, []);

  // Manual retry handler
  const handleManualRetry = useCallback((e: React.MouseEvent) => {
    e.stopPropagation();
    setHasError(false);
    setRetryCount(0);
    setClientThumbnail(null);
    setServerThumbnailError(false);
    
    const cacheKey = getCacheKey(src);
    thumbnailCache.delete(cacheKey);
  }, [src]);

  const isReady = status === 'ready';
  const isRendering = status === 'rendering' || status === 'pending';
  const isRetrying = retryCount > 0 && !clientThumbnail && !hasError;
  const showLoader = isLoading || isRetrying;
  const needsClientExtraction = !thumbnailUrl || serverThumbnailError;

  return (
    <div 
      ref={containerRef}
      className={`relative overflow-hidden bg-black/80 ${className}`}
      onClick={onClick}
    >
      {/* Display thumbnail image (server or client-extracted) */}
      {displayThumbnail && (
        <img
          src={displayThumbnail}
          alt={alt}
          className="absolute inset-0 w-full h-full object-cover"
          loading="lazy"
          onError={thumbnailUrl && !serverThumbnailError ? handleServerThumbnailError : undefined}
        />
      )}
      
      {/* Overlay with status icon */}
      <div className={`absolute inset-0 flex items-center justify-center transition-colors ${
        isSelected ? 'bg-primary/20' : 'bg-black/30 hover:bg-black/20'
      }`}>
        {isRendering ? (
          <Loader2 className="h-4 w-4 text-white animate-spin" />
        ) : hasError && needsClientExtraction ? (
          <div
            role="button"
            tabIndex={0}
            onClick={handleManualRetry}
            onKeyDown={(e) => e.key === 'Enter' && handleManualRetry(e as unknown as React.MouseEvent)}
            className="flex flex-col items-center gap-1 text-white/70 hover:text-white transition-colors cursor-pointer"
            title="Click to retry"
          >
            <RefreshCw className="h-4 w-4" />
          </div>
        ) : !isReady ? (
          <AlertCircle className="h-4 w-4 text-white/70" />
        ) : showLoader && needsClientExtraction ? (
          <div className="flex flex-col items-center gap-1">
            <div className="h-3 w-3 rounded-full border-2 border-white/30 border-t-white animate-spin" />
            {isRetrying && (
              <span className="text-[10px] text-white/50">
                Retry {retryCount}/{MAX_RETRIES}
              </span>
            )}
          </div>
        ) : displayThumbnail ? (
          <Play className="h-4 w-4 text-white drop-shadow-md" fill="white" fillOpacity={0.9} />
        ) : null}
      </div>
      
      {/* Selected ring */}
      {isSelected && (
        <div className="absolute inset-0 ring-2 ring-primary rounded-[inherit] pointer-events-none" />
      )}
    </div>
  );
});