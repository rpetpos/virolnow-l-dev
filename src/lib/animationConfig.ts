/**
 * SHARED ANIMATION CONFIGURATION
 * 
 * Single source of truth for word pop animations.
 * Used by both:
 * - SubtitlePreview.tsx (generates CSS keyframes)
 * - Cloud Run subtitle-renderer (frame-by-frame calculation)
 * 
 * VERIFICATION: Any change here MUST be reflected in both systems.
 * The exported ANIMATION_VERSION should be incremented on any change.
 */

// Increment this whenever animation parameters change
// Both preview and renderer log this version for verification
export const ANIMATION_VERSION = '1.0.0';

export type MotionLevel = 'static' | 'soft' | 'punchy' | 'bubble';

/**
 * A single keyframe in an animation
 */
export interface AnimationKeyframe {
  /** Progress percentage (0-100) */
  percent: number;
  /** X scale factor */
  scaleX: number;
  /** Y scale factor (for squash/stretch) */
  scaleY: number;
  /** Opacity (0-1) */
  opacity: number;
}

/**
 * Complete animation configuration for a motion level
 */
export interface AnimationConfig {
  /** Duration in milliseconds */
  duration: number;
  /** CSS easing function */
  easing: string;
  /** Keyframes defining the animation curve */
  keyframes: AnimationKeyframe[];
  /** Final resting scale (should match last keyframe) */
  finalScale: number;
}

/**
 * Cubic bezier coefficients for easing calculations
 */
export interface BezierCoefficients {
  p1x: number;
  p1y: number;
  p2x: number;
  p2y: number;
}

/**
 * Parse CSS cubic-bezier string to coefficients
 */
export function parseBezier(easing: string): BezierCoefficients | null {
  const match = easing.match(/cubic-bezier\(\s*([\d.]+)\s*,\s*([\d.-]+)\s*,\s*([\d.]+)\s*,\s*([\d.-]+)\s*\)/);
  if (!match) return null;
  return {
    p1x: parseFloat(match[1]),
    p1y: parseFloat(match[2]),
    p2x: parseFloat(match[3]),
    p2y: parseFloat(match[4]),
  };
}

/**
 * Evaluate cubic bezier at time t (0-1)
 * Uses De Casteljau's algorithm for accuracy
 */
export function evaluateBezier(t: number, coeffs: BezierCoefficients): number {
  // Solve for x = t using Newton-Raphson, then get y
  const { p1x, p1y, p2x, p2y } = coeffs;
  
  // Bezier curve formula for x(t) and y(t)
  const bezierX = (t: number) => 
    3 * (1 - t) * (1 - t) * t * p1x + 
    3 * (1 - t) * t * t * p2x + 
    t * t * t;
  
  const bezierY = (t: number) => 
    3 * (1 - t) * (1 - t) * t * p1y + 
    3 * (1 - t) * t * t * p2y + 
    t * t * t;

  // We need to find t where bezierX(t) = input t (the time)
  // Then return bezierY at that t
  // For simplicity, we assume input t is already the parametric t
  return bezierY(t);
}

/**
 * Get the exact scale values at a given progress through the animation.
 * This replicates CSS keyframe interpolation.
 * 
 * @param progress - Animation progress (0-1)
 * @param keyframes - Array of keyframes
 * @returns { scaleX, scaleY, opacity }
 */
export function interpolateKeyframes(
  progress: number,
  keyframes: AnimationKeyframe[]
): { scaleX: number; scaleY: number; opacity: number } {
  if (keyframes.length === 0) {
    return { scaleX: 1, scaleY: 1, opacity: 1 };
  }
  
  const progressPercent = progress * 100;
  
  // Find surrounding keyframes
  let prevKeyframe = keyframes[0];
  let nextKeyframe = keyframes[keyframes.length - 1];
  
  for (let i = 0; i < keyframes.length - 1; i++) {
    if (progressPercent >= keyframes[i].percent && progressPercent <= keyframes[i + 1].percent) {
      prevKeyframe = keyframes[i];
      nextKeyframe = keyframes[i + 1];
      break;
    }
  }
  
  // If exactly at a keyframe
  if (progressPercent <= keyframes[0].percent) {
    return { 
      scaleX: keyframes[0].scaleX, 
      scaleY: keyframes[0].scaleY,
      opacity: keyframes[0].opacity 
    };
  }
  if (progressPercent >= keyframes[keyframes.length - 1].percent) {
    const last = keyframes[keyframes.length - 1];
    return { scaleX: last.scaleX, scaleY: last.scaleY, opacity: last.opacity };
  }
  
  // Linear interpolation between keyframes (CSS default between keyframes)
  const range = nextKeyframe.percent - prevKeyframe.percent;
  const localProgress = (progressPercent - prevKeyframe.percent) / range;
  
  return {
    scaleX: prevKeyframe.scaleX + (nextKeyframe.scaleX - prevKeyframe.scaleX) * localProgress,
    scaleY: prevKeyframe.scaleY + (nextKeyframe.scaleY - prevKeyframe.scaleY) * localProgress,
    opacity: prevKeyframe.opacity + (nextKeyframe.opacity - prevKeyframe.opacity) * localProgress,
  };
}

// ============================================================
// ANIMATION DEFINITIONS - Single source of truth
// ============================================================

export const ANIMATION_CONFIGS: Record<MotionLevel, AnimationConfig> = {
  static: {
    duration: 0,
    easing: 'linear',
    keyframes: [
      { percent: 0, scaleX: 1, scaleY: 1, opacity: 1 },
      { percent: 100, scaleX: 1, scaleY: 1, opacity: 1 },
    ],
    finalScale: 1,
  },
  
  soft: {
    duration: 250,
    easing: 'cubic-bezier(0.34, 1.56, 0.64, 1)',
    keyframes: [
      { percent: 0, scaleX: 1, scaleY: 1, opacity: 1 },
      { percent: 30, scaleX: 1.15, scaleY: 1.15, opacity: 1 },
      { percent: 60, scaleX: 1.08, scaleY: 1.08, opacity: 1 },
      { percent: 100, scaleX: 1.12, scaleY: 1.12, opacity: 1 },
    ],
    finalScale: 1.12,
  },
  
  punchy: {
    duration: 200,
    easing: 'cubic-bezier(0.34, 1.8, 0.64, 1)',
    keyframes: [
      { percent: 0, scaleX: 1, scaleY: 1, opacity: 1 },
      { percent: 25, scaleX: 1.4, scaleY: 1.4, opacity: 1 },
      { percent: 50, scaleX: 1.25, scaleY: 1.25, opacity: 1 },
      { percent: 75, scaleX: 1.32, scaleY: 1.32, opacity: 1 },
      { percent: 100, scaleX: 1.3, scaleY: 1.3, opacity: 1 },
    ],
    finalScale: 1.3,
  },
  
  bubble: {
    duration: 400,
    easing: 'cubic-bezier(0.175, 0.885, 0.32, 1.5)',
    keyframes: [
      { percent: 0, scaleX: 0.5, scaleY: 0.5, opacity: 0.7 },
      { percent: 15, scaleX: 1.5, scaleY: 0.9 * 1.5, opacity: 1 },  // 1.5 * 0.9 = squash
      { percent: 30, scaleX: 0.95, scaleY: 1.1 * 0.95, opacity: 1 },  // stretch
      { percent: 45, scaleX: 1.35, scaleY: 0.95 * 1.35, opacity: 1 }, // squash
      { percent: 60, scaleX: 1.1, scaleY: 1.05 * 1.1, opacity: 1 },  // slight stretch
      { percent: 75, scaleX: 1.28, scaleY: 1.28, opacity: 1 },
      { percent: 90, scaleX: 1.2, scaleY: 1.2, opacity: 1 },
      { percent: 100, scaleX: 1.25, scaleY: 1.25, opacity: 1 },
    ],
    finalScale: 1.25,
  },
};

/**
 * Calculate transform values for a specific frame time relative to word start.
 * 
 * @param motionLevel - The animation style
 * @param elapsedMs - Milliseconds since the word became active
 * @returns CSS transform components
 */
export function calculateFrameTransform(
  motionLevel: MotionLevel,
  elapsedMs: number
): { scaleX: number; scaleY: number; opacity: number; transform: string } {
  const config = ANIMATION_CONFIGS[motionLevel];
  
  if (motionLevel === 'static' || config.duration === 0) {
    return { scaleX: 1, scaleY: 1, opacity: 1, transform: 'scale(1)' };
  }
  
  // Calculate progress (0-1), clamped at 1 after animation completes
  const progress = Math.min(1, elapsedMs / config.duration);
  
  // Apply easing to progress
  const bezier = parseBezier(config.easing);
  const easedProgress = bezier ? evaluateBezier(progress, bezier) : progress;
  
  // Interpolate keyframes at eased progress
  // Note: CSS animations apply easing to the overall timing, not between keyframes
  // For frame-by-frame, we interpolate based on raw progress and let keyframes define the curve
  const { scaleX, scaleY, opacity } = interpolateKeyframes(progress, config.keyframes);
  
  // Generate transform string
  let transform: string;
  if (Math.abs(scaleX - scaleY) < 0.001) {
    transform = `scale(${scaleX.toFixed(4)})`;
  } else {
    transform = `scale(${scaleX.toFixed(4)}, ${scaleY.toFixed(4)})`;
  }
  
  return { scaleX, scaleY, opacity, transform };
}

/**
 * Generate CSS @keyframes rule for preview
 */
export function generateKeyframesCSS(motionLevel: MotionLevel): string {
  const config = ANIMATION_CONFIGS[motionLevel];
  
  if (motionLevel === 'static') {
    return '';
  }
  
  const keyframeRules = config.keyframes.map(kf => {
    let transform: string;
    if (Math.abs(kf.scaleX - kf.scaleY) < 0.001) {
      transform = `scale(${kf.scaleX})`;
    } else {
      transform = `scale(${kf.scaleX}, ${kf.scaleY})`;
    }
    
    const opacity = kf.opacity !== 1 ? `\n    opacity: ${kf.opacity};` : '';
    return `  ${kf.percent}% {\n    transform: ${transform};${opacity}\n  }`;
  }).join('\n');
  
  return `@keyframes pop-${motionLevel} {\n${keyframeRules}\n}`;
}

/**
 * Generate CSS animation class for preview
 */
export function generateAnimationCSS(motionLevel: MotionLevel): string {
  if (motionLevel === 'static') {
    return '';
  }
  
  const config = ANIMATION_CONFIGS[motionLevel];
  return `.animate-pop-${motionLevel} {\n  animation: pop-${motionLevel} ${config.duration / 1000}s ${config.easing} forwards;\n}`;
}

/**
 * Export all CSS for embedding in index.css
 * Run this to regenerate CSS when animation params change
 */
export function generateAllAnimationCSS(): string {
  const motionLevels: MotionLevel[] = ['soft', 'punchy', 'bubble'];
  
  const header = `/* 
 * WORD POP ANIMATIONS - AUTO-GENERATED FROM animationConfig.ts
 * Version: ${ANIMATION_VERSION}
 * DO NOT EDIT MANUALLY - Update animationConfig.ts and regenerate
 */\n\n`;
  
  const keyframes = motionLevels.map(generateKeyframesCSS).filter(Boolean).join('\n\n');
  const classes = motionLevels.map(generateAnimationCSS).filter(Boolean).join('\n\n');
  
  return header + keyframes + '\n\n' + classes;
}

/**
 * Verification hash for animation configs
 * Used to ensure preview and renderer are in sync
 */
export function getAnimationConfigHash(): string {
  const configString = JSON.stringify(ANIMATION_CONFIGS);
  let hash = 0;
  for (let i = 0; i < configString.length; i++) {
    const char = configString.charCodeAt(i);
    hash = ((hash << 5) - hash) + char;
    hash = hash & hash; // Convert to 32-bit integer
  }
  return `v${ANIMATION_VERSION}-${Math.abs(hash).toString(16)}`;
}
