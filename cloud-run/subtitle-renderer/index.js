/**
 * CUSTOM SUBTITLE RENDERER
 * 
 * Pixel-perfect subtitle rendering service using Playwright.
 * Renders subtitle overlays frame-by-frame with exact CSS3 styling
 * matching the frontend preview.
 * 
 * Flow:
 * 1. Receive render config (settings, word timings, dimensions)
 * 2. Generate HTML for each frame using shared logic
 * 3. Render frames with Playwright (transparent PNG)
 * 4. Compose frames into overlay video with FFmpeg
 * 5. Upload overlay to GCS
 * 6. Return overlay URI for final composition
 */

const express = require('express');
const { chromium } = require('playwright');
const { Storage } = require('@google-cloud/storage');
const { createClient } = require('@supabase/supabase-js');
const ffmpeg = require('fluent-ffmpeg');
const fs = require('fs').promises;
const path = require('path');
const { v4: uuidv4 } = require('uuid');
const { execSync } = require('child_process');

const app = express();
app.use(express.json({ limit: '50mb' }));

const PORT = process.env.PORT || 8080;

// Initialize GCS
let storage;
try {
  const gcpCredentials = JSON.parse(process.env.GCP_SERVICE_ACCOUNT_JSON || '{}');
  storage = new Storage({ credentials: gcpCredentials });
} catch (e) {
  console.error('[SubtitleRenderer] Failed to init GCS:', e.message);
}

// Initialize Supabase for logging
const supabaseUrl = process.env.SUPABASE_URL;
const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
let supabase;
if (supabaseUrl && supabaseServiceKey) {
  supabase = createClient(supabaseUrl, supabaseServiceKey);
}

// ============================================================
// SUBTITLE STYLING LOGIC (matches src/lib/subtitleRenderer.ts)
// ============================================================

const HIGHLIGHT_COLOR_MAP = {
  electric_yellow: '#FFFF00',
  hot_pink: '#FF1493',
  lime_green: '#32CD32',
  fire_orange: '#FF6600',
  ice_blue: '#00BFFF',
  pure_white: '#FFFFFF',
  royal_purple: '#8B5CF6',
};

const GRADIENT_END_COLOR_MAP = {
  electric_yellow: '#FF8C00',
  hot_pink: '#FF00FF',
  lime_green: '#00FF7F',
  fire_orange: '#FF0000',
  ice_blue: '#00FFFF',
  pure_white: '#E0E0FF',
  royal_purple: '#FF00FF',
};

const DEFAULT_SETTINGS = {
  style_preset: 'bold_viral',
  size: 'small',
  position_offset: 10,
  emphasis_mode: 'highlight_keywords',
  highlight_color: 'electric_yellow',
  highlight_background: 'none',
  motion_level: 'soft',
  energy_level: 6,
  auto_adjust_per_platform: true,
  words_per_screen: 'phrase',
};

// ============================================================
// ANIMATION CONFIGURATION (MUST match src/lib/animationConfig.ts)
// Version: 1.0.0
// ============================================================

const ANIMATION_VERSION = '1.0.0';

const ANIMATION_CONFIGS = {
  static: {
    duration: 0,
    keyframes: [
      { percent: 0, scaleX: 1, scaleY: 1, opacity: 1 },
      { percent: 100, scaleX: 1, scaleY: 1, opacity: 1 },
    ],
    finalScale: 1,
  },
  
  soft: {
    duration: 250,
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
    keyframes: [
      { percent: 0, scaleX: 0.5, scaleY: 0.5, opacity: 0.7 },
      { percent: 15, scaleX: 1.5, scaleY: 0.9 * 1.5, opacity: 1 },  // squash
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
 * Interpolate between keyframes to get scale at a given progress
 */
function interpolateKeyframes(progress, keyframes) {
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
  
  // Handle edge cases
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
  
  // Linear interpolation between keyframes
  const range = nextKeyframe.percent - prevKeyframe.percent;
  const localProgress = (progressPercent - prevKeyframe.percent) / range;
  
  return {
    scaleX: prevKeyframe.scaleX + (nextKeyframe.scaleX - prevKeyframe.scaleX) * localProgress,
    scaleY: prevKeyframe.scaleY + (nextKeyframe.scaleY - prevKeyframe.scaleY) * localProgress,
    opacity: prevKeyframe.opacity + (nextKeyframe.opacity - prevKeyframe.opacity) * localProgress,
  };
}

/**
 * Calculate transform for a specific frame based on elapsed time since word start
 */
function getAnimationTransformAtTime(motionLevel, elapsedMs) {
  const config = ANIMATION_CONFIGS[motionLevel] || ANIMATION_CONFIGS.static;
  
  if (motionLevel === 'static' || config.duration === 0) {
    return { scaleX: 1, scaleY: 1, opacity: 1, transform: 'scale(1)' };
  }
  
  // Calculate progress (0-1), clamped at 1 after animation completes
  const progress = Math.min(1, elapsedMs / config.duration);
  
  // Interpolate keyframes at progress
  const { scaleX, scaleY, opacity } = interpolateKeyframes(progress, config.keyframes);
  
  // Generate transform string
  let transform;
  if (Math.abs(scaleX - scaleY) < 0.001) {
    transform = `scale(${scaleX.toFixed(4)})`;
  } else {
    transform = `scale(${scaleX.toFixed(4)}, ${scaleY.toFixed(4)})`;
  }
  
  return { scaleX, scaleY, opacity, transform };
}

function getTargetWordsPerPhrase(wordsPerScreen) {
  switch (wordsPerScreen) {
    case 'single': return 1;
    case 'few': return 2;
    case 'line': return 8;
    case 'phrase':
    default: return 4;
  }
}

function groupWordsIntoPhrases(wordTimings, targetWordsPerPhrase) {
  const phrases = [];
  for (let i = 0; i < wordTimings.length; i += targetWordsPerPhrase) {
    const phraseWords = wordTimings.slice(i, i + targetWordsPerPhrase);
    if (phraseWords.length > 0) {
      phrases.push({
        words: phraseWords,
        startTime: phraseWords[0].start,
        endTime: phraseWords[phraseWords.length - 1].end,
      });
    }
  }
  return phrases;
}

function getSubtitleStyling(settings, scale = 1) {
  const baseFontSizeMap = { xsmall: 36, small: 52, medium: 72, large: 96 };
  let baseFontSize = baseFontSizeMap[settings.size] || 52;

  const energyNormalized = settings.energy_level / 10;
  const energySizeMultiplier = 0.7 + (energyNormalized * 0.7);
  let fontSize = Math.round(baseFontSize * energySizeMultiplier);
  
  const outlineThickness = Math.round(2 + (energyNormalized * 6));
  const shadowOpacity = 0.4 + (energyNormalized * 0.5);
  const shadowSpread = Math.round(4 + (energyNormalized * 20));
  const baseLetterSpacing = 0.5 + (energyNormalized * 3);
  const glowIntensity = Math.round(energyNormalized * 30);

  const highlightColor = HIGHLIGHT_COLOR_MAP[settings.highlight_color] || '#FFFF00';
  const gradientEndColor = GRADIENT_END_COLOR_MAP[settings.highlight_color] || '#FF8C00';

  let fontFamily = "'Arial Black', 'Helvetica Neue', Arial, sans-serif";
  let fontWeight = '900';
  let textShadow = '';
  let letterSpacing = baseLetterSpacing;

  if (settings.style_preset === 'bold_viral') {
    fontFamily = "'Arial Black', 'Impact', sans-serif";
    fontWeight = '900';
    const outlineColor = '#000';
    const ot = outlineThickness * scale;
    const ss = shadowSpread * scale;
    textShadow = `
      ${ot}px ${ot}px 0 ${outlineColor},
      -${ot}px -${ot}px 0 ${outlineColor},
      ${ot}px -${ot}px 0 ${outlineColor},
      -${ot}px ${ot}px 0 ${outlineColor},
      0 ${ot}px 0 ${outlineColor},
      0 -${ot}px 0 ${outlineColor},
      ${ot}px 0 0 ${outlineColor},
      -${ot}px 0 0 ${outlineColor},
      ${Math.round(ot * 1.5)}px ${Math.round(ot * 1.5)}px 0 ${outlineColor},
      -${Math.round(ot * 1.5)}px -${Math.round(ot * 1.5)}px 0 ${outlineColor},
      0 0 ${ss}px rgba(0,0,0,${shadowOpacity}),
      0 ${Math.round(ss * 0.5)}px ${ss}px rgba(0,0,0,${shadowOpacity * 0.8})
    `;
    letterSpacing = baseLetterSpacing + 1.5;
  } else if (settings.style_preset === 'clean') {
    fontFamily = "'Helvetica Neue', 'Arial', sans-serif";
    fontWeight = '700';
    const ss = shadowSpread * scale;
    const gi = glowIntensity * scale;
    textShadow = `
      0 ${2 * scale}px ${Math.round(ss * 0.5)}px rgba(0,0,0,${shadowOpacity}),
      0 ${Math.round(ss * 0.4)}px ${ss}px rgba(0,0,0,${shadowOpacity * 0.6}),
      0 0 ${gi}px rgba(0,0,0,${shadowOpacity * 0.3})
    `;
  } else if (settings.style_preset === 'minimal') {
    fontFamily = "'SF Pro Display', 'Helvetica Neue', 'Arial', sans-serif";
    fontWeight = '500';
    const ss = shadowSpread * scale;
    textShadow = `0 ${1 * scale}px ${Math.round(ss * 0.25)}px rgba(0,0,0,${shadowOpacity * 0.6})`;
    letterSpacing = baseLetterSpacing * 0.5;
    fontSize = Math.round(fontSize * 0.92);
  }

  // NOTE: highlightScale is now calculated per-frame using getAnimationTransformAtTime()
  // This value is the FINAL resting scale, used for glow calculations
  let highlightFinalScale = 1;
  let highlightGlow = '';
  let highlightExtraShadow = '';

  if (settings.motion_level === 'static') {
    highlightFinalScale = 1;
  } else if (settings.motion_level === 'soft') {
    highlightFinalScale = 1.12; // matches ANIMATION_CONFIGS.soft.finalScale
    const g1 = 12 * scale;
    const g2 = 20 * scale;
    highlightGlow = `0 0 ${g1}px ${highlightColor}60, 0 0 ${g2}px ${highlightColor}30`;
    highlightExtraShadow = `0 ${2 * scale}px ${8 * scale}px rgba(0,0,0,0.4)`;
  } else if (settings.motion_level === 'punchy') {
    highlightFinalScale = 1.3; // matches ANIMATION_CONFIGS.punchy.finalScale
    const g1 = 20 * scale;
    const g2 = 40 * scale;
    const g3 = 60 * scale;
    const g4 = 80 * scale;
    highlightGlow = `
      0 0 ${g1}px ${highlightColor},
      0 0 ${g2}px ${highlightColor}90,
      0 0 ${g3}px ${highlightColor}60,
      0 0 ${g4}px ${highlightColor}30
    `;
    highlightExtraShadow = `0 ${4 * scale}px ${16 * scale}px rgba(0,0,0,0.6), 0 ${8 * scale}px ${24 * scale}px rgba(0,0,0,0.4)`;
  } else if (settings.motion_level === 'bubble') {
    highlightFinalScale = 1.25; // matches ANIMATION_CONFIGS.bubble.finalScale
    const g1 = 18 * scale;
    const g2 = 30 * scale;
    highlightGlow = `0 0 ${g1}px ${highlightColor}55, 0 0 ${g2}px ${highlightColor}30`;
    highlightExtraShadow = `0 ${3 * scale}px ${12 * scale}px rgba(0,0,0,0.4)`;
  }

  let highlightBackground = '';
  let highlightPadding = '';
  let highlightBorderRadius = '';
  let highlightBoxShadow = '';

  if (settings.highlight_background === 'solid') {
    highlightBackground = highlightColor;
    const padV = 8 * scale;
    const padH = 16 * scale;
    const br = 12 * scale;
    highlightPadding = `${padV}px ${padH}px`;
    highlightBorderRadius = `${br}px`;
    highlightBoxShadow = `0 ${4 * scale}px ${12 * scale}px ${highlightColor}50, 0 ${2 * scale}px ${4 * scale}px rgba(0,0,0,0.3)`;
  } else if (settings.highlight_background === 'gradient') {
    highlightBackground = `linear-gradient(135deg, ${highlightColor} 0%, ${gradientEndColor} 100%)`;
    const padV = 8 * scale;
    const padH = 18 * scale;
    const br = 14 * scale;
    highlightPadding = `${padV}px ${padH}px`;
    highlightBorderRadius = `${br}px`;
    highlightBoxShadow = `0 0 ${20 * scale}px ${highlightColor}70, 0 ${4 * scale}px ${16 * scale}px ${gradientEndColor}50, 0 ${2 * scale}px ${6 * scale}px rgba(0,0,0,0.4)`;
  }

  // Calculate regular text color from settings
  const regularTextColor = settings.text_color === 'black' ? '#000000' : '#FFFFFF';
  
  // Calculate text stroke shadow (uses text-shadow for cross-browser compatibility)
  let textStrokeShadow = '';
  if (settings.text_stroke) {
    const strokeColor = settings.text_color === 'black' ? '#FFFFFF' : '#000000';
    const sw = 1.5 * scale; // stroke width scaled
    textStrokeShadow = `${sw}px 0 0 ${strokeColor}, -${sw}px 0 0 ${strokeColor}, 0 ${sw}px 0 ${strokeColor}, 0 -${sw}px 0 ${strokeColor}, ${sw}px ${sw}px 0 ${strokeColor}, -${sw}px -${sw}px 0 ${strokeColor}, ${sw}px -${sw}px 0 ${strokeColor}, -${sw}px ${sw}px 0 ${strokeColor}`;
  }
  
  // Calculate highlight text stroke shadow  
  let highlightTextStrokeShadow = '';
  if (settings.text_stroke) {
    const strokeColor = settings.highlight_text_color === 'black' ? '#FFFFFF' : '#000000';
    const sw = 1.5 * scale;
    highlightTextStrokeShadow = `${sw}px 0 0 ${strokeColor}, -${sw}px 0 0 ${strokeColor}, 0 ${sw}px 0 ${strokeColor}, 0 -${sw}px 0 ${strokeColor}, ${sw}px ${sw}px 0 ${strokeColor}, -${sw}px -${sw}px 0 ${strokeColor}, ${sw}px -${sw}px 0 ${strokeColor}, -${sw}px ${sw}px 0 ${strokeColor}`;
  }

  return {
    fontSize: fontSize * scale,
    fontFamily,
    fontWeight,
    textShadow,
    letterSpacing: letterSpacing * scale,
    highlightColor,
    highlightFinalScale, // renamed from highlightScale
    highlightGlow,
    highlightExtraShadow,
    highlightBackground,
    highlightPadding,
    highlightBorderRadius,
    highlightBoxShadow,
    gradientEndColor,
    regularTextColor,
    textStrokeShadow,
    highlightTextStrokeShadow,
    useHighlight: settings.emphasis_mode === 'highlight_keywords',
    useBackgroundHighlight: settings.highlight_background !== 'none',
  };
}

function calculateBottomPosition(positionOffset) {
  return 10 + ((positionOffset - 5) / 30) * 30;
}

function getHighlightTextColor(settings, hasBackground) {
  if (!hasBackground) return HIGHLIGHT_COLOR_MAP[settings.highlight_color];
  // Use the user's explicit highlight text color setting (matches frontend exactly)
  return settings.highlight_text_color === 'black' ? '#000000' : '#FFFFFF';
}

function getActiveSubtitleAtTime(time, phrases) {
  for (let phraseIdx = 0; phraseIdx < phrases.length; phraseIdx++) {
    const phrase = phrases[phraseIdx];
    if (time >= phrase.startTime && time < phrase.endTime) {
      for (let wordIdx = 0; wordIdx < phrase.words.length; wordIdx++) {
        const word = phrase.words[wordIdx];
        if (time >= word.start && time < word.end) {
          return { phraseIndex: phraseIdx, wordIndexInPhrase: wordIdx, phrase };
        }
      }
      for (let wordIdx = phrase.words.length - 1; wordIdx >= 0; wordIdx--) {
        if (time >= phrase.words[wordIdx].start) {
          return { phraseIndex: phraseIdx, wordIndexInPhrase: wordIdx, phrase };
        }
      }
      return { phraseIndex: phraseIdx, wordIndexInPhrase: 0, phrase };
    }
  }
  return null;
}

// ============================================================
// HTML GENERATION (with frame-accurate animation transforms)
// ============================================================

/**
 * Generate HTML for a single subtitle frame with pixel-perfect animation.
 * 
 * @param {number} width - Video width in pixels
 * @param {number} height - Video height in pixels
 * @param {object} settings - Subtitle settings
 * @param {object} styling - Computed styling from getSubtitleStyling
 * @param {number} bottomPosition - CSS bottom percentage
 * @param {object|null} phrase - Current phrase with words array
 * @param {number} wordIndexInPhrase - Index of highlighted word
 * @param {number} currentTime - Current frame time in seconds
 */
function generateSubtitleFrameHTML(width, height, settings, styling, bottomPosition, phrase, wordIndexInPhrase, currentTime) {
  if (!phrase || phrase.words.length === 0) {
    return `
      <!DOCTYPE html>
      <html>
      <head><style>* { margin: 0; padding: 0; } body { width: ${width}px; height: ${height}px; background: transparent; }</style></head>
      <body></body>
      </html>
    `;
  }

  const highlightTextColor = getHighlightTextColor(settings, styling.useBackgroundHighlight);
  const lineHeight = 1.3;
  // Pure proportional gap - matches frontend SubtitlePreview.tsx exactly for WYSIWYG
  const gap = styling.fontSize * 0.25;
  const padding = 40 * (width / 1080);

  // Z-INDEX LAYERING: Ensures highlight always appears above non-active words
  // Required layer order: background words (z:1) → highlight (z:10) → active word text (top)
  const wordSpans = phrase.words.map((wordTiming, index) => {
    const isHighlighted = styling.useHighlight && index === wordIndexInPhrase;
    // GPU optimization for crisp scaled text - applied to all words for consistency
    // Position relative and z-index ensure proper stacking order
    const styles = [
      `display: inline-block`,
      `position: relative`,
      `z-index: ${isHighlighted ? 10 : 1}`,
      `will-change: transform`,
      `backface-visibility: hidden`,
      `-webkit-font-smoothing: antialiased`,
      `transform: translateZ(0)`
    ];
    
    // Add isolation for highlighted word to create new stacking context
    if (isHighlighted) {
      styles.push(`isolation: isolate`);
      styles.push(`color: ${styling.useBackgroundHighlight ? highlightTextColor : styling.highlightColor}`);
      if (styling.useBackgroundHighlight) {
        styles.push(`background: ${styling.highlightBackground}`);
        styles.push(`padding: ${styling.highlightPadding}`);
        styles.push(`border-radius: ${styling.highlightBorderRadius}`);
        styles.push(`box-shadow: ${styling.highlightBoxShadow}`);
        // Background highlight: base shadow + extra shadow + stroke shadow (matches frontend)
        const shadowParts = [styling.textShadow, styling.highlightExtraShadow];
        if (styling.highlightTextStrokeShadow) shadowParts.push(styling.highlightTextStrokeShadow);
        styles.push(`text-shadow: ${shadowParts.join(', ')}`);
      } else {
        // Text-only highlight: base shadow + glow + extra shadow (no stroke - keeps vibrant color)
        styles.push(`text-shadow: ${styling.textShadow}, ${styling.highlightGlow}, ${styling.highlightExtraShadow}`);
      }
      
      // Calculate frame-accurate animation transform
      const wordStartTime = wordTiming.start;
      const elapsedMs = (currentTime - wordStartTime) * 1000;
      const animTransform = getAnimationTransformAtTime(settings.motion_level, elapsedMs);
      
      // Override base transform with animation scale + translateZ for GPU acceleration
      styles[6] = `transform: ${animTransform.transform} translateZ(0)`;
      
      // Dynamic margin calculation - matches frontend getHighlightMargin() exactly
      // Uses styling.highlightFinalScale (final/max scale) not current animation scale
      const currentScale = styling.highlightFinalScale || 1;
      const scaleExtra = currentScale > 1 
        ? (currentScale - 1) * styling.fontSize * 0.4
        : 0;
      const bgExtra = styling.useBackgroundHighlight 
        ? styling.fontSize * 0.15 
        : 0;
      const highlightMargin = Math.round(scaleExtra + bgExtra);
      if (highlightMargin > 0) {
        styles.push(`margin: 0 ${highlightMargin}px`);
      }
      
      // Apply opacity if animation affects it (e.g., bubble starts at 0.7)
      if (animTransform.opacity < 1) {
        styles.push(`opacity: ${animTransform.opacity.toFixed(2)}`);
      }
    } else {
      // Regular text: use regularTextColor and stroke shadow (matches frontend exactly)
      styles.push(`color: ${styling.regularTextColor}`);
      if (styling.textStrokeShadow) {
        styles.push(`text-shadow: ${styling.textShadow}, ${styling.textStrokeShadow}`);
      }
    }

    return `<span style="${styles.join('; ')}">${wordTiming.word}</span>`;
  }).join('');

  return `
    <!DOCTYPE html>
    <html>
    <head>
      <meta charset="UTF-8">
      <style>
        * { margin: 0; padding: 0; box-sizing: border-box; }
        body { 
          width: ${width}px; 
          height: ${height}px; 
          background: transparent;
          overflow: hidden;
        }
        .subtitle-container {
          position: absolute;
          left: 0;
          right: 0;
          bottom: ${bottomPosition}%;
          display: flex;
          justify-content: center;
          padding: 0 ${padding}px;
        }
        .subtitle-text {
          display: flex;
          flex-wrap: wrap;
          justify-content: center;
          align-items: center;
          gap: ${gap}px;
          font-family: ${styling.fontFamily};
          font-weight: ${styling.fontWeight};
          font-size: ${styling.fontSize}px;
          letter-spacing: ${styling.letterSpacing}px;
          text-shadow: ${styling.textShadow};
          color: ${styling.regularTextColor};
          line-height: ${lineHeight};
          max-width: 90%;
        }
      </style>
    </head>
    <body>
      <div class="subtitle-container">
        <div class="subtitle-text">${wordSpans}</div>
      </div>
    </body>
    </html>
  `;
}

// ============================================================
// MAIN RENDER ENDPOINT
// ============================================================

app.post('/render', async (req, res) => {
  const requestId = uuidv4().substring(0, 8);
  const startTime = Date.now();
  
  console.log(`[${requestId}] Subtitle render request received`);
  
  try {
    const { 
      projectId,
      editPlanId,
      outputId,
      settings: rawSettings,
      wordTimings,
      width = 1080,
      height = 1920,
      fps = 30,
      duration,
      bucketName = 'viralnow-subtitle-overlays'
    } = req.body;

    // Validate required fields
    if (!wordTimings || !Array.isArray(wordTimings) || wordTimings.length === 0) {
      return res.status(400).json({ error: 'Missing or invalid wordTimings' });
    }
    if (!duration || duration <= 0) {
      return res.status(400).json({ error: 'Missing or invalid duration' });
    }

    // Merge settings with defaults
    const settings = { ...DEFAULT_SETTINGS, ...(rawSettings || {}) };
    
    console.log(`[${requestId}] Config: ${width}x${height} @ ${fps}fps, duration: ${duration}s`);
    console.log(`[${requestId}] Settings:`, JSON.stringify(settings));
    console.log(`[${requestId}] Word timings: ${wordTimings.length} words`);

    // Create work directory
    const workDir = `/tmp/${requestId}`;
    const framesDir = `${workDir}/frames`;
    await fs.mkdir(framesDir, { recursive: true });

    // Group words into phrases
    const targetWordsPerPhrase = getTargetWordsPerPhrase(settings.words_per_screen);
    const phrases = groupWordsIntoPhrases(wordTimings, targetWordsPerPhrase);
    console.log(`[${requestId}] Grouped into ${phrases.length} phrases (${targetWordsPerPhrase} words/phrase)`);

    // Calculate styling and position
    const styling = getSubtitleStyling(settings, 1); // scale=1 for full resolution
    const bottomPosition = calculateBottomPosition(settings.position_offset);

    // Save render snapshot for reproducibility
    const snapshot = {
      version: '1.0.0',
      timestamp: new Date().toISOString(),
      requestId,
      config: { width, height, fps, duration },
      settings,
      wordTimings,
      phrases,
    };
    await fs.writeFile(`${workDir}/snapshot.json`, JSON.stringify(snapshot, null, 2));
    console.log(`[${requestId}] Saved render snapshot`);

    // Launch Playwright browser
    console.log(`[${requestId}] Launching Chromium...`);
    const browser = await chromium.launch({
      args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'],
    });
    const context = await browser.newContext({
      viewport: { width, height },
      deviceScaleFactor: 1,
    });
    const page = await context.newPage();

    // Calculate total frames
    const totalFrames = Math.ceil(duration * fps);
    console.log(`[${requestId}] Rendering ${totalFrames} frames...`);

    // Render frames
    const sampleFrames = []; // Save a few sample frames for debugging
    let lastPhraseIdx = -1;
    let lastWordIdx = -1;
    let frameCount = 0;
    
    for (let frameIndex = 0; frameIndex < totalFrames; frameIndex++) {
      const time = frameIndex / fps;
      const active = getActiveSubtitleAtTime(time, phrases);
      
      // Only render frames where subtitles are visible and changed
      const phraseIdx = active ? active.phraseIndex : -1;
      const wordIdx = active ? active.wordIndexInPhrase : -1;
      
      const html = generateSubtitleFrameHTML(
        width, height, settings, styling, bottomPosition,
        active ? active.phrase : null,
        wordIdx,
        time  // Pass current time for frame-accurate animation calculation
      );
      
      await page.setContent(html, { waitUntil: 'domcontentloaded' });
      
      const framePath = `${framesDir}/frame_${String(frameIndex).padStart(6, '0')}.png`;
      await page.screenshot({ 
        path: framePath, 
        omitBackground: true,
        type: 'png'
      });
      
      frameCount++;
      
      // Save sample frames (first, middle, last with subtitles)
      if (active && (frameIndex === 0 || frameIndex === Math.floor(totalFrames / 2) || frameIndex === totalFrames - 1)) {
        sampleFrames.push({ frameIndex, time, framePath });
      }
      
      // Log progress every 10%
      if (frameIndex % Math.max(1, Math.floor(totalFrames / 10)) === 0) {
        console.log(`[${requestId}] Progress: ${Math.round((frameIndex / totalFrames) * 100)}%`);
      }
      
      lastPhraseIdx = phraseIdx;
      lastWordIdx = wordIdx;
    }

    await browser.close();
    console.log(`[${requestId}] Rendered ${frameCount} frames`);

    // Compose frames into video with FFmpeg
    const overlayPath = `${workDir}/subtitle_overlay.webm`;
    console.log(`[${requestId}] Composing overlay video...`);

    await new Promise((resolve, reject) => {
      ffmpeg()
        .input(`${framesDir}/frame_%06d.png`)
        .inputFPS(fps)
        .outputOptions([
          '-c:v libvpx-vp9',
          '-pix_fmt yuva420p', // With alpha channel
          '-b:v 2M',
          '-auto-alt-ref 0',
        ])
        .output(overlayPath)
        .on('start', (cmd) => console.log(`[${requestId}] FFmpeg command:`, cmd))
        .on('progress', (p) => {
          if (p.percent) console.log(`[${requestId}] FFmpeg progress: ${Math.round(p.percent)}%`);
        })
        .on('end', resolve)
        .on('error', reject)
        .run();
    });

    console.log(`[${requestId}] Overlay video created`);

    // Upload to GCS
    let overlayGcsUri = null;
    if (storage) {
      const overlayFileName = `${projectId || 'unknown'}/${editPlanId || requestId}/subtitle_overlay_${requestId}.webm`;
      const bucket = storage.bucket(bucketName);
      
      await bucket.upload(overlayPath, {
        destination: overlayFileName,
        metadata: {
          contentType: 'video/webm',
          metadata: {
            requestId,
            projectId,
            editPlanId,
            outputId,
            fps: fps.toString(),
            duration: duration.toString(),
          },
        },
      });
      
      overlayGcsUri = `gs://${bucketName}/${overlayFileName}`;
      console.log(`[${requestId}] Uploaded to: ${overlayGcsUri}`);

      // Upload snapshot and sample frames for debugging
      await bucket.upload(`${workDir}/snapshot.json`, {
        destination: `${projectId || 'unknown'}/${editPlanId || requestId}/snapshot_${requestId}.json`,
      });
      
      for (const sample of sampleFrames) {
        await bucket.upload(sample.framePath, {
          destination: `${projectId || 'unknown'}/${editPlanId || requestId}/sample_frame_${sample.frameIndex}.png`,
        });
      }
    }

    // Cleanup
    await fs.rm(workDir, { recursive: true, force: true });

    const elapsed = Date.now() - startTime;
    console.log(`[${requestId}] Complete in ${(elapsed / 1000).toFixed(1)}s`);

    res.json({
      success: true,
      requestId,
      overlayGcsUri,
      frameCount,
      duration,
      fps,
      elapsedMs: elapsed,
      snapshotId: requestId,
    });

  } catch (error) {
    console.error(`[${requestId}] Error:`, error);
    res.status(500).json({
      error: 'Render failed',
      message: error.message,
      requestId,
    });
  }
});

// ============================================================
// STARTUP VALIDATION - HARD FAIL IF FFMPEG NOT AVAILABLE
// ============================================================

let FFMPEG_PATH = null;
let FFMPEG_VERSION_LINE = null;

function validateFFmpegOrDie(serviceName) {
  console.log(`[${serviceName}] ========== STARTUP VALIDATION ==========`);
  console.log(`[${serviceName}] GIT_SHA: ${process.env.GIT_SHA || 'unknown'}`);
  console.log(`[${serviceName}] K_REVISION: ${process.env.K_REVISION || 'unknown'}`);
  console.log(`[${serviceName}] PATH: ${process.env.PATH}`);
  console.log(`[${serviceName}] Node: ${process.version}`);
  
  try {
    const osInfo = execSync('uname -a', { encoding: 'utf8', timeout: 5000 }).trim();
    console.log(`[${serviceName}] OS: ${osInfo}`);
  } catch (e) {
    console.log(`[${serviceName}] OS: (unavailable)`);
  }

  const candidates = ["/usr/bin/ffmpeg", "/usr/local/bin/ffmpeg", "ffmpeg"];

  for (const bin of candidates) {
    try {
      const out = execSync(`${bin} -version`, { encoding: "utf8", timeout: 10000 });
      const versionLine = out.split("\n")[0];
      console.log(`[${serviceName}] ✅ FFmpeg OK via "${bin}"`);
      console.log(`[${serviceName}] ✅ ${versionLine}`);
      FFMPEG_PATH = bin;
      FFMPEG_VERSION_LINE = versionLine;
      return;
    } catch (e) {
      console.log(`[${serviceName}] FFmpeg check failed for "${bin}": ${e.message}`);
    }
  }

  console.error(`[${serviceName}] ❌ FATAL: FFmpeg not runnable in this container`);
  process.exit(1);
}

// VALIDATE BEFORE SERVER STARTS
validateFFmpegOrDie('SubtitleRenderer');

// Health check
app.get('/health', (req, res) => {
  res.json({ 
    status: 'healthy', 
    service: 'subtitle-renderer', 
    version: '1.0.0',
    gitSha: process.env.GIT_SHA || 'unknown',
    revision: process.env.K_REVISION || 'unknown',
    ffmpegPath: FFMPEG_PATH,
    ffmpegVersionLine: FFMPEG_VERSION_LINE
  });
});

// Start server
app.listen(PORT, () => {
  console.log(`[SubtitleRenderer] Started on port ${PORT}`);
  console.log(`[SubtitleRenderer] GCS configured: ${!!storage}`);
  console.log(`[SubtitleRenderer] Supabase configured: ${!!supabase}`);
});
