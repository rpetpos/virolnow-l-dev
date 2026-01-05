// Shotstack API client for video rendering
import { synthesizeVoiceWithTimestamps, type WordTiming, type TtsResult } from './ttsClient.ts';

const SHOTSTACK_API_KEY = Deno.env.get('SHOTSTACK_API_KEY');
const SHOTSTACK_BASE_URL = Deno.env.get('SHOTSTACK_BASE_URL') || 'https://api.shotstack.io/v1';

// Subtitle settings interface matching user_settings.subtitle_settings
// CRITICAL: Must match frontend SubtitleSettingsData and edge function SubtitleSettings exactly
export interface SubtitleSettings {
  style_preset: 'clean' | 'bold_viral' | 'minimal';
  size: 'xsmall' | 'small' | 'medium' | 'large';
  position_offset: number; // Percentage from bottom (5-35), with safe margins
  emphasis_mode: 'plain' | 'highlight_keywords';
  highlight_color: 'electric_yellow' | 'hot_pink' | 'lime_green' | 'fire_orange' | 'ice_blue' | 'pure_white' | 'royal_purple';
  highlight_background: 'none' | 'solid' | 'gradient';
  motion_level: 'static' | 'soft' | 'punchy' | 'bubble';
  energy_level: number;
  auto_adjust_per_platform: boolean;
  // NEW: Display style options for viral optimization
  words_per_screen: 'single' | 'few' | 'phrase' | 'line'; // single=1 word, few=2-3 words, phrase=3-5 words (viral default), line=full line
}

// Default subtitle settings (used if not provided)
const DEFAULT_SUBTITLE_SETTINGS: SubtitleSettings = {
  style_preset: 'bold_viral',
  size: 'small',
  position_offset: 10, // 10% from bottom (safe zone)
  emphasis_mode: 'highlight_keywords',
  highlight_color: 'electric_yellow',
  highlight_background: 'none',
  motion_level: 'soft',
  energy_level: 6,
  auto_adjust_per_platform: true,
  words_per_screen: 'phrase', // Viral default: show 3-5 words at a time
};

// Striking, vibrant highlight colors for maximum visual impact
// CRITICAL: Must match frontend HIGHLIGHT_COLORS exactly
const HIGHLIGHT_COLOR_MAP: Record<SubtitleSettings['highlight_color'], string> = {
  electric_yellow: '#FFFF00',
  hot_pink: '#FF1493',
  lime_green: '#32CD32',
  fire_orange: '#FF6600',
  ice_blue: '#00BFFF',
  pure_white: '#FFFFFF',
  royal_purple: '#8B5CF6',
};

interface ShotstackRenderResponse {
  success: boolean;
  message: string;
  response: {
    id: string;
    message: string;
  };
}

interface ShotstackStatusResponse {
  success: boolean;
  message: string;
  response: {
    id: string;
    status: string;
    url?: string;
    error?: string;
  };
}

/**
 * Generate a signed URL for a GCS object using the service account
 * Uses V4 signing which is the current recommended approach
 */
export async function generateSignedUrl(gcsUri: string, expirationMinutes: number = 60): Promise<string> {
  const serviceAccountJson = Deno.env.get('GCP_SERVICE_ACCOUNT_JSON');
  if (!serviceAccountJson) {
    throw new Error('GCP_SERVICE_ACCOUNT_JSON not configured');
  }

  const serviceAccount = JSON.parse(serviceAccountJson);
  
  // Parse GCS URI: gs://bucket/path/to/file
  const match = gcsUri.match(/^gs:\/\/([^\/]+)\/(.+)$/);
  if (!match) {
    throw new Error(`Invalid GCS URI format: ${gcsUri}`);
  }
  
  const bucket = match[1];
  const objectPath = match[2];
  
  // V4 signing parameters
  const now = new Date();
  const datestamp = now.toISOString().replace(/[-:]/g, '').split('.')[0] + 'Z';
  const dateOnly = datestamp.substring(0, 8);
  const expirationSeconds = expirationMinutes * 60;
  const credentialScope = `${dateOnly}/auto/storage/goog4_request`;
  
  // Encode the object path for the URL
  const encodedObjectPath = objectPath.split('/').map(segment => encodeURIComponent(segment)).join('/');
  
  // Build canonical query string (alphabetically sorted)
  const queryParams = new Map<string, string>([
    ['X-Goog-Algorithm', 'GOOG4-RSA-SHA256'],
    ['X-Goog-Credential', `${serviceAccount.client_email}/${credentialScope}`],
    ['X-Goog-Date', datestamp],
    ['X-Goog-Expires', expirationSeconds.toString()],
    ['X-Goog-SignedHeaders', 'host'],
  ]);
  
  const sortedParams = [...queryParams.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  const canonicalQueryString = sortedParams
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join('&');
  
  // Build canonical request
  const host = 'storage.googleapis.com';
  const canonicalUri = `/${bucket}/${encodedObjectPath}`;
  const canonicalHeaders = `host:${host}\n`;
  const signedHeaders = 'host';
  const payloadHash = 'UNSIGNED-PAYLOAD';
  
  const canonicalRequest = [
    'GET',
    canonicalUri,
    canonicalQueryString,
    canonicalHeaders,
    signedHeaders,
    payloadHash
  ].join('\n');
  
  // Hash the canonical request
  const encoder = new TextEncoder();
  const canonicalRequestHash = await crypto.subtle.digest('SHA-256', encoder.encode(canonicalRequest));
  const canonicalRequestHashHex = Array.from(new Uint8Array(canonicalRequestHash))
    .map(b => b.toString(16).padStart(2, '0'))
    .join('');
  
  // Build string to sign
  const stringToSign = [
    'GOOG4-RSA-SHA256',
    datestamp,
    credentialScope,
    canonicalRequestHashHex
  ].join('\n');
  
  console.log(`[Shotstack] V4 signing for: ${objectPath}`);
  
  // Sign with RSA-SHA256
  const privateKeyPem = serviceAccount.private_key;
  const pemContents = privateKeyPem
    .replace(/-----BEGIN PRIVATE KEY-----/, '')
    .replace(/-----END PRIVATE KEY-----/, '')
    .replace(/\s/g, '');
  
  const binaryKey = Uint8Array.from(atob(pemContents), c => c.charCodeAt(0));
  
  const cryptoKey = await crypto.subtle.importKey(
    "pkcs8",
    binaryKey,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"]
  );

  const signature = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    cryptoKey,
    encoder.encode(stringToSign)
  );

  // Hex encode the signature (V4 uses hex, not base64)
  const signatureHex = Array.from(new Uint8Array(signature))
    .map(b => b.toString(16).padStart(2, '0'))
    .join('');
  
  // Construct the signed URL
  const signedUrl = `https://${host}${canonicalUri}?${canonicalQueryString}&X-Goog-Signature=${signatureHex}`;
  
  console.log(`[Shotstack] Generated V4 signed URL for ${objectPath} (expires in ${expirationMinutes} min)`);
  
  return signedUrl;
}

/**
 * Convert GCS URI to HTTPS URL format (for public buckets only)
 */
export function gcsUriToHttpsUrl(gcsUri: string): string {
  if (!gcsUri.startsWith('gs://')) {
    return gcsUri; // Already a URL
  }
  
  // Convert gs://bucket/path to https://storage.googleapis.com/bucket/path
  const pathWithoutGs = gcsUri.replace('gs://', '');
  return `https://storage.googleapis.com/${pathWithoutGs}`;
}

/**
 * Submit a Shotstack edit for rendering
 */
export async function submitEdit(editJson: unknown): Promise<{ renderId: string }> {
  if (!SHOTSTACK_API_KEY) {
    throw new Error('SHOTSTACK_API_KEY is not configured');
  }

  console.log('[Shotstack] Submitting render request...');
  console.log('[Shotstack] Base URL:', SHOTSTACK_BASE_URL);

  const response = await fetch(`${SHOTSTACK_BASE_URL}/render`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': SHOTSTACK_API_KEY
    },
    body: JSON.stringify(editJson)
  });

  const responseText = await response.text();
  console.log('[Shotstack] Response status:', response.status);
  console.log('[Shotstack] Response:', responseText.substring(0, 500));

  if (!response.ok) {
    throw new Error(`Shotstack API error: ${response.status} - ${responseText}`);
  }

  const data: ShotstackRenderResponse = JSON.parse(responseText);

  if (!data.success || !data.response?.id) {
    throw new Error(`Shotstack render failed: ${data.message || 'Unknown error'}`);
  }

  console.log('[Shotstack] Render submitted successfully, ID:', data.response.id);
  return { renderId: data.response.id };
}

/**
 * Check the status of a Shotstack render
 */
export async function checkRenderStatus(renderId: string): Promise<{ status: string; url?: string; error?: string }> {
  if (!SHOTSTACK_API_KEY) {
    throw new Error('SHOTSTACK_API_KEY is not configured');
  }

  console.log('[Shotstack] Checking render status for:', renderId);

  const response = await fetch(`${SHOTSTACK_BASE_URL}/render/${renderId}`, {
    method: 'GET',
    headers: {
      'x-api-key': SHOTSTACK_API_KEY
    }
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`Shotstack status check failed: ${response.status} - ${errorText}`);
  }

  const data: ShotstackStatusResponse = await response.json();
  
  // Log full response to help debug failures
  console.log('[Shotstack] Full status response:', JSON.stringify(data, null, 2));
  console.log('[Shotstack] Status:', data.response?.status);
  if (data.response?.error) {
    console.log('[Shotstack] Error details:', data.response.error);
  }
  // Shotstack statuses: queued, fetching, rendering, saving, done, failed
  const shotstackStatus = data.response?.status?.toLowerCase() || 'unknown';
  
  let mappedStatus: string;
  if (shotstackStatus === 'done') {
    mappedStatus = 'ready';
  } else if (shotstackStatus === 'failed') {
    mappedStatus = 'failed';
  } else if (['queued', 'fetching', 'rendering', 'saving'].includes(shotstackStatus)) {
    mappedStatus = 'rendering';
  } else {
    mappedStatus = 'pending';
  }

  return {
    status: mappedStatus,
    url: data.response?.url,
    error: data.response?.error
  };
}

interface TimelineSegment {
  clip_id: string;
  segment_id: string;
  use_from_clip_start: number;
  use_from_clip_end: number;
  final_start_time: number;
  final_end_time: number;
  intended_role?: string;
  on_screen_text?: {
    primary_text?: string;
    secondary_text?: string;
  };
  script?: {
    spoken_text?: string;
    delivery_type?: string;
  };
}

/**
 * Get styling configuration based on subtitle settings
 * 
 * STYLE PRESETS - Complete visual identity:
 * - clean: Professional, readable. Rounded font, soft shadow, balanced weight.
 * - bold_viral: Maximum impact. Heavy outline, thick strokes, punchy shadow.
 * - minimal: Subtle elegance. Thin font, whisper shadow, refined spacing.
 * 
 * SIZE - Dramatic visual difference:
 * - small: Compact, unobtrusive (36px base)
 * - medium: Balanced, standard (52px base)
 * - large: Commanding, attention-grabbing (72px base)
 * 
 * CAPTION MOTION - Highlight animation intensity:
 * - static: No transformation on highlighted word
 * - soft: Gentle scale + subtle glow
 * - punchy: Bold scale + dramatic glow burst (highly visible pop effect)
 * 
 * SUBTITLE ENERGY (0-10) - Overall visual intensity:
 * - Affects: font size, outline thickness, shadow intensity, letter spacing, glow
 * - 0 = Muted and subtle | 5 = Balanced | 10 = Maximum visual impact
 */
function getSubtitleStyling(settings: SubtitleSettings) {
  // ============================================================
  // SIZE: Dramatic font size differences for clear visual impact
  // ============================================================
  const baseFontSizeMap = {
    xsmall: 36,   // X-Small: Compact, unobtrusive
    small: 52,    // Small: Standard readable
    medium: 72,   // Medium: Bold, attention-grabbing
    large: 96,    // Large: Maximum impact
  };
  let baseFontSize = baseFontSizeMap[settings.size] || 52;

  // ============================================================
  // ENERGY LEVEL: Scales multiple visual properties dramatically (0-10)
  // ============================================================
  // Energy affects: size, outline thickness, shadow intensity, letter spacing, glow
  const energyNormalized = settings.energy_level / 10; // 0 to 1
  
  // Font size: energy 0 = 70%, energy 5 = 100%, energy 10 = 140%
  // More dramatic range for visible difference
  const energySizeMultiplier = 0.7 + (energyNormalized * 0.7);
  let fontSize = Math.round(baseFontSize * energySizeMultiplier);
  
  // Outline thickness for bold_viral: energy scales outline (2px to 8px)
  const outlineThickness = Math.round(2 + (energyNormalized * 6));
  
  // Shadow intensity: energy scales shadow opacity and spread dramatically
  const shadowOpacity = 0.4 + (energyNormalized * 0.5); // 0.4 to 0.9
  const shadowSpread = Math.round(4 + (energyNormalized * 20)); // 4px to 24px
  
  // Letter spacing: energy increases spacing for "louder" feel
  const baseLetterSpacing = 0.5 + (energyNormalized * 3); // 0.5px to 3.5px
  
  // Glow intensity for high energy
  const glowIntensity = Math.round(energyNormalized * 30); // 0px to 30px glow radius

  // Highlight color from the vibrant color palette
  const highlightColor = HIGHLIGHT_COLOR_MAP[settings.highlight_color] || '#FFFF00';
  
  // Generate a contrasting gradient end color for proper gradients
  const gradientEndColorMap: Record<SubtitleSettings['highlight_color'], string> = {
    electric_yellow: '#FF8C00', // Yellow to deep orange
    hot_pink: '#FF00FF',        // Pink to magenta
    lime_green: '#00FF7F',      // Green to spring green
    fire_orange: '#FF0000',     // Orange to red
    ice_blue: '#00FFFF',        // Blue to cyan
    pure_white: '#E0E0FF',      // White to soft lavender
    royal_purple: '#FF00FF',    // Purple to magenta
  };
  const gradientEndColor = gradientEndColorMap[settings.highlight_color] || '#FF8C00';

  // ============================================================
  // STYLE PRESET: Complete visual identity
  // ============================================================
  let fontFamily = "'Arial Black', 'Helvetica Neue', Arial, sans-serif";
  let fontWeight = '900';
  let textShadow = '';
  let letterSpacing = `${baseLetterSpacing}px`;

  if (settings.style_preset === 'bold_viral') {
    // BOLD VIRAL: Maximum impact, TikTok/Reels style
    // Heavy outline strokes + dramatic drop shadow
    fontFamily = "'Arial Black', 'Impact', sans-serif";
    fontWeight = '900';
    const outlineColor = '#000';
    // Create multiple outline layers for thick stroke effect
    textShadow = `
      ${outlineThickness}px ${outlineThickness}px 0 ${outlineColor},
      -${outlineThickness}px -${outlineThickness}px 0 ${outlineColor},
      ${outlineThickness}px -${outlineThickness}px 0 ${outlineColor},
      -${outlineThickness}px ${outlineThickness}px 0 ${outlineColor},
      0 ${outlineThickness}px 0 ${outlineColor},
      0 -${outlineThickness}px 0 ${outlineColor},
      ${outlineThickness}px 0 0 ${outlineColor},
      -${outlineThickness}px 0 0 ${outlineColor},
      ${Math.round(outlineThickness * 1.5)}px ${Math.round(outlineThickness * 1.5)}px 0 ${outlineColor},
      -${Math.round(outlineThickness * 1.5)}px -${Math.round(outlineThickness * 1.5)}px 0 ${outlineColor},
      0 0 ${shadowSpread}px rgba(0,0,0,${shadowOpacity}),
      0 ${Math.round(shadowSpread * 0.5)}px ${shadowSpread}px rgba(0,0,0,${shadowOpacity * 0.8})
    `;
    letterSpacing = `${baseLetterSpacing + 1.5}px`;
  } else if (settings.style_preset === 'clean') {
    // CLEAN: Professional, readable, corporate-friendly
    // Balanced weight with soft, elegant shadow
    fontFamily = "'Helvetica Neue', 'Arial', sans-serif";
    fontWeight = '700';
    textShadow = `
      0 2px ${Math.round(shadowSpread * 0.5)}px rgba(0,0,0,${shadowOpacity}),
      0 ${Math.round(shadowSpread * 0.4)}px ${shadowSpread}px rgba(0,0,0,${shadowOpacity * 0.6}),
      0 0 ${glowIntensity}px rgba(0,0,0,${shadowOpacity * 0.3})
    `;
    letterSpacing = `${baseLetterSpacing}px`;
  } else if (settings.style_preset === 'minimal') {
    // MINIMAL: Subtle elegance, Netflix documentary style
    // Thin weight with whisper shadow
    fontFamily = "'SF Pro Display', 'Helvetica Neue', 'Arial', sans-serif";
    fontWeight = '500';
    textShadow = `0 1px ${Math.round(shadowSpread * 0.25)}px rgba(0,0,0,${shadowOpacity * 0.6})`;
    letterSpacing = `${baseLetterSpacing * 0.5}px`;
    // Minimal style reduces font size slightly for refined feel
    fontSize = Math.round(fontSize * 0.92);
  }

  // ============================================================
  // SHOTSTACK LIMITATION: Only CSS 2.1 is supported!
  // - NO transform: scale() (CSS3)
  // - NO linear-gradient() (CSS3)
  // - NO box-shadow (CSS3)
  // - Only basic text-shadow (single shadow)
  // - Only background-color (solid colors)
  // ============================================================
  
  // CAPTION MOTION: Since Shotstack doesn't support CSS transforms,
  // we indicate motion through FONT SIZE INCREASE instead
  let highlightFontSizeMultiplier = 1;
  
  if (settings.motion_level === 'static') {
    highlightFontSizeMultiplier = 1;
  } else if (settings.motion_level === 'soft') {
    highlightFontSizeMultiplier = 1.1; // 10% larger
  } else if (settings.motion_level === 'punchy') {
    highlightFontSizeMultiplier = 1.25; // 25% larger
  } else if (settings.motion_level === 'bubble') {
    highlightFontSizeMultiplier = 1.15; // 15% larger
  }

  // Calculate the actual highlighted word font size
  const highlightFontSize = Math.round(fontSize * highlightFontSizeMultiplier);

  // ============================================================
  // HIGHLIGHT BACKGROUND: CSS 2.1 compatible (solid colors only)
  // ============================================================
  let highlightBackgroundColor = '';
  
  if (settings.highlight_background === 'solid' || settings.highlight_background === 'gradient') {
    // Use solid background color (gradients not supported in Shotstack)
    highlightBackgroundColor = highlightColor;
  }

  // Log the computed styling for debugging - SHOWING SHOTSTACK-COMPATIBLE VALUES
  console.log('[Shotstack] Computed subtitle styling (CSS 2.1 COMPATIBLE):', JSON.stringify({
    fontSize,
    highlightFontSize,
    fontWeight,
    highlightColor,
    highlightBackgroundColor,
    highlightFontSizeMultiplier,
    useHighlight: settings.emphasis_mode === 'highlight_keywords',
    useBackgroundHighlight: settings.highlight_background !== 'none',
    motion_level: settings.motion_level,
    size: settings.size,
    emphasis_mode: settings.emphasis_mode,
    highlight_background: settings.highlight_background,
    note: 'Using CSS 2.1 only - NO transform/gradient/box-shadow'
  }, null, 2));

  return {
    fontSize,
    highlightFontSize,
    fontFamily,
    fontWeight,
    textShadow: '0 2px 4px rgba(0,0,0,0.8)', // Simple single shadow for CSS 2.1
    letterSpacing,
    highlightColor,
    highlightBackgroundColor,
    highlightFontSizeMultiplier,
    gradientEndColor,
    useHighlight: settings.emphasis_mode === 'highlight_keywords',
    useBackgroundHighlight: settings.highlight_background !== 'none',
  };
}

/**
 * Build PHRASE-BASED subtitle clips with word-by-word highlighting
 * 
 * VIRAL SUBTITLE PATTERN:
 * 1. Group words into natural phrases (3-7 words each)
 * 2. Display the ENTIRE phrase at once (stable layout)
 * 3. Highlight each word within the phrase as it's spoken
 * 4. Switch to next phrase only when all words in current phrase are done
 * 
 * This prevents the "jumping" effect where words appear/disappear mid-sentence.
 * The phrase stays completely stable while only the highlight moves.
 */
function buildKaraokeSubtitleClips(
  segmentStartTime: number,
  wordTimings: WordTiming[],
  allWords: string[],
  settings: SubtitleSettings
): Array<{ asset: unknown; start: number; length: number; offset?: { x: number; y: number } }> {
  const clips: Array<{ asset: unknown; start: number; length: number; offset?: { x: number; y: number } }> = [];
  
  if (wordTimings.length === 0 || allWords.length === 0) {
    return clips;
  }

  const styling = getSubtitleStyling(settings);
  
  // Determine phrase size based on words_per_screen setting
  const wordsPerScreen = settings.words_per_screen || 'phrase';
  
  // Target words per phrase (viral standard is 3-5 words)
  let targetWordsPerPhrase: number;
  switch (wordsPerScreen) {
    case 'single':
      targetWordsPerPhrase = 1; // 1 word per phrase
      break;
    case 'few':
      targetWordsPerPhrase = 2; // 2-3 words per phrase
      break;
    case 'line':
      targetWordsPerPhrase = 8; // Full line ~8-10 words
      break;
    case 'phrase':
    default:
      targetWordsPerPhrase = 4; // Viral default: 3-5 words
      break;
  }

  // ============================================================
  // STEP 1: Group words into stable phrases
  // ============================================================
  interface Phrase {
    words: string[];
    wordIndices: number[]; // Global indices of words in this phrase
    startTime: number;
    endTime: number;
  }
  
  const phrases: Phrase[] = [];
  let currentPhrase: Phrase | null = null;
  
  for (let i = 0; i < allWords.length; i++) {
    const timing = wordTimings[i];
    if (!timing) continue;
    
    // Start a new phrase if needed
    if (!currentPhrase || currentPhrase.words.length >= targetWordsPerPhrase) {
      if (currentPhrase) {
        phrases.push(currentPhrase);
      }
      currentPhrase = {
        words: [],
        wordIndices: [],
        startTime: segmentStartTime + timing.start,
        endTime: segmentStartTime + timing.end
      };
    }
    
    currentPhrase.words.push(allWords[i]);
    currentPhrase.wordIndices.push(i);
    currentPhrase.endTime = segmentStartTime + timing.end;
  }
  
  // Don't forget the last phrase
  if (currentPhrase && currentPhrase.words.length > 0) {
    phrases.push(currentPhrase);
  }
  
  if (phrases.length === 0) {
    return clips;
  }

  // ============================================================
  // STEP 2: For each phrase, create clips that highlight each word in sequence
  // The phrase text STAYS THE SAME, only the highlight position changes
  // ============================================================
  
  // Calculate vertical offset with SAFE MARGINS
  const normalizedOffset = (settings.position_offset - 5) / 30;
  const offsetY = -0.40 + (normalizedOffset * 0.30);
  const safeWidth = 700;
  
  for (const phrase of phrases) {
    // Build line-wrapped layout for this phrase (ONCE - stays stable)
    const MAX_CHARS_PER_LINE = wordsPerScreen === 'line' ? 24 : 20;
    const lines: number[][] = []; // Each line contains indices within the phrase
    let currentLine: number[] = [];
    let currentLineLength = 0;
    
    for (let phraseIdx = 0; phraseIdx < phrase.words.length; phraseIdx++) {
      const word = phrase.words[phraseIdx];
      const wordLength = word.length + 1;
      
      if (currentLineLength + wordLength > MAX_CHARS_PER_LINE && currentLine.length > 0) {
        lines.push(currentLine);
        currentLine = [phraseIdx];
        currentLineLength = word.length;
      } else {
        currentLine.push(phraseIdx);
        currentLineLength += wordLength;
      }
    }
    if (currentLine.length > 0) {
      lines.push(currentLine);
    }
    
    // Create a clip for EACH WORD in the phrase (to highlight it)
    // But the displayed text structure stays EXACTLY the same
    for (let highlightIdx = 0; highlightIdx < phrase.words.length; highlightIdx++) {
      const globalWordIdx = phrase.wordIndices[highlightIdx];
      const timing = wordTimings[globalWordIdx];
      if (!timing) continue;
      
      const nextTiming = wordTimings[globalWordIdx + 1];
      const clipStart = segmentStartTime + timing.start;
      
      // Extend to next word start OR end of phrase (no gaps!)
      let clipEnd: number;
      if (highlightIdx < phrase.words.length - 1) {
        // Not last word in phrase: extend to next word in phrase
        const nextInPhraseGlobalIdx = phrase.wordIndices[highlightIdx + 1];
        const nextInPhraseTiming = wordTimings[nextInPhraseGlobalIdx];
        clipEnd = nextInPhraseTiming 
          ? segmentStartTime + nextInPhraseTiming.start 
          : segmentStartTime + timing.end + 0.05;
      } else {
        // Last word in phrase: extend to phrase end or next phrase start
        clipEnd = phrase.endTime + 0.05;
      }
      
      const clipLength = Math.max(0.05, clipEnd - clipStart);
      
      // Build HTML with STABLE layout - ALL words visible from phrase start
      // Only the HIGHLIGHT POSITION changes, not which words are visible
      // ============================================================
      // SHOTSTACK CSS 2.1 COMPATIBLE HTML GENERATION
      // NO: transform, linear-gradient, box-shadow, border-radius
      // YES: background-color, color, font-size, font-weight
      // ============================================================
      const linesHtml = lines.map(lineIndices => {
        const wordsHtml = lineIndices.map(phraseIdx => {
          const word = phrase.words[phraseIdx];
          const isCurrentWord = phraseIdx === highlightIdx;
          
          if (isCurrentWord && styling.useHighlight) {
            // HIGHLIGHTED current word - CSS 2.1 ONLY
            if (styling.useBackgroundHighlight) {
              // With background: solid color, larger font, contrasting text
              // Using <font> tag for better CSS 2.1 compatibility
              return `<span style="background-color: ${styling.highlightBackgroundColor}; color: #000000; font-size: ${styling.highlightFontSize}px; font-weight: 900; padding: 4px 8px;">${word.toUpperCase()}</span>`;
            } else {
              // No background: just colored text with larger font
              return `<span style="color: ${styling.highlightColor}; font-size: ${styling.highlightFontSize}px; font-weight: 900;">${word.toUpperCase()}</span>`;
            }
          } else {
            // Non-highlighted words: white text at normal size
            return `<span style="color: #FFFFFF;">${word.toUpperCase()}</span>`;
          }
        }).join(' ');
        
        return `<div style="margin: 4px 0;">${wordsHtml}</div>`;
      }).join('');
      
      // Simple CSS 2.1 compatible container
      const htmlContent = `
        <div style="width: 100%; text-align: center;">
          <div style="font-family: ${styling.fontFamily}; font-size: ${styling.fontSize}px; font-weight: ${styling.fontWeight}; line-height: 1.3; text-shadow: ${styling.textShadow}; letter-spacing: ${styling.letterSpacing};">${linesHtml}</div>
        </div>
      `.trim();
      
      // LOG THE ACTUAL HTML BEING SENT TO SHOTSTACK
      if (highlightIdx === 0 && phrases.indexOf(phrase) === 0) {
        console.log('[Shotstack] SAMPLE SUBTITLE HTML (first word of first phrase):', htmlContent);
      }
      
      // CRITICAL: Round to 3 decimal places to avoid floating-point precision issues
      const roundedStart = Math.round(clipStart * 1000) / 1000;
      const roundedLength = Math.round(clipLength * 1000) / 1000;
      
      clips.push({
        asset: {
          type: 'html',
          html: htmlContent,
          width: safeWidth,
          height: 350
        },
        start: roundedStart,
        length: roundedLength,
        offset: {
          x: 0,
          y: offsetY
        }
      });
    }
  }
  
  return clips;
}

/**
 * Brightness/contrast correction settings for a clip
 * Values are Shotstack filter adjustments (-1 to 1 range)
 */
interface BrightnessContrastCorrection {
  brightness: number;  // -1 (darker) to 1 (brighter), 0 = no change
  contrast: number;    // -1 (less contrast) to 1 (more contrast), 0 = no change
}

/**
 * Calculate brightness/contrast corrections to normalize a segment
 * Target: brightness around 50, contrast around 50
 * Returns Shotstack filter values (-1 to 1 range)
 */
function calculateBrightnessContrastCorrection(
  segmentBrightness?: number,
  segmentContrast?: number,
  targetBrightness: number = 50,
  targetContrast: number = 50
): BrightnessContrastCorrection {
  // Default to no correction if no metrics available
  if (segmentBrightness === undefined || segmentContrast === undefined) {
    return { brightness: 0, contrast: 0 };
  }
  
  // Calculate needed adjustments (0-100 scale to -1 to 1 scale)
  // Each 10 points difference = 0.1 adjustment
  const brightnessDiff = targetBrightness - segmentBrightness;
  const contrastDiff = targetContrast - segmentContrast;
  
  // Scale to Shotstack range (-1 to 1), with maximum adjustment of ±0.4
  // to avoid over-correction artifacts
  const maxAdjustment = 0.4;
  const brightnessCorrection = Math.max(-maxAdjustment, Math.min(maxAdjustment, brightnessDiff / 100));
  const contrastCorrection = Math.max(-maxAdjustment, Math.min(maxAdjustment, contrastDiff / 100));
  
  return {
    brightness: Math.round(brightnessCorrection * 100) / 100,
    contrast: Math.round(contrastCorrection * 100) / 100
  };
}

/**
 * Build a Shotstack edit JSON from an edit plan
 * Uses signed URLs to give Shotstack temporary access to private GCS bucket files
 * Includes: video track, audio track (ElevenLabs voiceover), and subtitle text track
 * 
 * @param editPlanJson - The edit plan with timeline segments
 * @param clips - Array of clips with their IDs and GCS URIs
 * @param editPlanId - Optional edit plan ID for TTS caching
 * @param subtitleSettings - User's subtitle customization settings
 * @param targetDurationSeconds - Target video duration in seconds
 * @param autoBalanceBrightness - Whether to apply auto brightness/contrast balancing
 * @param clipAnalyses - Optional map of clip analyses for brightness/contrast data
 */
export async function buildShotstackEditFromPlan(
  editPlanJson: {
    edit_brief?: {
      resolved_target_duration_seconds?: number;
    };
    timeline_segments?: TimelineSegment[];
  },
  clips: Array<{ id: string; gcs_uri: string | null }>,
  editPlanId?: string,
  subtitleSettings?: SubtitleSettings,
  targetDurationSeconds?: number,
  autoBalanceBrightness: boolean = false,
  clipAnalyses?: Map<string, { segments?: Array<{ segment_id: number | string; visual_quality?: { average_brightness?: number; contrast_level?: number } }> }>
): Promise<unknown> {
  // CRITICAL: Log incoming subtitle settings to verify they're being passed
  console.log('[Shotstack] Incoming subtitleSettings parameter:', JSON.stringify(subtitleSettings, null, 2));
  
  // Use provided settings or defaults - MERGE with defaults to ensure all fields present
  const settings: SubtitleSettings = subtitleSettings 
    ? { ...DEFAULT_SUBTITLE_SETTINGS, ...subtitleSettings }
    : DEFAULT_SUBTITLE_SETTINGS;
  
  console.log('[Shotstack] FINAL RESOLVED SETTINGS for render:', JSON.stringify(settings, null, 2));
  console.log('[Shotstack] Key settings: size=' + settings.size + ', motion=' + settings.motion_level + ', words_per_screen=' + settings.words_per_screen + ', highlight_color=' + settings.highlight_color + ', emphasis_mode=' + settings.emphasis_mode);
  
  const timelineSegments = editPlanJson.timeline_segments || [];
  
  // Get target duration from parameter or edit brief
  const targetDuration = targetDurationSeconds || editPlanJson.edit_brief?.resolved_target_duration_seconds || 0;
  console.log(`[Shotstack] Target duration: ${targetDuration}s`);
  
  if (timelineSegments.length === 0) {
    throw new Error('Edit plan has no timeline segments');
  }

  if (clips.length === 0) {
    throw new Error('No clips available for rendering');
  }

  // Build clip lookup map by ID
  const clipMap = new Map(clips.map(c => [c.id, c]));
  
  // ============================================================
  // FIX: Build clip duration map from clip analyses to validate segments
  // This prevents black frames from segments referencing timestamps beyond actual video duration
  // ============================================================
  const clipDurationMap = new Map<string, number>();
  if (clipAnalyses) {
    for (const [clipId, analysis] of clipAnalyses.entries()) {
      // Calculate actual max duration from segments (most reliable)
      let maxDuration = 0;
      if (analysis?.segments && Array.isArray(analysis.segments)) {
        for (const seg of analysis.segments) {
          // Cast to access end_time which may exist on the actual analysis data
          const segWithTiming = seg as { end_time?: number };
          const endTime = typeof segWithTiming.end_time === 'number' ? segWithTiming.end_time : 0;
          if (endTime > maxDuration) maxDuration = endTime;
        }
      }
      // Also check clip_metadata.total_duration_seconds as fallback
      const metadataDuration = (analysis as { clip_metadata?: { total_duration_seconds?: number } })?.clip_metadata?.total_duration_seconds;
      if (metadataDuration && metadataDuration > maxDuration) {
        maxDuration = metadataDuration;
      }
      if (maxDuration > 0) {
        clipDurationMap.set(clipId, maxDuration);
        console.log(`[Shotstack] Clip ${clipId.substring(0, 8)} max duration: ${maxDuration.toFixed(1)}s`);
      }
    }
  }

  // Helper to find a clip by various strategies
  const findClip = (clipId: string): { id: string; gcs_uri: string | null } | undefined => {
    // 1. Try exact ID match
    if (clipMap.has(clipId)) {
      return clipMap.get(clipId);
    }
    
    // 2. If clip_id contains a number (e.g., "puppy_video_1"), extract index and use it
    const indexMatch = clipId.match(/(\d+)$/);
    if (indexMatch) {
      const index = parseInt(indexMatch[1], 10) - 1; // Convert to 0-based
      if (index >= 0 && index < clips.length) {
        return clips[index];
      }
    }
    
    // 3. If there's only one clip, use it as fallback (common single-source scenario)
    if (clips.length === 1) {
      console.log(`[Shotstack] Single clip fallback: using ${clips[0].id} for ${clipId}`);
      return clips[0];
    }
    
    return undefined;
  };

  // Pre-generate signed URLs for all unique clips used in the timeline
  const usedClipIds = new Set<string>();
  for (const segment of timelineSegments) {
    const clip = findClip(segment.clip_id);
    if (clip) {
      usedClipIds.add(clip.id);
    }
  }

  // Generate signed URLs for each unique clip (1 hour expiration)
  // If autoBalanceBrightness is enabled and corrected versions exist, use those
  const signedUrlMap = new Map<string, string>();
  for (const clipId of usedClipIds) {
    const clip = clips.find(c => c.id === clipId);
    if (clip?.gcs_uri) {
      let gcsUriToUse = clip.gcs_uri;
      
      // If auto-balance is enabled, check for corrected version in clip analysis
      if (autoBalanceBrightness && clipAnalyses) {
        const analysis = clipAnalyses.get(clipId);
        // The analysis object may have corrected_gcs_uri at the root level (from join)
        const correctedUri = (analysis as { corrected_gcs_uri?: string } | undefined)?.corrected_gcs_uri;
        if (correctedUri) {
          console.log(`[Shotstack] Using brightness-corrected video for clip ${clipId.substring(0, 8)}`);
          gcsUriToUse = correctedUri;
        } else {
          console.log(`[Shotstack] No corrected video for clip ${clipId.substring(0, 8)}, using original`);
        }
      }
      
      const signedUrl = await generateSignedUrl(gcsUriToUse, 60);
      signedUrlMap.set(clipId, signedUrl);
    }
  }

  // Build Shotstack clips for the video track
  // Video segment info will be built after we know voiceover duration
  // FIX: Validate and cap segment timestamps to actual clip duration to prevent black frames
  const videoSegmentInfo = timelineSegments.map((segment, index) => {
    const clip = findClip(segment.clip_id);
    
    if (!clip || !clip.gcs_uri) {
      throw new Error(`Clip not found or missing GCS URI: ${segment.clip_id} (available: ${clips.map(c => c.id).join(', ')})`);
    }

    // Use signed URL for private bucket access
    const sourceUrl = signedUrlMap.get(clip.id);
    if (!sourceUrl) {
      throw new Error(`Failed to generate signed URL for clip: ${clip.id}`);
    }
    
    // FIX: Validate and cap timestamps to actual clip duration
    let trimStart = segment.use_from_clip_start;
    let trimEnd = segment.use_from_clip_end;
    const clipMaxDuration = clipDurationMap.get(clip.id);
    
    if (clipMaxDuration && clipMaxDuration > 0) {
      // Cap timestamps to actual clip duration with small buffer for safety
      const effectiveMaxDuration = clipMaxDuration - 0.1; // 100ms safety buffer
      
      if (trimStart >= effectiveMaxDuration) {
        console.warn(`[Shotstack] FIX: Segment ${index} trim_start (${trimStart.toFixed(2)}s) exceeds clip duration (${clipMaxDuration.toFixed(2)}s), capping to ${Math.max(0, effectiveMaxDuration - 1).toFixed(2)}s`);
        trimStart = Math.max(0, effectiveMaxDuration - 1);
      }
      
      if (trimEnd > clipMaxDuration) {
        console.warn(`[Shotstack] FIX: Segment ${index} trim_end (${trimEnd.toFixed(2)}s) exceeds clip duration (${clipMaxDuration.toFixed(2)}s), capping to ${clipMaxDuration.toFixed(2)}s`);
        trimEnd = clipMaxDuration;
      }
      
      // Ensure trim_start < trim_end after capping
      if (trimStart >= trimEnd) {
        console.warn(`[Shotstack] FIX: Segment ${index} has invalid range after capping (${trimStart.toFixed(2)}-${trimEnd.toFixed(2)}), adjusting`);
        trimEnd = Math.min(trimStart + 0.5, clipMaxDuration); // At least 0.5s segment
        if (trimStart >= trimEnd) {
          trimStart = Math.max(0, trimEnd - 0.5);
        }
      }
    }
    
    return {
      index,
      clipId: segment.clip_id,
      sourceUrl,
      trim: trimStart,
      originalLength: trimEnd - trimStart,
      start: segment.final_start_time,
    };
  });

  // Build ONE continuous voiceover for smooth, natural speech flow
  // Instead of generating separate TTS per segment (which causes choppy audio)
  console.log('[Shotstack] Generating continuous voiceover audio...');
  
  // Collect all spoken text with segment timing info
  const segmentTexts: Array<{
    segmentIndex: number;
    spokenText: string;
    wordCount: number;
    clipId: string;
    sourceUrl: string;
    trim: number;
    maxAvailableLength: number; // Max footage available from source clip
  }> = [];
  
  let combinedText = '';
  for (let i = 0; i < timelineSegments.length; i++) {
    const segment = timelineSegments[i];
    const spokenText = segment.script?.spoken_text?.trim() || '';
    const segInfo = videoSegmentInfo[i];
    
    if (spokenText && segInfo) {
      const words = spokenText.split(/\s+/).filter(w => w);
      segmentTexts.push({
        segmentIndex: i,
        spokenText,
        wordCount: words.length,
        clipId: segInfo.clipId,
        sourceUrl: segInfo.sourceUrl,
        trim: segInfo.trim,
        maxAvailableLength: segInfo.originalLength, // Store max available footage
      });
      
      // Add space between segments for natural pause
      if (combinedText) combinedText += ' ';
      combinedText += spokenText;
    }
  }
  
  if (!combinedText.trim()) {
    console.error('[Shotstack] No spoken text found in any segment - cannot render without voiceover');
    throw new Error('Edit plan has no spoken_text; cannot render video without voiceover and subtitles.');
  }
 
  const voiceoverClips: Array<{
    asset: { type: string; src: string };
    start: number;
    length: number;
  }> = [];

  // Store segment timing derived from voiceover word timings
  // This is the KEY to perfect sync: video segments are timed to match when their text is spoken
  const syncedVideoSegments: Array<{
    segmentIndex: number;
    clipId: string;
    sourceUrl: string;
    trim: number;
    maxAvailableLength: number; // Max footage available from this source clip segment
    videoStart: number;    // When this video segment should start (synced to voiceover)
    videoLength: number;   // How long this video segment should play
    wordTimings: WordTiming[];
    spokenText: string;
  }> = [];

  let totalVoiceoverDuration = 0;

  if (combinedText.trim()) {
    // Generate ONE TTS call for all text combined - this creates natural flowing speech
    const ttsKey = editPlanId 
      ? `plan_${editPlanId}_full`
      : `full_${Date.now()}`;
    
    console.log(`[Shotstack] Synthesizing full voiceover: "${combinedText.substring(0, 80)}..."`);
    
    try {
      const fullTtsResult = await synthesizeVoiceWithTimestamps(combinedText, ttsKey);
      
      if (fullTtsResult.audioUrl && fullTtsResult.wordTimings.length > 0) {
        // Calculate total audio duration from word timings
        const lastWordEnd = fullTtsResult.wordTimings[fullTtsResult.wordTimings.length - 1].end;
        const naturalVoiceoverDuration = lastWordEnd + 0.3; // Small buffer for natural ending
        
        // Determine final video duration:
        // - If target duration is specified, use it (but ensure voiceover fits)
        // - Otherwise use voiceover duration
        if (targetDuration > 0) {
          // Video should match target duration, but must be at least as long as voiceover
          totalVoiceoverDuration = Math.max(naturalVoiceoverDuration, targetDuration);
          console.log(`[Shotstack] Using target duration: ${targetDuration}s (voiceover: ${naturalVoiceoverDuration.toFixed(2)}s, final: ${totalVoiceoverDuration.toFixed(2)}s)`);
        } else {
          totalVoiceoverDuration = naturalVoiceoverDuration;
        }
        
        // Audio starts at time 0 for simplicity - video will be synced to this
        // CRITICAL: Round audio length to 3 decimal places for precision consistency
        const roundedAudioLength = Math.round(naturalVoiceoverDuration * 1000) / 1000;
        voiceoverClips.push({
          asset: {
            type: 'audio',
            src: fullTtsResult.audioUrl
          },
          start: 0,
          length: roundedAudioLength
        });
        
        console.log(`[Shotstack] Added continuous voiceover: start=0, length=${roundedAudioLength.toFixed(3)}, words=${fullTtsResult.wordTimings.length}`);
        
        // NOW THE KEY PART: Split word timings back to segments and derive VIDEO timing from them
        // Each video segment starts when its first word is spoken and ends when its last word ends
        let wordIndex = 0;
        for (const segInfo of segmentTexts) {
          const segmentWordTimings: WordTiming[] = [];
          
          // Take the next N words for this segment
          for (let w = 0; w < segInfo.wordCount && wordIndex < fullTtsResult.wordTimings.length; w++) {
            segmentWordTimings.push(fullTtsResult.wordTimings[wordIndex]);
            wordIndex++;
          }
          
          if (segmentWordTimings.length > 0) {
            const firstWordStart = segmentWordTimings[0].start;
            const lastWordEnd = segmentWordTimings[segmentWordTimings.length - 1].end;
            
            // Video segment timing is DERIVED from voiceover word timing
            // This ensures perfect sync: video changes exactly when the spoken content for that segment begins
            syncedVideoSegments.push({
              segmentIndex: segInfo.segmentIndex,
              clipId: segInfo.clipId,
              sourceUrl: segInfo.sourceUrl,
              trim: segInfo.trim,
              maxAvailableLength: segInfo.maxAvailableLength, // Carry forward max available footage
              videoStart: firstWordStart,  // Video starts when first word of segment is spoken
              videoLength: lastWordEnd - firstWordStart + 0.15, // Small buffer for natural transition
              wordTimings: segmentWordTimings,
              spokenText: segInfo.spokenText,
            });
            
            console.log(`[Shotstack] Segment ${segInfo.segmentIndex}: synced to voiceover ${firstWordStart.toFixed(2)}-${lastWordEnd.toFixed(2)}s (${segmentWordTimings.length} words), maxAvailable=${segInfo.maxAvailableLength.toFixed(2)}s`);
          }
        }
        
        // CRITICAL FIX: Simplified, reliable approach to eliminate gaps AND freezes
        // Key principle: Each segment starts EXACTLY when the previous one ends (no gaps, no overlaps)
        // Exception: Cross-clip transitions get a subtle overlap for smooth visual transition
        
        const CROSS_CLIP_OVERLAP_SECONDS = 0.03; // Subtle overlap for cross-clip transitions (reduced from 0.05 to minimize glitches)
        
        // SIMPLIFIED: Process segments sequentially, calculating exact start times
        // This eliminates complex time-shift calculations that can cause glitches
        let runningTime = 0;
        
        for (let i = 0; i < syncedVideoSegments.length; i++) {
          const current = syncedVideoSegments[i];
          const next = syncedVideoSegments[i + 1];
          const prev = syncedVideoSegments[i - 1];
          
          // For first segment, start at time 0
          // For subsequent segments, start exactly when the previous segment ends
          if (i === 0) {
            current.videoStart = 0;
          } else {
            // Check if transitioning between different clips
            const isTransitionFromDifferentClip = prev && prev.clipId !== current.clipId;
            
            // For cross-clip transitions, overlap slightly for smoother visual
            // For same-clip continuations, start exactly at previous end (no overlap)
            if (isTransitionFromDifferentClip) {
              current.videoStart = Math.max(0, runningTime - CROSS_CLIP_OVERLAP_SECONDS);
            } else {
              current.videoStart = runningTime;
            }
          }
          
          // Calculate desired length based on voice timing
          let desiredLength: number;
          if (next) {
            // Use word timing to determine segment length
            const lastWordEnd = current.wordTimings.length > 0 
              ? current.wordTimings[current.wordTimings.length - 1].end 
              : 0;
            const nextFirstWord = next.wordTimings.length > 0 
              ? next.wordTimings[0].start 
              : lastWordEnd;
            
            // Segment should play until the next segment's first word starts
            // Add tiny buffer (0.05s) to ensure no gap between spoken words
            desiredLength = (nextFirstWord - (current.wordTimings[0]?.start || 0)) + 0.05;
            
            // Ensure minimum length
            desiredLength = Math.max(0.5, desiredLength);
            
            const isDifferentClip = current.clipId !== next.clipId;
            if (isDifferentClip) {
              console.log(`[Shotstack] Video segment ${i}: cross-clip transition to segment ${i+1}`);
            } else {
              console.log(`[Shotstack] Video segment ${i}: same clip continuation`);
            }
          } else {
            // Last segment: extend to total voiceover duration
            desiredLength = totalVoiceoverDuration - current.videoStart;
            console.log(`[Shotstack] Video segment ${i}: LAST segment, desired length=${desiredLength.toFixed(2)}s`);
          }
          
          // Ensure we don't exceed available footage
          const actualLength = Math.min(desiredLength, current.maxAvailableLength);
          
          if (actualLength < desiredLength) {
            console.log(`[Shotstack] Video segment ${i}: CAPPED from ${desiredLength.toFixed(2)}s to ${actualLength.toFixed(2)}s (max available: ${current.maxAvailableLength.toFixed(2)}s)`);
          }
          
          current.videoLength = actualLength;
          runningTime = current.videoStart + current.videoLength;
          
          console.log(`[Shotstack] Video segment ${i}: clipId=${current.clipId.substring(0,8)}, start=${current.videoStart.toFixed(2)}, length=${current.videoLength.toFixed(2)}, end=${runningTime.toFixed(2)}`);
        }
        
        // CRITICAL: Verify total video coverage matches voiceover duration
        // If video track is shorter than voiceover, we need to ADD more video segments
        if (syncedVideoSegments.length > 0) {
          let lastSeg = syncedVideoSegments[syncedVideoSegments.length - 1];
          let videoEndTime = lastSeg.videoStart + lastSeg.videoLength;
          
          if (videoEndTime < totalVoiceoverDuration) {
            const gap = totalVoiceoverDuration - videoEndTime;
            console.log(`[Shotstack] WARNING: Video track ends at ${videoEndTime.toFixed(2)}s but voiceover ends at ${totalVoiceoverDuration.toFixed(2)}s. Gap: ${gap.toFixed(2)}s`);
            
            // INTELLIGENT FILLER SELECTION:
            // 1. Prioritize recently shown clips for visual continuity
            // 2. Use DIFFERENT portions of clips (different trim points) when possible
            // 3. Track which portions have been used to avoid repetition
            
            // Build a map of all available clip portions
            // Each clip may have multiple usable portions at different trim points
            interface ClipPortion {
              clipId: string;
              sourceUrl: string;
              trim: number;         // Start point in source
              maxLength: number;    // Max available from this trim point
              recencyScore: number; // Higher = more recent (better for continuity)
              used: boolean;
            }
            
            const clipPortions: ClipPortion[] = [];
            
            // First, add the original segment portions with recency scores
            // Reverse order so most recent segments have higher priority
            for (let i = segmentTexts.length - 1; i >= 0; i--) {
              const seg = segmentTexts[i];
              const recencyScore = segmentTexts.length - i; // Higher for later segments
              
              clipPortions.push({
                clipId: seg.clipId,
                sourceUrl: seg.sourceUrl,
                trim: seg.trim,
                maxLength: seg.maxAvailableLength,
                recencyScore,
                used: false,
              });
              
              // Also add alternative portions of the same clip with offset trims
              // This gives us more visual variety while maintaining clip continuity
              const clipTotalDuration = seg.trim + seg.maxAvailableLength;
              
              // Try adding a portion from the START of the clip (if different from current trim)
              if (seg.trim > 1.0) {
                clipPortions.push({
                  clipId: seg.clipId,
                  sourceUrl: seg.sourceUrl,
                  trim: 0,
                  maxLength: Math.min(seg.trim, clipTotalDuration), // Use footage before original trim
                  recencyScore: recencyScore * 0.8, // Slightly lower priority
                  used: false,
                });
              }
              
              // Try adding a portion from AFTER the used segment
              const afterTrim = seg.trim + seg.maxAvailableLength;
              if (clipTotalDuration > afterTrim + 0.5) {
                clipPortions.push({
                  clipId: seg.clipId,
                  sourceUrl: seg.sourceUrl,
                  trim: afterTrim,
                  maxLength: clipTotalDuration - afterTrim,
                  recencyScore: recencyScore * 0.9, // Slightly lower priority
                  used: false,
                });
              }
            }
            
            // Sort by recency score (highest first) for best visual continuity
            clipPortions.sort((a, b) => b.recencyScore - a.recencyScore);
            
            console.log(`[Shotstack] Available clip portions for filler: ${clipPortions.length}`);
            
            let remainingGap = gap;
            const maxIterations = 50;
            let iterations = 0;
            let portionIndex = 0;
            
            while (remainingGap > 0.1 && iterations < maxIterations) {
              iterations++;
              
              // Find the next unused portion, cycling through if needed
              let foundPortion: ClipPortion | null = null;
              let searchCount = 0;
              
              while (searchCount < clipPortions.length) {
                const candidate = clipPortions[portionIndex % clipPortions.length];
                portionIndex++;
                searchCount++;
                
                if (!candidate.used && candidate.maxLength >= 0.3) {
                  foundPortion = candidate;
                  candidate.used = true;
                  break;
                }
              }
              
              // If all portions are used, reset and allow reuse
              if (!foundPortion) {
                for (const p of clipPortions) p.used = false;
                foundPortion = clipPortions[0];
                if (foundPortion) foundPortion.used = true;
              }
              
              if (!foundPortion || foundPortion.maxLength < 0.3) {
                console.log(`[Shotstack] No suitable filler portion found, breaking`);
                break;
              }
              
              // Calculate how much footage to use
              const useLength = Math.min(foundPortion.maxLength, remainingGap);
              
              // Get current video end time
              const currentEnd = syncedVideoSegments[syncedVideoSegments.length - 1].videoStart + 
                                 syncedVideoSegments[syncedVideoSegments.length - 1].videoLength;
              
              // Add the filler segment
              const fillSegment = {
                segmentIndex: syncedVideoSegments.length,
                clipId: foundPortion.clipId,
                sourceUrl: foundPortion.sourceUrl,
                trim: foundPortion.trim,
                maxAvailableLength: foundPortion.maxLength,
                videoStart: currentEnd,
                videoLength: useLength,
                wordTimings: [],
                spokenText: '',
              };
              
              syncedVideoSegments.push(fillSegment);
              remainingGap -= useLength;
              
              console.log(`[Shotstack] Added INTELLIGENT filler: clip=${foundPortion.clipId.substring(0, 8)}, trim=${foundPortion.trim.toFixed(2)}, length=${useLength.toFixed(2)}s, recency=${foundPortion.recencyScore.toFixed(1)}, remaining=${remainingGap.toFixed(2)}s`);
            }
            
            // Final verification
            const finalLastSeg = syncedVideoSegments[syncedVideoSegments.length - 1];
            const finalVideoEnd = finalLastSeg.videoStart + finalLastSeg.videoLength;
            console.log(`[Shotstack] After intelligent fill: video ends at ${finalVideoEnd.toFixed(2)}s, voiceover ends at ${totalVoiceoverDuration.toFixed(2)}s`);
          }
        }
      }
    } catch (error) {
      console.error('[Shotstack] Failed to generate continuous voiceover:', error);
    }
  }

  console.log(`[Shotstack] Generated ${voiceoverClips.length} voiceover clips, ${syncedVideoSegments.length} synced video segments`);
  
  // Log if brightness/contrast balancing is enabled
  if (autoBalanceBrightness) {
    console.log('[Shotstack] Auto brightness/contrast balancing ENABLED');
  }

  // Build video clips using the synced timing from voiceover
  // Apply brightness/contrast corrections if auto-balancing is enabled
  const shotstackClips: Array<{
    asset: { type: string; src: string; trim: number; volume?: number };
    length: number;
    start: number;
    filter?: string;
  }> = [];
  
  if (syncedVideoSegments.length > 0) {
    // Use voiceover-synced timing for video segments
    for (const seg of syncedVideoSegments) {
      // CRITICAL: Round to 3 decimal places to avoid floating-point precision issues
      // that can cause micro-glitches in Shotstack rendering
      const roundedStart = Math.round(seg.videoStart * 1000) / 1000;
      const roundedLength = Math.round(seg.videoLength * 1000) / 1000;
      const roundedTrim = Math.round(seg.trim * 1000) / 1000;
      
      const clip: {
        asset: { type: string; src: string; trim: number; volume?: number };
        length: number;
        start: number;
        filter?: string;
      } = {
        asset: {
          type: 'video',
          src: seg.sourceUrl,
          trim: roundedTrim,
          volume: 0  // Mute original video audio - only ElevenLabs voiceover should be heard
        },
        length: roundedLength,
        start: roundedStart
      };
      
      // Brightness/contrast correction is now applied via FFmpeg-preprocessed clips
      // The signed URL already points to the corrected video if available
      
      shotstackClips.push(clip);
    }
  } else {
    // Fallback: No voiceover, use original segment timing
    let accumulatedTime = 0;
    for (const seg of videoSegmentInfo) {
      shotstackClips.push({
        asset: {
          type: 'video',
          src: seg.sourceUrl,
          trim: seg.trim,
          volume: 0  // Mute original video audio
        },
        length: seg.originalLength,
        start: accumulatedTime
      });
      accumulatedTime += seg.originalLength;
    }
  }

  // Build clean viral-style subtitle clips using the synced video segments
  console.log('[Shotstack] Building viral-style subtitle clips...');
  const subtitleClips: Array<{ asset: unknown; start: number; length: number }> = [];

  for (const segmentData of syncedVideoSegments) {
    const words = segmentData.spokenText.trim().split(/\s+/).filter((w: string) => w);
    
    if (words.length === 0 || segmentData.wordTimings.length === 0) {
      console.log(`[Shotstack] Segment ${segmentData.segmentIndex}: No words or timings, skipping subtitles`);
      continue;
    }
    
    // Generate karaoke-style word-by-word clips with user's subtitle settings
    // Subtitles are synced to voiceover word timings (which video is also synced to)
    const karaokeClips = buildKaraokeSubtitleClips(
      0, // Subtitles start at time 0, word timings are already absolute
      segmentData.wordTimings,
      words,
      settings
    );
    
    subtitleClips.push(...karaokeClips);
    console.log(`[Shotstack] Added ${karaokeClips.length} karaoke subtitle clips for segment ${segmentData.segmentIndex}`);
  }

  console.log(`[Shotstack] Generated ${subtitleClips.length} total subtitle clips`);

  // Build tracks array - IMPORTANT: In Shotstack, tracks[0] is rendered ON TOP
  // So subtitles must come FIRST, then audio, then video at the bottom
  const tracks: Array<{ clips: unknown[] }> = [];

  // Add subtitle track FIRST (will be rendered on top)
  if (subtitleClips.length > 0) {
    tracks.push({ clips: subtitleClips });
  }

  // Add audio track (doesn't affect visual layering)
  if (voiceoverClips.length > 0) {
    tracks.push({ clips: voiceoverClips });
  }

  // Add video track LAST (will be at the bottom/background)
  tracks.push({ clips: shotstackClips });

  // Build the full Shotstack edit JSON
  const shotstackEdit = {
    timeline: {
      tracks: tracks
    },
    output: {
      format: 'mp4',
      resolution: 'hd', // 1080p
      aspectRatio: '9:16' // Vertical video for social media
    }
  };

  console.log('[Shotstack] Built edit with', shotstackClips.length, 'video clips,', voiceoverClips.length, 'audio clips, and', subtitleClips.length, 'subtitle clips');
  
  // LOG PROOF: Show first subtitle clip's HTML to verify styling is applied
  if (subtitleClips.length > 0) {
    const firstSubClip = subtitleClips[0] as { asset: { html?: string } };
    console.log('[Shotstack] FIRST SUBTITLE CLIP HTML:', firstSubClip.asset?.html?.substring(0, 500) || 'N/A');
  }
  return shotstackEdit;
}
