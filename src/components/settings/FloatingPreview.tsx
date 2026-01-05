import { useState, useRef, useEffect, useCallback } from 'react';
import { Minimize2, Eye, Move } from 'lucide-react';
import SubtitlePreview from './SubtitlePreview';
import type { SubtitleSettingsData } from './SubtitleSettings';

interface FloatingPreviewProps {
  settings: SubtitleSettingsData;
}

// Aspect ratios with their numeric values
const ASPECT_RATIOS = [
  { label: '9:16', ratio: 9 / 16 },
  { label: '16:9', ratio: 16 / 9 },
  { label: '1:1', ratio: 1 },
  { label: '4:3', ratio: 4 / 3 },
  { label: '3:4', ratio: 3 / 4 },
] as const;

type AspectRatioLabel = typeof ASPECT_RATIOS[number]['label'];

// Get safe area insets for mobile devices
const getSafeAreaBottom = () => {
  return 12; // Minimal safe area to allow dragging near bottom edge
};

// Find closest aspect ratio with magnetic snapping
const findClosestAspectRatio = (width: number, height: number): { label: AspectRatioLabel; ratio: number } => {
  const currentRatio = width / height;
  let closest: { label: AspectRatioLabel; ratio: number } = ASPECT_RATIOS[0];
  let minDiff = Math.abs(currentRatio - closest.ratio);
  
  for (const ar of ASPECT_RATIOS) {
    const diff = Math.abs(currentRatio - ar.ratio);
    if (diff < minDiff) {
      minDiff = diff;
      closest = ar;
    }
  }
  
  return closest;
};

// Calculate dimensions that maintain aspect ratio within bounds
const calculateSnappedDimensions = (
  targetWidth: number, 
  targetHeight: number, 
  aspectRatio: number,
  minSize: number,
  maxSize: number
) => {
  // Try width-based calculation first
  let width = Math.max(minSize, Math.min(maxSize, targetWidth));
  let height = width / aspectRatio;
  
  // If height exceeds bounds, recalculate based on height
  if (height > maxSize) {
    height = maxSize;
    width = height * aspectRatio;
  } else if (height < minSize) {
    height = minSize;
    width = height * aspectRatio;
  }
  
  return { width: Math.round(width), height: Math.round(height) };
};

// Calculate responsive default dimensions based on screen size
const getResponsiveDefaultDimensions = () => {
  if (typeof window === 'undefined') return { width: 160, height: 284 };
  
  const screenWidth = window.innerWidth;
  const MIN_SIZE = 100;
  
  // Mobile (≤480px): smallest size (100px width)
  // Tablet (768px): moderate size (140px width)
  // Desktop (≥1200px): compact default (180px width) - user can expand if needed
  const mobileBreakpoint = 480;
  const tabletBreakpoint = 768;
  const desktopBreakpoint = 1200;
  
  let targetWidth: number;
  
  if (screenWidth <= mobileBreakpoint) {
    // Mobile: use minimum size
    targetWidth = MIN_SIZE;
  } else if (screenWidth >= desktopBreakpoint) {
    // Desktop: compact default size (leaves room for user to expand)
    targetWidth = 180;
  } else if (screenWidth >= tabletBreakpoint) {
    // Tablet to desktop: interpolate from 140 to 180
    const t = (screenWidth - tabletBreakpoint) / (desktopBreakpoint - tabletBreakpoint);
    targetWidth = 140 + t * (180 - 140);
  } else {
    // Mobile to tablet: interpolate from 100 to 140
    const t = (screenWidth - mobileBreakpoint) / (tabletBreakpoint - mobileBreakpoint);
    targetWidth = MIN_SIZE + t * (140 - MIN_SIZE);
  }
  
  // Calculate height for 9:16 aspect ratio
  const aspectRatio = 9 / 16;
  const targetHeight = targetWidth / aspectRatio;
  
  return {
    width: Math.round(targetWidth),
    height: Math.round(targetHeight),
  };
};

export default function FloatingPreview({ settings }: FloatingPreviewProps) {
  const [isMinimized, setIsMinimized] = useState(false);
  const [position, setPosition] = useState({ x: 0, y: 0 });
  const [dimensions, setDimensions] = useState(getResponsiveDefaultDimensions);
  const [currentAspectRatio, setCurrentAspectRatio] = useState<AspectRatioLabel>('9:16');
  const [isDragging, setIsDragging] = useState(false);
  const [isResizing, setIsResizing] = useState(false);
  const [resizeCorner, setResizeCorner] = useState<'top-left' | 'bottom-left' | 'bottom-right'>('top-left');
  const [showAspectLabel, setShowAspectLabel] = useState(false);
  const [isInitialized, setIsInitialized] = useState(false);
  
  const containerRef = useRef<HTMLDivElement>(null);
  const dragStart = useRef({ x: 0, y: 0 });
  const positionStart = useRef({ x: 0, y: 0 });
  const resizeStart = useRef({ x: 0, y: 0, width: 0, height: 0, posX: 0, posY: 0 });
  const aspectLabelTimeout = useRef<NodeJS.Timeout | null>(null);

  const MIN_SIZE = 100;
  const MAX_SIZE = 700;

  // Initialize position to bottom-right on mount (only once)
  useEffect(() => {
    const padding = 12;
    const safeAreaBottom = getSafeAreaBottom();
    const initialDimensions = getResponsiveDefaultDimensions();
    
    setPosition({
      x: window.innerWidth - initialDimensions.width - padding,
      y: window.innerHeight - initialDimensions.height - safeAreaBottom,
    });
    setIsInitialized(true);
  }, []); // Empty deps - only run on mount

  // Handle window resize separately
  useEffect(() => {
    let resizeTimeout: NodeJS.Timeout;
    const handleResize = () => {
      clearTimeout(resizeTimeout);
      resizeTimeout = setTimeout(() => {
        const padding = 12;
        const safeAreaBottom = getSafeAreaBottom();
        
        // Keep within bounds using current dimensions
        setPosition(prev => ({
          x: Math.max(padding, Math.min(prev.x, window.innerWidth - dimensions.width - padding)),
          y: Math.max(padding, Math.min(prev.y, window.innerHeight - dimensions.height - safeAreaBottom)),
        }));
      }, 100);
    };

    window.addEventListener('resize', handleResize);
    return () => {
      window.removeEventListener('resize', handleResize);
      clearTimeout(resizeTimeout);
    };
  }, [dimensions]);

  // Show aspect ratio label temporarily
  const showAspectRatioLabel = useCallback((label: AspectRatioLabel) => {
    setCurrentAspectRatio(label);
    setShowAspectLabel(true);
    
    if (aspectLabelTimeout.current) {
      clearTimeout(aspectLabelTimeout.current);
    }
    
    aspectLabelTimeout.current = setTimeout(() => {
      setShowAspectLabel(false);
    }, 1000);
  }, []);

  // Clamp position within viewport with safe areas
  const clampPosition = useCallback((x: number, y: number) => {
    if (!containerRef.current) return { x, y };
    
    const rect = containerRef.current.getBoundingClientRect();
    const padding = 12;
    const safeAreaBottom = getSafeAreaBottom();
    
    return {
      x: Math.max(padding, Math.min(x, window.innerWidth - rect.width - padding)),
      y: Math.max(padding, Math.min(y, window.innerHeight - rect.height - safeAreaBottom)),
    };
  }, []);

  // === DRAG HANDLERS ===
  const handleDragStart = (e: React.MouseEvent | React.TouchEvent) => {
    if ((e.target as HTMLElement).closest('button')) return;
    if ((e.target as HTMLElement).closest('.resize-handle')) return;
    
    e.preventDefault();
    setIsDragging(true);
    
    const clientX = 'touches' in e ? e.touches[0].clientX : e.clientX;
    const clientY = 'touches' in e ? e.touches[0].clientY : e.clientY;
    
    dragStart.current = { x: clientX, y: clientY };
    positionStart.current = { ...position };
  };

  const handleDragMove = useCallback((clientX: number, clientY: number) => {
    if (!isDragging) return;
    
    const dx = clientX - dragStart.current.x;
    const dy = clientY - dragStart.current.y;
    
    const newPos = clampPosition(
      positionStart.current.x + dx,
      positionStart.current.y + dy
    );
    
    setPosition(newPos);
  }, [isDragging, clampPosition]);

  const handleDragEnd = useCallback(() => {
    setIsDragging(false);
  }, []);

  // === RESIZE HANDLERS ===
  const handleResizeStart = (e: React.MouseEvent | React.TouchEvent, corner: 'top-left' | 'bottom-left' | 'bottom-right' = 'top-left') => {
    e.preventDefault();
    e.stopPropagation();
    setIsResizing(true);
    setResizeCorner(corner);
    
    const clientX = 'touches' in e ? e.touches[0].clientX : e.clientX;
    const clientY = 'touches' in e ? e.touches[0].clientY : e.clientY;
    
    // Store all initial values including position
    resizeStart.current = {
      x: clientX,
      y: clientY,
      width: dimensions.width,
      height: dimensions.height,
      posX: position.x,
      posY: position.y,
    };
  };

  const handleResizeMove = useCallback((clientX: number, clientY: number) => {
    if (!isResizing) return;
    
    let targetWidth: number;
    let targetHeight: number;
    
    if (resizeCorner === 'top-left') {
      // Top-left: dragging left/up increases size, keeps bottom-right fixed
      const dx = resizeStart.current.x - clientX;
      const dy = resizeStart.current.y - clientY;
      targetWidth = resizeStart.current.width + dx;
      targetHeight = resizeStart.current.height + dy;
    } else if (resizeCorner === 'bottom-left') {
      // Bottom-left: dragging left increases width, dragging down increases height
      // Keeps top-right corner fixed
      const dx = resizeStart.current.x - clientX; // Left = positive = increase width
      const dy = clientY - resizeStart.current.y; // Down = positive = increase height
      targetWidth = resizeStart.current.width + dx;
      targetHeight = resizeStart.current.height + dy;
    } else {
      // Bottom-right: dragging right increases width, dragging down increases height
      // Keeps top-left corner fixed (most natural resize behavior)
      const dx = clientX - resizeStart.current.x; // Right = positive = increase width
      const dy = clientY - resizeStart.current.y; // Down = positive = increase height
      targetWidth = resizeStart.current.width + dx;
      targetHeight = resizeStart.current.height + dy;
    }
    
    // Find closest aspect ratio (soft snapping)
    const closest = findClosestAspectRatio(targetWidth, targetHeight);
    
    // Calculate snapped dimensions
    const snapped = calculateSnappedDimensions(
      targetWidth,
      targetHeight,
      closest.ratio,
      MIN_SIZE,
      MAX_SIZE
    );
    
    // Update position based on which corner is being dragged
    let newX: number;
    let newY: number;
    
    if (resizeCorner === 'top-left') {
      // Keep bottom-right corner fixed
      newX = resizeStart.current.posX + (resizeStart.current.width - snapped.width);
      newY = resizeStart.current.posY + (resizeStart.current.height - snapped.height);
    } else if (resizeCorner === 'bottom-left') {
      // Keep top-right corner fixed (only X changes, Y stays same)
      newX = resizeStart.current.posX + (resizeStart.current.width - snapped.width);
      newY = resizeStart.current.posY; // Top edge stays fixed
    } else {
      // Bottom-right: keep top-left corner fixed (position doesn't change)
      newX = resizeStart.current.posX;
      newY = resizeStart.current.posY;
    }
    
    setDimensions(snapped);
    setPosition({ x: newX, y: newY });
    
    // Show aspect ratio label when it changes
    if (closest.label !== currentAspectRatio) {
      showAspectRatioLabel(closest.label);
    }
  }, [isResizing, resizeCorner, currentAspectRatio, showAspectRatioLabel]);

  const handleResizeEnd = useCallback(() => {
    setIsResizing(false);
  }, []);

  // Global event listeners for dragging and resizing
  useEffect(() => {
    const handleMouseMove = (e: MouseEvent) => {
      if (isDragging) handleDragMove(e.clientX, e.clientY);
      if (isResizing) handleResizeMove(e.clientX, e.clientY);
    };
    
    const handleTouchMove = (e: TouchEvent) => {
      const touch = e.touches[0];
      if (isDragging) handleDragMove(touch.clientX, touch.clientY);
      if (isResizing) handleResizeMove(touch.clientX, touch.clientY);
    };
    
    const handleEnd = () => {
      if (isDragging) handleDragEnd();
      if (isResizing) handleResizeEnd();
    };

    if (isDragging || isResizing) {
      window.addEventListener('mousemove', handleMouseMove);
      window.addEventListener('mouseup', handleEnd);
      window.addEventListener('touchmove', handleTouchMove, { passive: false });
      window.addEventListener('touchend', handleEnd);
      
      return () => {
        window.removeEventListener('mousemove', handleMouseMove);
        window.removeEventListener('mouseup', handleEnd);
        window.removeEventListener('touchmove', handleTouchMove);
        window.removeEventListener('touchend', handleEnd);
      };
    }
  }, [isDragging, isResizing, handleDragMove, handleDragEnd, handleResizeMove, handleResizeEnd]);

  // Cleanup aspect label timeout on unmount
  useEffect(() => {
    return () => {
      if (aspectLabelTimeout.current) {
        clearTimeout(aspectLabelTimeout.current);
      }
    };
  }, []);

  if (!isInitialized) return null;

  const minimizedSize = 52;
  
  // Fixed position for minimized icon (bottom-right, ideal for right thumb)
  const minimizedPosition = {
    x: typeof window !== 'undefined' ? window.innerWidth - minimizedSize - 20 : 0,
    y: typeof window !== 'undefined' ? window.innerHeight - minimizedSize - 100 : 0,
  };

  return (
    <>
      {/* Minimized icon - fixed position, always bottom-right for right thumb access */}
      {isMinimized && (
        <button
          onClick={() => setIsMinimized(false)}
          className="fixed z-50 flex items-center justify-center rounded-full bg-primary hover:bg-primary/90 text-primary-foreground transition-all duration-200 touch-manipulation active:scale-95 shadow-lg"
          style={{
            right: 20,
            bottom: 100,
            width: minimizedSize,
            height: minimizedSize,
          }}
          aria-label="Expand preview"
        >
          <Eye className="h-5 w-5" />
        </button>
      )}
      
      {/* Expanded preview - draggable */}
      {!isMinimized && (
        <div
          ref={containerRef}
          className={`
            fixed z-50 select-none touch-none
            ${isDragging ? 'cursor-grabbing' : 'cursor-grab'}
            rounded-2xl overflow-hidden
            transition-shadow duration-200 ease-out
            ${(isDragging || isResizing) ? 'shadow-2xl ring-2 ring-primary/30' : 'shadow-xl'}
          `}
          style={{
            left: position.x,
            top: position.y,
            width: dimensions.width,
            height: dimensions.height,
            background: 'linear-gradient(175deg, hsl(270 30% 18%) 0%, hsl(265 35% 12%) 35%, hsl(260 40% 8%) 100%)',
            transition: (isDragging || isResizing) ? 'none' : 'width 0.2s ease-out, height 0.2s ease-out, box-shadow 0.2s ease-out',
          }}
          onMouseDown={handleDragStart}
          onTouchStart={handleDragStart}
        >
        <div className="relative w-full h-full">
          {/* Resize handle - top left (visible) */}
          <div
            className="resize-handle absolute top-1.5 left-1.5 z-20 h-10 w-10 cursor-nw-resize touch-manipulation flex items-start justify-start"
            onMouseDown={(e) => handleResizeStart(e, 'top-left')}
            onTouchStart={(e) => handleResizeStart(e, 'top-left')}
          >
            <div className="h-7 w-7 flex items-center justify-center rounded-lg bg-black/50 hover:bg-black/70 transition-colors backdrop-blur-sm">
              <Move className="h-3.5 w-3.5 text-white/80 rotate-45" />
            </div>
          </div>
          
          {/* Resize handle - bottom left (invisible hit area) */}
          <div
            className="resize-handle absolute bottom-0 left-0 z-20 h-12 w-12 cursor-sw-resize touch-manipulation"
            onMouseDown={(e) => handleResizeStart(e, 'bottom-left')}
            onTouchStart={(e) => handleResizeStart(e, 'bottom-left')}
            aria-label="Resize preview"
          />
          
          {/* Resize handle - bottom right (invisible hit area) */}
          <div
            className="resize-handle absolute bottom-0 right-0 z-20 h-12 w-12 cursor-se-resize touch-manipulation"
            onMouseDown={(e) => handleResizeStart(e, 'bottom-right')}
            onTouchStart={(e) => handleResizeStart(e, 'bottom-right')}
            aria-label="Resize preview"
          />
          
          {/* Minimize button overlay - top right */}
          <button
            onClick={() => setIsMinimized(true)}
            className="absolute top-1.5 right-1.5 z-10 h-7 w-7 flex items-center justify-center rounded-lg bg-black/50 hover:bg-black/70 text-white/80 hover:text-white transition-colors backdrop-blur-sm touch-manipulation active:scale-95"
            aria-label="Minimize preview"
          >
            <Minimize2 className="h-3.5 w-3.5" />
          </button>
          
          {/* Aspect ratio label - center, shown on snap */}
          {showAspectLabel && (
            <div className="absolute inset-0 flex items-center justify-center z-10 pointer-events-none">
              <div className="px-3 py-1.5 rounded-lg bg-black/70 backdrop-blur-sm animate-fade-in">
                <span className="text-sm font-bold text-white">{currentAspectRatio}</span>
              </div>
            </div>
          )}
          
          <SubtitlePreview 
            settings={settings} 
            aspectRatio={currentAspectRatio} 
            containerWidth={dimensions.width}
            containerHeight={dimensions.height}
          />
        </div>
        </div>
      )}
    </>
  );
}
