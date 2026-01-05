/**
 * SHARED SUBTITLE RENDERER MODULE
 * 
 * Single source of truth for subtitle styling used by:
 * - SubtitlePreview.tsx (live preview)
 * - Cloud Run subtitle renderer (export)
 * 
 * This ensures pixel-perfect WYSIWYG parity between preview and export.
 */

// ============================================================
// TYPES
// ============================================================

export interface SubtitleSettings {
  style_preset: 'clean' | 'bold_viral' | 'minimal';
  size: 'xsmall' | 'small' | 'medium' | 'large';
  position_offset: number;
  emphasis_mode: 'plain' | 'highlight_keywords';
  highlight_color: 'electric_yellow' | 'hot_pink' | 'lime_green' | 'fire_orange' | 'ice_blue' | 'pure_white' | 'royal_purple';
  highlight_background: 'none' | 'solid' | 'gradient';
  motion_level: 'static' | 'soft' | 'punchy' | 'bubble';
  energy_level: number;
  auto_adjust_per_platform: boolean;
  words_per_screen: 'single' | 'few' | 'phrase' | 'line';
  text_color: 'white' | 'black';
  highlight_text_color: 'white' | 'black';
  text_stroke: boolean;
}

export interface WordTiming {
  word: string;
  start: number;  // seconds
  end: number;    // seconds
}

export interface SubtitlePhrase {
  words: WordTiming[];
  startTime: number;
  endTime: number;
}

export interface SubtitleStyling {
  fontSize: number;
  fontFamily: string;
  fontWeight: string;
  textShadow: string;
  letterSpacing: number;
  highlightColor: string;
  highlightScale: number;
  highlightGlow: string;
  highlightExtraShadow: string;
  highlightBackground: string;
  highlightPadding: string;
  highlightBorderRadius: string;
  highlightBoxShadow: string;
  gradientEndColor: string;
  useHighlight: boolean;
  useBackgroundHighlight: boolean;
}

export interface RenderConfig {
  width: number;
  height: number;
  fps: number;
  settings: SubtitleSettings;
  wordTimings: WordTiming[];
}

export interface FrameRenderData {
  frameIndex: number;
  time: number;
  currentPhraseIndex: number;
  currentWordIndexInPhrase: number;
  phrase: WordTiming[];  // Array of word timings for current phrase
  styling: SubtitleStyling;
  bottomPosition: number;
}

// ============================================================
// COLOR MAPS - Exact same as backend, single source of truth
// ============================================================

export const HIGHLIGHT_COLOR_MAP: Record<SubtitleSettings['highlight_color'], string> = {
  electric_yellow: '#FFFF00',
  hot_pink: '#FF1493',
  lime_green: '#32CD32',
  fire_orange: '#FF6600',
  ice_blue: '#00BFFF',
  pure_white: '#FFFFFF',
  royal_purple: '#8B5CF6',
};

export const GRADIENT_END_COLOR_MAP: Record<SubtitleSettings['highlight_color'], string> = {
  electric_yellow: '#FF8C00',
  hot_pink: '#FF00FF',
  lime_green: '#00FF7F',
  fire_orange: '#FF0000',
  ice_blue: '#00FFFF',
  pure_white: '#E0E0FF',
  royal_purple: '#FF00FF',
};

// Reference video dimensions
export const VIDEO_DIMENSIONS = {
  '9:16': { width: 1080, height: 1920 },
  '16:9': { width: 1920, height: 1080 },
  '1:1': { width: 1080, height: 1080 },
  '4:3': { width: 1440, height: 1080 },
  '3:4': { width: 1080, height: 1440 },
} as const;

// Default subtitle settings
export const DEFAULT_SUBTITLE_SETTINGS: SubtitleSettings = {
  style_preset: 'clean',
  size: 'medium',
  position_offset: 10,
  emphasis_mode: 'highlight_keywords',
  highlight_color: 'royal_purple',
  highlight_background: 'gradient',
  motion_level: 'punchy',
  energy_level: 5,
  auto_adjust_per_platform: true,
  words_per_screen: 'phrase',
  text_color: 'white',
  highlight_text_color: 'white',
  text_stroke: true,
};

// ============================================================
// WORD GROUPING - Exact backend logic
// ============================================================

export function getTargetWordsPerPhrase(wordsPerScreen: SubtitleSettings['words_per_screen']): number {
  switch (wordsPerScreen) {
    case 'single': return 1;
    case 'few': return 2;
    case 'line': return 8;
    case 'phrase':
    default: return 4;
  }
}

export function groupWordsIntoPhrases(wordTimings: WordTiming[], targetWordsPerPhrase: number): SubtitlePhrase[] {
  const phrases: SubtitlePhrase[] = [];
  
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

// ============================================================
// STYLING CALCULATION - Single source of truth
// ============================================================

/**
 * Calculate subtitle styling based on settings and scale factor.
 * This is THE authoritative styling function used by both preview and export.
 * 
 * @param settings - Subtitle customization settings
 * @param scale - Scale factor (1.0 for full resolution, <1 for preview)
 */
export function getSubtitleStyling(settings: SubtitleSettings, scale: number = 1): SubtitleStyling {
  // ============================================================
  // SIZE: Base font sizes for 1080p width
  // ============================================================
  const baseFontSizeMap: Record<string, number> = {
    xsmall: 36,
    small: 52,
    medium: 72,
    large: 96,
  };
  let baseFontSize = baseFontSizeMap[settings.size] || 52;

  // ============================================================
  // ENERGY LEVEL: Affects multiple visual properties (0-10)
  // ============================================================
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

  // ============================================================
  // STYLE PRESET: Font and shadow configuration
  // ============================================================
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

  // ============================================================
  // MOTION LEVEL: Scale and glow for highlighted word
  // ============================================================
  let highlightScale = 1;
  let highlightGlow = '';
  let highlightExtraShadow = '';

  if (settings.motion_level === 'static') {
    highlightScale = 1;
    highlightGlow = '';
    highlightExtraShadow = '';
  } else if (settings.motion_level === 'soft') {
    highlightScale = 1.15;
    const g1 = 12 * scale;
    const g2 = 20 * scale;
    highlightGlow = `0 0 ${g1}px ${highlightColor}60, 0 0 ${g2}px ${highlightColor}30`;
    highlightExtraShadow = `0 ${2 * scale}px ${8 * scale}px rgba(0,0,0,0.4)`;
  } else if (settings.motion_level === 'punchy') {
    highlightScale = 1.35;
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
    highlightScale = 1.25;
    const g1 = 18 * scale;
    const g2 = 30 * scale;
    highlightGlow = `0 0 ${g1}px ${highlightColor}55, 0 0 ${g2}px ${highlightColor}30`;
    highlightExtraShadow = `0 ${3 * scale}px ${12 * scale}px rgba(0,0,0,0.4)`;
  }

  // ============================================================
  // HIGHLIGHT BACKGROUND: Solid or gradient backgrounds
  // ============================================================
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

  return {
    fontSize: fontSize * scale,
    fontFamily,
    fontWeight,
    textShadow,
    letterSpacing: letterSpacing * scale,
    highlightColor,
    highlightScale,
    highlightGlow,
    highlightExtraShadow,
    highlightBackground,
    highlightPadding,
    highlightBorderRadius,
    highlightBoxShadow,
    gradientEndColor,
    useHighlight: settings.emphasis_mode === 'highlight_keywords',
    useBackgroundHighlight: settings.highlight_background !== 'none',
  };
}

// ============================================================
// POSITION CALCULATION
// ============================================================

/**
 * Calculate bottom position percentage from position_offset setting
 * @param positionOffset - Value from 5-35
 * @returns CSS bottom percentage (10%-40%)
 */
export function calculateBottomPosition(positionOffset: number): number {
  return 10 + ((positionOffset - 5) / 30) * 30;
}

// ============================================================
// FRAME CALCULATION FOR EXPORT
// ============================================================

/**
 * Calculate which phrase and word are active at a given time
 */
export function getActiveSubtitleAtTime(
  time: number,
  phrases: SubtitlePhrase[]
): { phraseIndex: number; wordIndexInPhrase: number; phrase: SubtitlePhrase } | null {
  for (let phraseIdx = 0; phraseIdx < phrases.length; phraseIdx++) {
    const phrase = phrases[phraseIdx];
    
    // Check if time falls within this phrase
    if (time >= phrase.startTime && time < phrase.endTime) {
      // Find which word in the phrase is active
      for (let wordIdx = 0; wordIdx < phrase.words.length; wordIdx++) {
        const word = phrase.words[wordIdx];
        if (time >= word.start && time < word.end) {
          return { phraseIndex: phraseIdx, wordIndexInPhrase: wordIdx, phrase };
        }
      }
      // If between words in phrase, use last spoken word
      for (let wordIdx = phrase.words.length - 1; wordIdx >= 0; wordIdx--) {
        if (time >= phrase.words[wordIdx].start) {
          return { phraseIndex: phraseIdx, wordIndexInPhrase: wordIdx, phrase };
        }
      }
      // Default to first word of phrase
      return { phraseIndex: phraseIdx, wordIndexInPhrase: 0, phrase };
    }
  }
  
  return null;
}

/**
 * Get text color for highlighted word based on settings
 * When background is used, uses highlight_text_color setting
 * When no background, uses the highlight color (the accent color itself)
 */
export function getHighlightTextColor(settings: SubtitleSettings, hasBackground: boolean): string {
  if (!hasBackground) return HIGHLIGHT_COLOR_MAP[settings.highlight_color];
  // Use the user's explicit highlight text color setting
  return settings.highlight_text_color === 'black' ? '#000000' : '#FFFFFF';
}

/**
 * Get regular text color based on settings
 */
export function getTextColor(settings: SubtitleSettings): string {
  return settings.text_color === 'black' ? '#000000' : '#FFFFFF';
}

/**
 * Generate text-shadow based stroke for visibility on varying backgrounds.
 * Uses text-shadow instead of -webkit-text-stroke to avoid eating into the text fill.
 * Returns a contrasting color stroke (white for black text, black for white text)
 */
export function getTextStrokeShadow(settings: SubtitleSettings, scale: number = 1): string {
  if (!settings.text_stroke) return '';
  const strokeColor = settings.text_color === 'black' ? '#FFFFFF' : '#000000';
  const sw = Math.max(1, Math.round(1.5 * scale));
  // 8-direction stroke using text-shadow for crisp outline without affecting inner fill
  return `
    ${sw}px 0 0 ${strokeColor},
    -${sw}px 0 0 ${strokeColor},
    0 ${sw}px 0 ${strokeColor},
    0 -${sw}px 0 ${strokeColor},
    ${sw}px ${sw}px 0 ${strokeColor},
    -${sw}px -${sw}px 0 ${strokeColor},
    ${sw}px -${sw}px 0 ${strokeColor},
    -${sw}px ${sw}px 0 ${strokeColor}
  `;
}

/**
 * Generate text-shadow based stroke for highlighted text visibility.
 * Uses text-shadow instead of -webkit-text-stroke to avoid eating into the text fill.
 * Returns a contrasting color stroke based on highlight_text_color
 */
export function getHighlightTextStrokeShadow(settings: SubtitleSettings, scale: number = 1): string {
  if (!settings.text_stroke) return '';
  const strokeColor = settings.highlight_text_color === 'black' ? '#FFFFFF' : '#000000';
  const sw = Math.max(1, Math.round(1.5 * scale));
  // 8-direction stroke using text-shadow for crisp outline without affecting inner fill
  return `
    ${sw}px 0 0 ${strokeColor},
    -${sw}px 0 0 ${strokeColor},
    0 ${sw}px 0 ${strokeColor},
    0 -${sw}px 0 ${strokeColor},
    ${sw}px ${sw}px 0 ${strokeColor},
    -${sw}px -${sw}px 0 ${strokeColor},
    ${sw}px -${sw}px 0 ${strokeColor},
    -${sw}px ${sw}px 0 ${strokeColor}
  `;
}

/**
 * Generate CSS animation keyframes for word pop effects
 */
export function getPopAnimationCSS(motionLevel: SubtitleSettings['motion_level']): string {
  switch (motionLevel) {
    case 'soft':
      return `
        @keyframes pop-soft {
          0% { transform: scale(1); }
          50% { transform: scale(1.15); }
          100% { transform: scale(1.15); }
        }
      `;
    case 'punchy':
      return `
        @keyframes pop-punchy {
          0% { transform: scale(1); }
          30% { transform: scale(1.35); }
          100% { transform: scale(1.35); }
        }
      `;
    case 'bubble':
      return `
        @keyframes pop-bubble {
          0% { transform: scale(0.5); }
          40% { transform: scale(1.5); }
          60% { transform: scale(1.1); }
          80% { transform: scale(1.3); }
          100% { transform: scale(1.25); }
        }
      `;
    default:
      return '';
  }
}

/**
 * Get animation duration for motion level
 */
export function getAnimationDuration(motionLevel: SubtitleSettings['motion_level']): number {
  switch (motionLevel) {
    case 'soft': return 200; // ms
    case 'punchy': return 150;
    case 'bubble': return 400;
    default: return 0;
  }
}

// ============================================================
// HTML GENERATION FOR PLAYWRIGHT RENDERING
// ============================================================

/**
 * Generate the complete HTML for a single subtitle frame.
 * This is used by Playwright to render each frame identically to the preview.
 */
export function generateSubtitleFrameHTML(
  config: RenderConfig,
  frameData: FrameRenderData
): string {
  const { width, height, settings } = config;
  const { phrase, currentWordIndexInPhrase, styling, bottomPosition } = frameData;
  
  if (!phrase || phrase.length === 0) {
    // Empty frame - transparent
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
        </style>
      </head>
      <body></body>
      </html>
    `;
  }

  const highlightTextColor = getHighlightTextColor(settings, styling.useBackgroundHighlight);
  const regularTextColor = getTextColor(settings);
  const regularTextStrokeShadow = getTextStrokeShadow(settings, 1);
  const highlightTextStrokeShadow = getHighlightTextStrokeShadow(settings, 1);
  const lineHeight = 1.3;
  // Word gap: use fontSize-relative spacing for consistent visual gaps
  const gap = Math.max(styling.fontSize * 0.2, 8 * (width / 1080));
  const padding = Math.max(4, 40 * (width / 1080));

  // Build word spans
  const wordSpans = phrase.map((wordTiming, index) => {
    const isHighlighted = styling.useHighlight && index === currentWordIndexInPhrase;
    
    // GPU optimization for crisp scaled text - applied to all words for consistency
    const wordStyles: string[] = [
      `display: inline-block`,
      `will-change: transform`,
      `backface-visibility: hidden`,
      `-webkit-font-smoothing: antialiased`,
      `transform: translateZ(0)`
    ];
    
    if (isHighlighted) {
      wordStyles.push(`color: ${styling.useBackgroundHighlight ? highlightTextColor : styling.highlightColor}`);
      
      if (styling.useBackgroundHighlight) {
        wordStyles.push(`background: ${styling.highlightBackground}`);
        wordStyles.push(`padding: ${styling.highlightPadding}`);
        wordStyles.push(`border-radius: ${styling.highlightBorderRadius}`);
        wordStyles.push(`box-shadow: ${styling.highlightBoxShadow}`);
        // Combine base shadow, extra shadow, and stroke shadow
        const strokePart = highlightTextStrokeShadow ? `, ${highlightTextStrokeShadow}` : '';
        wordStyles.push(`text-shadow: ${styling.textShadow}, ${styling.highlightExtraShadow}${strokePart}`);
      } else {
        // Text-only highlight - no stroke shadow for colored text to keep it vibrant
        wordStyles.push(`text-shadow: ${styling.textShadow}, ${styling.highlightGlow}, ${styling.highlightExtraShadow}`);
      }
      
      // Override base transform with scale + translateZ for GPU acceleration
      wordStyles[4] = `transform: scale(${styling.highlightScale}) translateZ(0)`;
      
      // Add horizontal margin to prevent overlap when scaled or has background
      const scaleExtra = styling.highlightScale > 1 
        ? (styling.highlightScale - 1) * styling.fontSize * 0.4 
        : 0;
      const bgExtra = styling.useBackgroundHighlight 
        ? styling.fontSize * 0.15 
        : 0;
      const scaleMargin = Math.round(scaleExtra + bgExtra);
      if (scaleMargin > 0) {
        wordStyles.push(`margin: 0 ${scaleMargin}px`);
      }
    } else {
      wordStyles.push(`color: ${regularTextColor}`);
      // Apply regular text stroke as shadow - append to existing text-shadow
      if (regularTextStrokeShadow) {
        wordStyles.push(`text-shadow: ${styling.textShadow}, ${regularTextStrokeShadow}`);
      }
    }

    return `<span style="${wordStyles.join('; ')}">${wordTiming.word}</span>`;
  }).join('\n      ');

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
          color: ${regularTextColor};
          line-height: ${lineHeight};
          max-width: 90%;
        }
      </style>
    </head>
    <body>
      <div class="subtitle-container">
        <div class="subtitle-text">
          ${wordSpans}
        </div>
      </div>
    </body>
    </html>
  `;
}

// ============================================================
// RENDER SNAPSHOT FOR REPRODUCIBILITY
// ============================================================

export interface RenderSnapshot {
  version: string;
  timestamp: string;
  config: {
    width: number;
    height: number;
    fps: number;
    totalFrames: number;
    duration: number;
  };
  settings: SubtitleSettings;
  wordTimings: WordTiming[];
  phrases: SubtitlePhrase[];
  checksums: {
    settingsHash: string;
    timingsHash: string;
  };
}

/**
 * Create a render snapshot for reproducibility and debugging
 */
export function createRenderSnapshot(
  config: RenderConfig,
  phrases: SubtitlePhrase[],
  duration: number
): RenderSnapshot {
  const totalFrames = Math.ceil(duration * config.fps);
  
  // Simple hash for debugging (not cryptographic)
  const settingsStr = JSON.stringify(config.settings);
  const timingsStr = JSON.stringify(config.wordTimings);
  const settingsHash = simpleHash(settingsStr);
  const timingsHash = simpleHash(timingsStr);
  
  return {
    version: '1.0.0',
    timestamp: new Date().toISOString(),
    config: {
      width: config.width,
      height: config.height,
      fps: config.fps,
      totalFrames,
      duration,
    },
    settings: config.settings,
    wordTimings: config.wordTimings,
    phrases,
    checksums: {
      settingsHash,
      timingsHash,
    },
  };
}

function simpleHash(str: string): string {
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    const char = str.charCodeAt(i);
    hash = ((hash << 5) - hash) + char;
    hash = hash & hash; // Convert to 32bit integer
  }
  return Math.abs(hash).toString(16).padStart(8, '0');
}
