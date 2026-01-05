import { useState, useEffect, useMemo, useRef } from 'react';
import type { SubtitleSettingsData } from './SubtitleSettings';

// Exact color maps from backend shotstackClient.ts - MUST MATCH EXACTLY
const HIGHLIGHT_COLOR_MAP: Record<SubtitleSettingsData['highlight_color'], string> = {
  electric_yellow: '#FFFF00',
  hot_pink: '#FF1493',
  lime_green: '#32CD32',
  fire_orange: '#FF6600',
  ice_blue: '#00BFFF',
  pure_white: '#FFFFFF',
  royal_purple: '#8B5CF6',
};

const GRADIENT_END_COLOR_MAP: Record<SubtitleSettingsData['highlight_color'], string> = {
  electric_yellow: '#FF8C00',
  hot_pink: '#FF00FF',
  lime_green: '#00FF7F',
  fire_orange: '#FF0000',
  ice_blue: '#00FFFF',
  pure_white: '#E0E0FF',
  royal_purple: '#FF00FF',
};

// Reference video dimensions (what Shotstack renders at)
const VIDEO_DIMENSIONS = {
  '9:16': { width: 1080, height: 1920 },
  '16:9': { width: 1920, height: 1080 },
  '1:1': { width: 1080, height: 1080 },
  '4:3': { width: 1440, height: 1080 },
  '3:4': { width: 1080, height: 1440 },
} as const;

/**
 * EXACT replica of backend getSubtitleStyling() from shotstackClient.ts
 * All values match production render output exactly.
 * Scale factor is applied to convert from video pixels to preview pixels.
 */
function getSubtitleStyling(settings: SubtitleSettingsData, scale: number) {
  // ============================================================
  // SIZE: Exact same base sizes as backend (for 1080p base width)
  // xsmall=36, small=52, medium=72, large=96
  // ============================================================
  const baseFontSizeMap: Record<string, number> = {
    xsmall: 36,   // Backend exact value
    small: 52,    // Backend exact value
    medium: 72,   // Backend exact value
    large: 96,    // Backend exact value
  };
  let baseFontSize = baseFontSizeMap[settings.size] || 52;

  // ============================================================
  // ENERGY LEVEL: Exact same calculations as backend
  // ============================================================
  const energyNormalized = settings.energy_level / 10;
  const energySizeMultiplier = 0.7 + (energyNormalized * 0.7);
  let fontSize = Math.round(baseFontSize * energySizeMultiplier);
  
  // Backend exact calculations
  const outlineThickness = Math.round(2 + (energyNormalized * 6));
  const shadowOpacity = 0.4 + (energyNormalized * 0.5);
  const shadowSpread = Math.round(4 + (energyNormalized * 20));
  const baseLetterSpacing = 0.5 + (energyNormalized * 3);
  const glowIntensity = Math.round(energyNormalized * 30);

  const highlightColor = HIGHLIGHT_COLOR_MAP[settings.highlight_color] || '#FFFF00';
  const gradientEndColor = GRADIENT_END_COLOR_MAP[settings.highlight_color] || '#FF8C00';

  // ============================================================
  // STYLE PRESET: Exact same as backend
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
  // CAPTION MOTION (Word Pop): Scale values for peak of pop animation
  // Static = no scale, Soft = subtle pop, Punchy = dramatic pop, Bubble = playful bounce
  // The preview animates the pop; backend shows peak scale per frame
  // ============================================================
  let highlightScale = 1;
  let highlightGlow = '';
  let highlightExtraShadow = '';

  if (settings.motion_level === 'static') {
    // STATIC: No pop animation at all - fully steady text
    highlightScale = 1;
    highlightGlow = '';
    highlightExtraShadow = '';
  } else if (settings.motion_level === 'soft') {
    // SOFT: Subtle pop - small scale-up with gentle easing
    highlightScale = 1.15;
    const g1 = 12 * scale;
    const g2 = 20 * scale;
    highlightGlow = `0 0 ${g1}px ${highlightColor}60, 0 0 ${g2}px ${highlightColor}30`;
    highlightExtraShadow = `0 ${2 * scale}px ${8 * scale}px rgba(0,0,0,0.4)`;
  } else if (settings.motion_level === 'punchy') {
    // PUNCHY: Dramatic pop - larger scale-up with faster, bouncier easing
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
    // BUBBLE: Bouncy, elastic pop-in - dramatic overshoot with squash-stretch
    highlightScale = 1.25;
    const g1 = 18 * scale;
    const g2 = 30 * scale;
    highlightGlow = `0 0 ${g1}px ${highlightColor}55, 0 0 ${g2}px ${highlightColor}30`;
    highlightExtraShadow = `0 ${3 * scale}px ${12 * scale}px rgba(0,0,0,0.4)`;
  }

  // ============================================================
  // HIGHLIGHT BACKGROUND: Exact same as backend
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

interface SubtitlePreviewProps {
  settings: SubtitleSettingsData;
  aspectRatio?: '9:16' | '16:9' | '1:1' | '4:3' | '3:4';
  showLiveIndicator?: boolean;
  containerWidth?: number;  // Allow passing explicit width for scaling
  containerHeight?: number; // Allow passing explicit height for scaling
}

// Sample words for preview - enough to demonstrate all word grouping modes
const ALL_SAMPLE_WORDS = ['This', 'is', 'your', 'style', 'in', 'action', 'right', 'now'];

/**
 * EXACT replica of backend word grouping logic from shotstackClient.ts
 * words_per_screen determines phrase size:
 * - 'single': 1 word per phrase
 * - 'few': 2 words per phrase (2-3)
 * - 'phrase': 4 words per phrase (3-5) - viral default
 * - 'line': 8 words per phrase (full line)
 */
function getTargetWordsPerPhrase(wordsPerScreen: SubtitleSettingsData['words_per_screen']): number {
  switch (wordsPerScreen) {
    case 'single':
      return 1; // 1 word per phrase
    case 'few':
      return 2; // 2-3 words per phrase
    case 'line':
      return 8; // Full line ~8-10 words
    case 'phrase':
    default:
      return 4; // Viral default: 3-5 words
  }
}

/**
 * Group words into phrases exactly like backend does
 */
function groupWordsIntoPhrases(words: string[], targetWordsPerPhrase: number): string[][] {
  const phrases: string[][] = [];
  for (let i = 0; i < words.length; i += targetWordsPerPhrase) {
    phrases.push(words.slice(i, i + targetWordsPerPhrase));
  }
  return phrases;
}

export default function SubtitlePreview({ 
  settings, 
  aspectRatio = '9:16', 
  showLiveIndicator = true,
  containerWidth,
  containerHeight 
}: SubtitlePreviewProps) {
  const [globalWordIndex, setGlobalWordIndex] = useState(0);
  const containerRef = useRef<HTMLDivElement>(null);
  const [measuredSize, setMeasuredSize] = useState({ width: 0, height: 0 });

  // Calculate phrase grouping based on words_per_screen setting (EXACT backend logic)
  const targetWordsPerPhrase = useMemo(() => 
    getTargetWordsPerPhrase(settings.words_per_screen), 
    [settings.words_per_screen]
  );
  
  const phrases = useMemo(() => 
    groupWordsIntoPhrases(ALL_SAMPLE_WORDS, targetWordsPerPhrase),
    [targetWordsPerPhrase]
  );

  // Animate through all words globally, cycling back to start
  useEffect(() => {
    const interval = setInterval(() => {
      setGlobalWordIndex((prev) => (prev + 1) % ALL_SAMPLE_WORDS.length);
    }, 700);
    return () => clearInterval(interval);
  }, []);

  // Calculate current phrase and word index within phrase
  const { currentPhraseIndex, wordIndexInPhrase, currentPhrase } = useMemo(() => {
    let wordCount = 0;
    for (let phraseIdx = 0; phraseIdx < phrases.length; phraseIdx++) {
      const phrase = phrases[phraseIdx];
      if (globalWordIndex < wordCount + phrase.length) {
        return {
          currentPhraseIndex: phraseIdx,
          wordIndexInPhrase: globalWordIndex - wordCount,
          currentPhrase: phrase,
        };
      }
      wordCount += phrase.length;
    }
    // Fallback to first phrase
    return {
      currentPhraseIndex: 0,
      wordIndexInPhrase: 0,
      currentPhrase: phrases[0] || ['This', 'is'],
    };
  }, [globalWordIndex, phrases]);

  // Measure container size for accurate scaling
  useEffect(() => {
    if (!containerRef.current) return;
    
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        setMeasuredSize({
          width: entry.contentRect.width,
          height: entry.contentRect.height,
        });
      }
    });
    
    observer.observe(containerRef.current);
    return () => observer.disconnect();
  }, []);

  // Calculate scale factor based on container size vs reference video size
  const scaleFactor = useMemo(() => {
    const refDimensions = VIDEO_DIMENSIONS[aspectRatio] || VIDEO_DIMENSIONS['9:16'];
    const actualWidth = containerWidth || measuredSize.width || 160;
    
    // Scale based on width (primary dimension for text sizing)
    return actualWidth / refDimensions.width;
  }, [aspectRatio, containerWidth, measuredSize.width]);

  // Derived scale for UI elements (clamped to reasonable range for usability)
  const uiScale = useMemo(() => {
    return Math.max(0.5, Math.min(1.5, scaleFactor * 6)); // Normalize for typical preview sizes
  }, [scaleFactor]);

  const styling = useMemo(() => getSubtitleStyling(settings, scaleFactor), [settings, scaleFactor]);

  // Position mapping: position_offset 5-35 → CSS bottom 10%-40%
  const bottomPosition = useMemo(() => {
    const offset = settings.position_offset;
    return 10 + ((offset - 5) / 30) * 30;
  }, [settings.position_offset]);

  // Determine text color for highlighted words with background
  const getHighlightTextColor = () => {
    if (!styling.useBackgroundHighlight) return styling.highlightColor;
    // Use the user's explicit highlight text color setting
    return settings.highlight_text_color === 'black' ? '#000000' : '#FFFFFF';
  };

  // Get regular text color from settings
  const getRegularTextColor = () => {
    return settings.text_color === 'black' ? '#000000' : '#FFFFFF';
  };

  // Get text stroke shadow for visibility (uses text-shadow instead of -webkit-text-stroke)
  // Pure proportional scaling - no clamping
  const getTextStrokeShadow = () => {
    if (!settings.text_stroke) return '';
    const strokeColor = settings.text_color === 'black' ? '#FFFFFF' : '#000000';
    const sw = 1.5 * scaleFactor; // Pure proportional - no Math.max clamping
    return `${sw}px 0 0 ${strokeColor}, -${sw}px 0 0 ${strokeColor}, 0 ${sw}px 0 ${strokeColor}, 0 -${sw}px 0 ${strokeColor}, ${sw}px ${sw}px 0 ${strokeColor}, -${sw}px -${sw}px 0 ${strokeColor}, ${sw}px -${sw}px 0 ${strokeColor}, -${sw}px ${sw}px 0 ${strokeColor}`;
  };

  // Get highlight text stroke shadow for visibility
  // Pure proportional scaling - no clamping
  const getHighlightTextStrokeShadow = () => {
    if (!settings.text_stroke) return '';
    const strokeColor = settings.highlight_text_color === 'black' ? '#FFFFFF' : '#000000';
    const sw = 1.5 * scaleFactor; // Pure proportional - no Math.max clamping
    return `${sw}px 0 0 ${strokeColor}, -${sw}px 0 0 ${strokeColor}, 0 ${sw}px 0 ${strokeColor}, 0 -${sw}px 0 ${strokeColor}, ${sw}px ${sw}px 0 ${strokeColor}, -${sw}px -${sw}px 0 ${strokeColor}, ${sw}px -${sw}px 0 ${strokeColor}, -${sw}px ${sw}px 0 ${strokeColor}`;
  };

  // Get aspect ratio CSS value
  const aspectRatioMap: Record<string, string> = {
    '9:16': '9/16',
    '16:9': '16/9',
    '1:1': '1/1',
    '4:3': '4/3',
    '3:4': '3/4',
  };
  const aspectRatioValue = aspectRatioMap[aspectRatio] || '9/16';

  // Line height - consistent ratio that works at all sizes
  const lineHeight = 1.3;

  return (
    <div className="flex flex-col items-center w-full h-full">
      {/* Preview container - responsive sizing */}
      <div 
        ref={containerRef}
        className="relative w-full h-full rounded-2xl overflow-hidden"
        style={{ 
          aspectRatio: aspectRatioValue,
          background: 'linear-gradient(175deg, hsl(270 30% 18%) 0%, hsl(265 35% 12%) 35%, hsl(260 40% 8%) 100%)',
        }}
      >
        {/* Video scene simulation overlay */}
        <div 
          className="absolute inset-0 opacity-[0.06]"
          style={{
            backgroundImage: `radial-gradient(ellipse at 40% 30%, rgba(255,255,255,0.2) 0%, transparent 60%), radial-gradient(ellipse at 70% 70%, rgba(100,80,150,0.15) 0%, transparent 50%)`,
          }}
        />

        {/* Subtitle text container - WYSIWYG positioning */}
        <div 
          className="absolute left-0 right-0 flex justify-center transition-all duration-300"
          style={{ 
            bottom: `${bottomPosition}%`,
            padding: `0 ${40 * scaleFactor}px`, // Pure proportional - no clamping
          }}
        >
          <div 
            className="flex flex-wrap justify-center items-center"
            style={{
              fontFamily: styling.fontFamily,
              fontWeight: styling.fontWeight,
              fontSize: `${styling.fontSize}px`,
              letterSpacing: `${styling.letterSpacing}px`,
              textShadow: styling.textShadow,
              color: getRegularTextColor(),
              lineHeight,
              // Pure proportional gap - no clamping for perfect scaling
              gap: `${styling.fontSize * 0.25}px`,
              maxWidth: '90%',
            }}
          >
            {/* Only render words from current phrase - EXACT backend behavior */}
            {currentPhrase.map((word, index) => {
              const isHighlighted = styling.useHighlight && index === wordIndexInPhrase;
              const isFuture = styling.useHighlight && index > wordIndexInPhrase;
              const isPast = styling.useHighlight && index < wordIndexInPhrase;

              // All words in phrase visible at full opacity; highlight distinguishes current word
              const opacity = 1;

              // Determine pop animation class based on motion level
              const getPopAnimation = () => {
                if (!isHighlighted || settings.motion_level === 'static') return '';
                if (settings.motion_level === 'soft') return 'animate-pop-soft';
                if (settings.motion_level === 'punchy') return 'animate-pop-punchy';
                if (settings.motion_level === 'bubble') return 'animate-pop-bubble';
                return '';
              };

              // Gap is pre-calculated to reserve space for max scale + background
              // No per-word margin needed - stable layout prevents overlap

              // Build text shadow - combine base shadow with stroke shadow
              const strokeShadow = isHighlighted && styling.useBackgroundHighlight
                ? getHighlightTextStrokeShadow()
                : getTextStrokeShadow();
              
              const getFullTextShadow = () => {
                if (isHighlighted) {
                  if (styling.useBackgroundHighlight) {
                    // Background highlight: base + extra + stroke
                    const parts = [styling.textShadow, styling.highlightExtraShadow];
                    if (strokeShadow) parts.push(strokeShadow);
                    return parts.join(', ');
                  } else {
                    // Text-only highlight: base + glow + extra (no stroke for vibrant color)
                    return `${styling.textShadow}, ${styling.highlightGlow}, ${styling.highlightExtraShadow}`;
                  }
                }
                // Regular text: base + stroke
                if (strokeShadow) return `${styling.textShadow}, ${strokeShadow}`;
                return styling.textShadow;
              };

              // Calculate dynamic margin for highlighted word to push neighbors apart
              const getHighlightMargin = () => {
                if (!isHighlighted) return '0';
                const currentScale = styling.highlightScale;
                const scaleExtra = currentScale > 1 
                  ? (currentScale - 1) * styling.fontSize * 0.4 
                  : 0;
                const bgExtra = styling.useBackgroundHighlight 
                  ? styling.fontSize * 0.15 
                  : 0;
                const margin = Math.round(scaleExtra + bgExtra);
                return margin > 0 ? `0 ${margin}px` : '0';
              };

              // Z-INDEX LAYERING: Ensures highlight always appears above non-active words
              // but text remains readable. Required layer order:
              // background words (z:1) → highlight background/glow (z:2) → active word text (z:3)
              // Using isolation creates new stacking context for the highlighted word
              return (
                <span
                  key={`${currentPhraseIndex}-${index}-${isHighlighted}`}
                  className={`inline-block ${getPopAnimation()}`}
                  style={{
                    position: 'relative',
                    zIndex: isHighlighted ? 10 : 1,
                    isolation: isHighlighted ? 'isolate' : 'auto',
                    color: isHighlighted 
                      ? (styling.useBackgroundHighlight ? getHighlightTextColor() : styling.highlightColor) 
                      : getRegularTextColor(),
                    opacity: isHighlighted ? 1 : opacity,
                    textShadow: getFullTextShadow(),
                    background: isHighlighted && styling.useBackgroundHighlight 
                      ? styling.highlightBackground 
                      : 'transparent',
                    padding: isHighlighted && styling.useBackgroundHighlight 
                      ? styling.highlightPadding 
                      : '0',
                    borderRadius: isHighlighted && styling.useBackgroundHighlight 
                      ? styling.highlightBorderRadius 
                      : '0',
                    boxShadow: isHighlighted && styling.useBackgroundHighlight 
                      ? styling.highlightBoxShadow 
                      : 'none',
                    margin: getHighlightMargin(),
                    willChange: 'transform',
                    backfaceVisibility: 'hidden',
                    WebkitFontSmoothing: 'antialiased',
                    transform: 'translateZ(0)',
                  }}
                >
                  {word}
                </span>
              );
            })}
          </div>
        </div>

        {/* Live Preview indicator - top center, scales proportionally */}
        {showLiveIndicator && (
          <div 
            className="absolute left-1/2 -translate-x-1/2 flex items-center justify-center rounded-full bg-black/50 backdrop-blur-sm transition-all duration-200"
            style={{
              top: `${Math.max(4, 8 * uiScale)}px`,
              gap: `${Math.max(2, 6 * uiScale)}px`,
              padding: uiScale < 0.7 
                ? `${Math.max(3, 6 * uiScale)}px` 
                : `${Math.max(3, 4 * uiScale)}px ${Math.max(6, 10 * uiScale)}px`,
            }}
          >
            <span 
              className="rounded-full bg-emerald-400/80 flex-shrink-0"
              style={{
                width: `${Math.max(4, 6 * uiScale)}px`,
                height: `${Math.max(4, 6 * uiScale)}px`,
                boxShadow: `0 0 ${Math.max(2, 4 * uiScale)}px rgba(52,211,153,0.5)`,
              }}
            />
            {uiScale >= 0.7 && (
              <span 
                className="font-semibold text-white/80 uppercase tracking-wide whitespace-nowrap"
                style={{ fontSize: `${Math.max(7, 9 * uiScale)}px` }}
              >
                Preview
              </span>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
