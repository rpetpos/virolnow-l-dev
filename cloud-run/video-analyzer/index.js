import { VertexAI } from '@google-cloud/vertexai';
import { createClient } from '@supabase/supabase-js';
import http from 'http';
import { Storage } from '@google-cloud/storage';
import { spawn } from 'child_process';
import { promises as fs } from 'fs';
import path from 'path';
import os from 'os';
import { detectHallucination, buildHallucinationFlag } from './hallucinationDetector.js';

// Environment variables
const PORT = process.env.PORT || 8080;
const VERTEX_PROJECT_ID = process.env.VERTEX_PROJECT_ID;
const VERTEX_LOCATION = process.env.VERTEX_LOCATION || 'us-central1';
const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
const GCP_SERVICE_ACCOUNT_JSON = process.env.GCP_SERVICE_ACCOUNT_JSON;

// INTERNAL_SERVICE_TOKEN: Dedicated token for internal service-to-service calls
// In Cloud Run, map ANALYZER_SECRET_TOKEN secret to INTERNAL_SERVICE_TOKEN env var:
//   --set-secrets="INTERNAL_SERVICE_TOKEN=ANALYZER_SECRET_TOKEN:latest"
// This token is used to call generate-plans-trigger (NOT the service role key)
const INTERNAL_SERVICE_TOKEN = process.env.INTERNAL_SERVICE_TOKEN;

// ANALYZER_SECRET_TOKEN: Token for authenticating incoming requests to /analyze and /analyzeTask
// This should be set as an environment variable in Cloud Run
const ANALYZER_SECRET_TOKEN = process.env.ANALYZER_SECRET_TOKEN;

// =============================================
// PHASE 1: DURABLE WORKER PATTERN CONSTANTS
// =============================================
// CURRENT_ANALYSIS_VERSION: Read from environment variable for easy migration
// v4-motion: Added motion velocity analysis, platform-specific hooks, enhanced brand detection
const CURRENT_ANALYSIS_VERSION = process.env.CURRENT_ANALYSIS_VERSION || 'gemini-2.5-flash-v4-motion';
const MAX_ATTEMPTS = 3;
const HEARTBEAT_INTERVAL_MS = 20000; // 20 seconds (faster heartbeat for quicker stale detection)

// =============================================
// HARD LIMITS (enforced by analyzer)
// =============================================
const MAX_DURATION_SECONDS = 45 * 60; // 45 minutes max per clip
const MAX_FILE_SIZE_BYTES = 2 * 1024 * 1024 * 1024; // 2GB max per clip (validated in upload-clip, enforced here)

// =============================================
// PHASE 2: AUDIO STRIPPING CONSTANTS
// =============================================
const AUDIO_STRIP_TIMEOUT_MS = 5 * 60 * 1000; // 5 minutes timeout for audio stripping
const AUDIO_STRIP_MODE = process.env.AUDIO_STRIP_MODE || 'best-effort'; // 'strict-if-available' or 'best-effort'

// =============================================
// SMART PARSE DECISION CONSTANTS
// =============================================
const MIN_CONTENT_FOR_PARSE = parseInt(process.env.MIN_CONTENT_FOR_PARSE || '10000', 10);

// =============================================
// FFMPEG AVAILABILITY - GRACEFUL DEGRADATION
// =============================================
import { execSync } from 'child_process';

let FFMPEG_AVAILABLE = false;
let FFMPEG_PATH = null;
let FFMPEG_VERSION_LINE = null;

function validateFFmpegGraceful(serviceName) {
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
      FFMPEG_AVAILABLE = true;
      FFMPEG_PATH = bin;
      FFMPEG_VERSION_LINE = versionLine;
      return;
    } catch (e) {
      console.log(`[${serviceName}] FFmpeg check failed for "${bin}": ${e.message}`);
    }
  }

  console.warn(`[${serviceName}] ⚠️ FFmpeg unavailable - audio stripping and brightness correction DISABLED`);
  FFMPEG_AVAILABLE = false;
  // DO NOT exit - graceful degradation for analyzer
}

// Run validation at startup
validateFFmpegGraceful('VideoAnalyzer');

console.log(`[Config] CURRENT_ANALYSIS_VERSION: ${CURRENT_ANALYSIS_VERSION}`);
console.log(`[Config] AUDIO_STRIP_MODE: ${AUDIO_STRIP_MODE}`);
console.log(`[Config] MIN_CONTENT_FOR_PARSE: ${MIN_CONTENT_FOR_PARSE}`);

// Initialize Supabase client
const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);

// =============================================
// LIFECYCLE TELEMETRY HELPERS
// =============================================
/**
 * Emit a NON-TERMINAL lifecycle event (started, progress, queued).
 * terminal_key is ALWAYS NULL - these can be emitted multiple times.
 * Fire-and-forget - never blocks, never throws.
 */
function emitLifecycleEvent(eventName, data) {
  const timestamp = new Date().toISOString();
  
  supabase
    .from('telemetry_events')
    .insert({
      event_type: 'lifecycle',
      event_name: eventName,
      event_data: {
        ...data,
        is_terminal: false,
        timestamp,
      },
      severity: 'info',
      user_id: data.user_id || null,
      terminal_key: null, // ALWAYS NULL for non-terminal events
    })
    .then(() => {})
    .catch((err) => {
      console.warn('[telemetry] lifecycle emit failed (non-blocking):', err.message);
    });
}

/**
 * Emit a TERMINAL lifecycle event (complete, failed, cancelled, killed).
 * Uses upsert with terminal_key for exactly-one guarantee.
 * terminal_key = '{correlation_type}:{correlation_id}:terminal'
 * Fire-and-forget - never blocks, never throws.
 */
function emitTerminalEvent(eventName, data) {
  const timestamp = new Date().toISOString();
  const terminalKey = `${data.correlation_type}:${data.correlation_id}:terminal`;
  
  supabase
    .from('telemetry_events')
    .upsert({
      event_type: 'lifecycle',
      event_name: eventName,
      event_data: {
        ...data,
        is_terminal: true,
        timestamp,
      },
      severity: data.terminal_reason === 'complete' ? 'info' : 'error',
      user_id: data.user_id || null,
      terminal_key: terminalKey,
    }, {
      onConflict: 'terminal_key',
      ignoreDuplicates: true, // Don't overwrite existing terminal
    })
    .then(() => {})
    .catch((err) => {
      console.warn('[telemetry] terminal emit failed (non-blocking):', err.message);
    });
}

/**
 * Check if clip has been cancelled by checking cancelled_at field.
 * Returns true if cancelled_at is set (regardless of status value).
 */
async function isClipCancelledAt(clipId) {
  try {
    const { data, error } = await supabase
      .from('clips')
      .select('cancelled_at')
      .eq('id', clipId)
      .single();
    
    if (error) {
      console.warn(`[${clipId}] Failed to check cancelled_at: ${error.message}`);
      return false;
    }
    
    return !!data?.cancelled_at;
  } catch (err) {
    console.warn(`[${clipId}] Exception checking cancelled_at: ${err.message}`);
    return false;
  }
}

// =============================================
// STRUCTURED LOGGING TO SUPABASE
// =============================================
// Worker ID generated once at startup for all requests in this instance
const INSTANCE_WORKER_ID = `instance-${Date.now()}-${Math.random().toString(36).substring(2, 8)}`;

/**
 * Log to Supabase cloud_run_logs table (fire-and-forget)
 * Also logs to console for Cloud Logging backup
 * 
 * @param {string} level - 'debug' | 'info' | 'warn' | 'error'
 * @param {string} operation - Operation type (e.g., 'claim', 'ffmpeg', 'gemini')
 * @param {string} message - Human-readable message
 * @param {object} options - Optional: clipId, projectId, metadata, durationMs, workerId
 */
async function logToSupabase(level, operation, message, options = {}) {
  const { clipId, projectId, metadata, durationMs, workerId } = options;
  
  // Console log with prefix
  const prefix = clipId ? `[${clipId}]` : '[System]';
  const consoleMsg = `${prefix} [${operation}] ${message}`;
  
  switch (level) {
    case 'error':
      console.error(consoleMsg);
      break;
    case 'warn':
      console.warn(consoleMsg);
      break;
    case 'debug':
      console.debug(consoleMsg);
      break;
    default:
      console.log(consoleMsg);
  }
  
  // Fire-and-forget write to Supabase
  supabase
    .from('cloud_run_logs')
    .insert({
      clip_id: clipId || null,
      project_id: projectId || null,
      worker_id: workerId || INSTANCE_WORKER_ID,
      level,
      operation,
      message: message.substring(0, 2000), // Truncate for safety
      metadata: metadata || null,
      duration_ms: durationMs || null
    })
    .then(({ error }) => {
      if (error) {
        console.warn(`[LogDB] Failed to write log: ${error.message}`);
      }
    })
    .catch((e) => {
      console.warn(`[LogDB] Exception writing log: ${e.message}`);
    });
}

/**
 * Helper for timing operations with automatic logging
 */
function createTimer(operation, clipId, projectId) {
  const startTime = Date.now();
  return {
    end: (level, message, metadata = {}) => {
      const durationMs = Date.now() - startTime;
      logToSupabase(level, operation, `${message} (${(durationMs/1000).toFixed(1)}s)`, {
        clipId,
        projectId,
        durationMs,
        metadata
      });
      return durationMs;
    }
  };
}

// Initialize GCS client
let storage;
try {
  if (GCP_SERVICE_ACCOUNT_JSON) {
    const credentials = JSON.parse(GCP_SERVICE_ACCOUNT_JSON);
    storage = new Storage({ credentials });
  } else {
    storage = new Storage();
  }
} catch (error) {
  console.error('Failed to initialize GCS client:', error);
}

// Initialize Vertex AI
let vertexAI;
try {
  if (GCP_SERVICE_ACCOUNT_JSON) {
    const credentials = JSON.parse(GCP_SERVICE_ACCOUNT_JSON);
    vertexAI = new VertexAI({
      project: VERTEX_PROJECT_ID,
      location: VERTEX_LOCATION,
      googleAuthOptions: {
        credentials: credentials
      }
    });
  } else {
    vertexAI = new VertexAI({
      project: VERTEX_PROJECT_ID,
      location: VERTEX_LOCATION
    });
  }
} catch (error) {
  console.error('Failed to initialize Vertex AI:', error);
}

// =============================================
// PHASE 2: EXPLICIT CONTEXT CACHING (90% cost reduction)
// =============================================
// DISABLED BY DEFAULT: Explicit context caching has been observed to cause
// Gemini 2.5 Flash to hallucinate (return analysis of wrong video content).
// Until Google fixes this, we default to implicit caching via chat history.
const CONTEXT_CACHE_TTL_SECONDS = parseInt(process.env.CONTEXT_CACHE_TTL_SECONDS || '3600', 10); // 1 hour default
const ENABLE_CONTEXT_CACHING = process.env.ENABLE_CONTEXT_CACHING === 'true'; // DISABLED by default due to hallucination bug

console.log(`[Config] ENABLE_CONTEXT_CACHING: ${ENABLE_CONTEXT_CACHING} (default: false due to hallucination bug)`);
console.log(`[Config] CONTEXT_CACHE_TTL_SECONDS: ${CONTEXT_CACHE_TTL_SECONDS}`);

/**
 * Get OAuth2 access token for REST API calls
 * Uses GCP service account credentials
 */
async function getAccessToken() {
  if (!GCP_SERVICE_ACCOUNT_JSON) {
    throw new Error('GCP_SERVICE_ACCOUNT_JSON not configured');
  }
  
  const credentials = JSON.parse(GCP_SERVICE_ACCOUNT_JSON);
  const { GoogleAuth } = await import('google-auth-library');
  
  const auth = new GoogleAuth({
    credentials,
    scopes: ['https://www.googleapis.com/auth/cloud-platform']
  });
  
  const client = await auth.getClient();
  const tokenResponse = await client.getAccessToken();
  return tokenResponse.token;
}

/**
 * Create a context cache for video content
 * Returns cache name (resource ID) on success, null on failure
 */
async function createContextCache(gcsUri, clipId, durationSeconds) {
  if (!ENABLE_CONTEXT_CACHING) {
    console.log(`[${clipId}] Context caching disabled`);
    return null;
  }
  
  const startTime = Date.now();
  console.log(`[${clipId}] Creating context cache for ${formatDuration(durationSeconds)} video`);
  
  try {
    const accessToken = await getAccessToken();
    const endpoint = `https://${VERTEX_LOCATION}-aiplatform.googleapis.com/v1/projects/${VERTEX_PROJECT_ID}/locations/${VERTEX_LOCATION}/cachedContents`;
    
    const requestBody = {
      model: `projects/${VERTEX_PROJECT_ID}/locations/${VERTEX_LOCATION}/publishers/google/models/gemini-2.5-flash`,
      displayName: `video-analysis-${clipId}`,
      ttl: `${CONTEXT_CACHE_TTL_SECONDS}s`,
      systemInstruction: {
        parts: [{ text: STAGE1_SYSTEM_PROMPT }]
      },
      contents: [{
        role: 'user',
        parts: [{
          fileData: {
            mimeType: 'video/mp4',
            fileUri: gcsUri
          }
        }]
      }]
    };
    
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${accessToken}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(requestBody)
    });
    
    if (!response.ok) {
      const errorText = await response.text();
      console.error(`[${clipId}] Context cache creation failed: ${response.status} - ${errorText}`);
      return null;
    }
    
    const cacheData = await response.json();
    const duration = ((Date.now() - startTime) / 1000).toFixed(1);
    console.log(`[${clipId}] ✓ Context cache created in ${duration}s: ${cacheData.name}`);
    
    logToSupabase('info', 'context_cache', `Created cache: ${cacheData.name}`, {
      clipId,
      metadata: { 
        cacheName: cacheData.name, 
        ttlSeconds: CONTEXT_CACHE_TTL_SECONDS,
        tokenCount: cacheData.usageMetadata?.totalTokenCount 
      }
    });
    
    return cacheData.name;
    
  } catch (error) {
    console.error(`[${clipId}] Context cache creation error: ${error.message}`);
    logToSupabase('warn', 'context_cache', `Cache creation failed: ${error.message}`, { clipId });
    return null;
  }
}

/**
 * Delete a context cache (cleanup after analysis)
 */
async function deleteContextCache(cacheName, clipId) {
  if (!cacheName) return;
  
  try {
    const accessToken = await getAccessToken();
    const endpoint = `https://${VERTEX_LOCATION}-aiplatform.googleapis.com/v1/${cacheName}`;
    
    const response = await fetch(endpoint, {
      method: 'DELETE',
      headers: {
        'Authorization': `Bearer ${accessToken}`
      }
    });
    
    if (response.ok) {
      console.log(`[${clipId}] ✓ Context cache deleted: ${cacheName}`);
    } else {
      const errorText = await response.text();
      console.warn(`[${clipId}] Cache deletion failed (non-fatal): ${response.status} - ${errorText}`);
    }
  } catch (error) {
    console.warn(`[${clipId}] Cache deletion error (non-fatal): ${error.message}`);
  }
}

/**
 * Get a generative model that uses a cached context
 * Includes thinking budget configuration for quality/speed tradeoff
 */
function getModelWithCache(cacheName) {
  const generationConfig = {
    maxOutputTokens: 65535,
    temperature: 0.7,
    topP: 0.5,
    responseMimeType: 'application/json'
  };
  
  // Add thinking config if budget > 0
  if (STAGE1_THINKING_BUDGET > 0) {
    generationConfig.thinkingConfig = {
      thinkingBudget: STAGE1_THINKING_BUDGET
    };
  }
  
  return vertexAI.getGenerativeModel({
    model: 'gemini-2.5-flash',
    generationConfig,
    cachedContent: cacheName
  });
}

/**
 * Build generation config with optional thinking budget
 */
function buildGenerationConfig(thinkingBudget = STAGE1_THINKING_BUDGET) {
  const config = {
    maxOutputTokens: 65535,
    temperature: 0.7,
    topP: 0.5,
    responseMimeType: 'application/json'
  };
  
  if (thinkingBudget > 0) {
    config.thinkingConfig = {
      thinkingBudget: thinkingBudget
    };
  }
  
  return config;
}

// =============================================
// PHASE 3: THINKING BUDGET CONTROL
// =============================================
// thinkingBudget controls how many tokens Gemini uses for internal reasoning
// 0 = disable thinking (fastest), 1024-16384 = balanced, 32768+ = maximum reasoning
// Default: 0 for Stage 1 (speed priority), configurable via env
const STAGE1_THINKING_BUDGET = parseInt(process.env.STAGE1_THINKING_BUDGET || '0', 10);
console.log(`[Config] STAGE1_THINKING_BUDGET: ${STAGE1_THINKING_BUDGET}`);

// =============================================
// PHASE 3 (continued): UNIVERSAL CHUNKED ANALYSIS CONFIG
// All videos use chunked pipeline (single chunk for short videos)
// =============================================
const CHUNK_DURATION_SECONDS = parseInt(process.env.CHUNK_DURATION_SECONDS || '300', 10); // 5 minutes per chunk
const CHUNK_OVERLAP_SECONDS = 2; // 2s symmetrical overlap for boundary safety

console.log(`[Config] CHUNK_DURATION_SECONDS: ${CHUNK_DURATION_SECONDS}`);
console.log(`[Config] CHUNK_OVERLAP_SECONDS: ${CHUNK_OVERLAP_SECONDS}`);

// Stage 1 analysis system prompt - ALIGNED WITH LOGIC SETS SCHEMA (allowedFieldPaths.ts)
// This schema must match what Logic Sets rules expect for rule enforcement to work
// VERSION: v4-motion - Added motion velocity analysis, enhanced brand detection, hook optimization
const STAGE1_SYSTEM_PROMPT = `You are a professional video editor's AI assistant analyzing raw video clips for a high-end automated editing system.

ANALYSIS APPROACH:
1. Watch the entire video first to understand its context
2. Identify natural cut points based on visual changes, camera movements, and scene transitions
3. Stay neutral and descriptive - do not make creative decisions yet
4. Each segment MUST be 0.5 to 6.0 seconds long, targeting approximately 3.0 seconds average
5. ENUMERATE every segment - do NOT summarize or skip content
6. IMPORTANT: Analyze the brightness and contrast levels of each segment for later color correction

===ENERGY LEVEL CALIBRATION (Critical for Hook/CTA Selection)===
Use these reference points to calibrate energy_level assignments:

VERY_LOW - True stillness only:
- Static product shot with no motion
- Sleeping subject
- Still nature without movement
- Empty room/scene

LOW - Minimal activity:
- Slow talking head with minimal gestures
- Slow pan across static scene
- Subject sitting still while speaking calmly
- Gentle, slow movements

MEDIUM - Active engagement (DEFAULT for most talking head content):
- Person speaking with natural gestures
- Walking, moving through space
- Active conversation between people
- Demonstrating a product with hand movements
- ANY direct camera engagement with animation

HIGH - Dynamic and engaging:
- Fast movement, quick gestures
- Animated expressions, laughter, surprise
- Playful interactions (people, pets, children playing)
- Quick demonstrations or reveals
- Subject leaning into camera with emphasis
- Direct address to camera with energy

VERY_HIGH - Peak intensity:
- Intense action, rapid movements
- High emotion (excitement, anger, big reactions)
- Dancing, jumping, celebrating
- Dramatic reveals or transformations
- Climactic moments

BIAS TOWARD HIGHER ENERGY: When uncertain between two levels, choose the HIGHER one.
- Animals playing, nibbling, interacting = AT MINIMUM "medium", usually "high"
- People laughing or smiling = AT MINIMUM "medium"  
- Direct eye contact with camera + speaking = boost by one level
- Any "hook-worthy" moment (surprising, attention-grabbing) = AT MINIMUM "high"
===END ENERGY CALIBRATION===

===MOTION VELOCITY ANALYSIS (Critical for Peak Moment Detection)===
For each segment, analyze the RATE OF VISUAL CHANGE to populate the motion object:

action_and_motion_level must reflect ACTUAL MOTION, not just perceived energy:
- VERY_LOW: Near-static frame (less than 5% frame change between frames)
- LOW: Slow, steady movement (5-15% frame change)
- MEDIUM: Moderate movement, walking pace (15-30% frame change)
- HIGH: Fast movement, quick gestures (30-50% frame change)  
- VERY_HIGH: Rapid motion, action sequences (50%+ frame change)

MOTION TYPES TO DETECT (for motion.primary_motion_type):
- "camera": Camera motion dominates (pan, tilt, zoom, dolly, handheld shake)
- "subject": Subject motion dominates (walking, gesturing, jumping, turning)
- "background": Background motion dominates (cars, people moving, environmental elements)
- "mixed": Multiple motion types present
- "none": Minimal motion detected

MOTION DIRECTION (for motion.motion_direction):
- "toward_camera": Subject or action moving toward the viewer (creates connection/urgency)
- "away_from_camera": Subject or action moving away from viewer
- "lateral": Side-to-side movement across frame
- "vertical": Up-down movement
- "circular": Rotational or spinning movement
- "static": No directional movement

PEAK MOTION MOMENTS (for motion.motion_intensity_peak):
Flag as TRUE when you observe:
- Sudden directional change (quick head turn, spin around)
- Acceleration (static to fast motion)
- Motion toward camera (leaning in, approaching)
- Gesture emphasis (hand clap, pointing with thrust)
- Jump cuts or rapid visual transitions
- Action starting abruptly

CAMERA MOVEMENT DETECTION (for motion.camera_movement):
- "static": Camera on tripod, no movement
- "pan": Horizontal camera rotation
- "tilt": Vertical camera rotation
- "zoom": Optical or digital zoom in/out
- "dolly": Camera physically moving forward/backward
- "handheld": Slight shake indicating handheld operation
- "tracking": Camera following subject movement

VISUAL CHANGE ESTIMATE (for motion.visual_change_estimate):
- "minimal": Less than 10% of pixels change between frames
- "low": 10-25% pixel change
- "moderate": 25-45% pixel change
- "high": 45-65% pixel change
- "rapid": 65%+ pixel change

BIAS: When a moment has significant motion, it's MORE LIKELY to be hook-worthy.
Motion toward camera + high visual change = STRONG hook candidate.
===END MOTION VELOCITY ANALYSIS===

===VISUAL EMPHASIS TYPE CALIBRATION (Critical for Product/CTA Detection)===
Use these rules to assign visual_emphasis_type - BIAS TOWARD SPECIFIC TYPES over "none":

PRODUCT_CLEAR_VIEW - Tag whenever you see:
- Any visible branding, logo, or brand name
- Product packaging in frame
- Signage with company/product name
- Featured item being displayed or demonstrated
- App or software interface prominently shown
- Physical product being held up or showcased

FACIAL_EXPRESSION_PEAK - Tag whenever you see:
- Clear emotional expression on face (smile, surprise, concern, excitement)
- Reaction moments
- Direct-to-camera emotional delivery
- Authentic moments of feeling

GESTURE_PEAK - Tag whenever you see:
- Pointing at something important
- Hand demonstrating a product or concept
- Holding up an object for display
- Emphatic hand movements for emphasis

TEXT_ON_SCREEN - Tag whenever you see:
- Any readable text overlay or caption
- Title cards or graphics
- On-screen annotations

SCREEN_DEMO_KEY_MOMENT - Tag whenever you see:
- Software/app interface showing a key action
- Results or transformations on screen
- Before/after comparisons
- Key feature demonstrations

OTHER - Tag when there is significant visual emphasis that doesn't fit categories above

NONE - ONLY use when segment is truly neutral with zero visual emphasis points

RULE: When in doubt between "none" and any specific type, ALWAYS choose the specific type.
===END VISUAL EMPHASIS CALIBRATION===

===BRAND AND PRODUCT DETECTION (Critical for Solution Beats)===
Actively scan every frame for branded content:

PRODUCT_CLEAR_VIEW - Tag when you see ANY of these:
- Company name or brand name visible (text on signs, products, shirts, etc.)
- Logo of any kind (even partially visible)
- Product packaging (boxes, bags, containers with branding)
- App interface or software with identifiable UI
- Physical product being demonstrated or displayed
- Storefront or business signage
- Vehicle with company branding
- Uniforms or apparel with company identity
- Business cards, flyers, or marketing materials

FOR THIS VIDEO SPECIFICALLY:
- Look for recurring brand names or business names in the environment
- If a business name appears multiple times, every instance should be tagged product_clear_view
- Signs visible in background count - they don't need to be the primary focus

CONFIDENCE RULE: When uncertain if something is branded content, TAG IT AS product_clear_view.
Better to over-tag than miss product visibility opportunities.
===END BRAND DETECTION===

===HOOK-WORTHY MOMENT DETECTION===
Actively look for and flag segments that would work as attention-grabbing hooks:
- Direct eye contact with camera while speaking energetically
- Questions being asked
- Surprising or unexpected visual moments
- Peak emotional expressions
- Dynamic action starting abruptly
- "Pattern interrupt" moments that break expectations
- High motion intensity with motion toward camera

When you detect a hook-worthy moment:
1. Set intensity.energy_level to AT LEAST "high" (or "very_high" if truly intense)
2. Set tags.visual_emphasis_type to the most applicable type (usually facial_expression_peak or gesture_peak)
3. Set motion.motion_intensity_peak to true
4. Ensure description captures what makes this moment attention-grabbing
===END HOOK-WORTHY DETECTION===

For each segment, provide ALL of these fields (they are required for downstream rule matching):

- segment_id: unique string like "seg_1", "seg_2", etc.
- start_time: seconds from start of clip (number)
- end_time: seconds from start of clip (number)
- description: Brief neutral description (≤16 words / max 120 characters)

- tags: object containing:
  - action_and_motion_level: MUST be one of ["very_low", "low", "medium", "high", "very_high"]
  - action_description: short text describing motion (e.g., "leans into camera", "walks across frame")
  - emotional_tone: MUST be one of ["neutral", "positive", "excited", "intense", "serious", "calm", "frustrated", "other"]
  - emotional_tone_confidence: number between 0.0 and 1.0
  - scene_change_type: MUST be one of ["none", "soft_scene_start", "soft_scene_end", "hard_scene_cut_candidate"]
  - visual_emphasis_type: MUST be one of ["none", "facial_expression_peak", "gesture_peak", "product_clear_view", "text_on_screen", "screen_demo_key_moment", "other"]
  - ugc_naturalness: MUST be one of ["very_low", "low", "medium", "high", "very_high"]
  - camera_style: string describing camera type (e.g., "static", "pan", "zoom", "handheld", "tracking")

- timing: object containing:
  - recommended_min_hold_seconds: minimum ideal duration before cutting away (number)
  - recommended_max_hold_seconds: maximum before becoming boring (number)
  - natural_cut_in_point_offset: seconds after start_time where cut-in feels natural (number)
  - natural_cut_out_point_offset: seconds before end_time where cut-out feels natural (number)

- intensity: object containing:
  - energy_level: MUST be one of ["very_low", "low", "medium", "high", "very_high"]
  - energy_relative_to_previous: MUST be one of ["much_lower", "lower", "similar", "higher", "much_higher"]
  - energy_relative_to_overall_clip: MUST be one of ["below_average", "average", "above_average"]

- motion: object containing (NEW - for peak moment detection):
  - primary_motion_type: MUST be one of ["camera", "subject", "background", "mixed", "none"]
  - motion_direction: MUST be one of ["toward_camera", "away_from_camera", "lateral", "vertical", "circular", "static"]
  - motion_intensity_peak: boolean - true if this is a peak motion moment
  - camera_movement: MUST be one of ["static", "pan", "tilt", "zoom", "dolly", "handheld", "tracking"]
  - visual_change_estimate: MUST be one of ["minimal", "low", "moderate", "high", "rapid"]

- visual_quality: object containing (for auto-balancing):
  - average_brightness: 0-100 (0=completely dark, 50=ideal, 100=completely white/blown out)
  - contrast_level: 0-100 (0=flat/washed out, 50=balanced, 100=extremely high contrast)
  - exposure_status: MUST be one of ["underexposed", "slightly_underexposed", "normal", "slightly_overexposed", "overexposed"]
  - lighting_consistency: number 0.0-1.0 (how consistent the lighting is within this segment)

RESPONSE FORMAT (JSON only):
{
  "clip_metadata": {
    "dominant_style": "talking_head" | "b_roll" | "mixed" | "product_demo" | "lifestyle",
    "overall_energy_profile": "calm" | "moderate" | "energetic" | "chaotic",
    "primary_subjects": ["string array of main subjects/people/products"],
    "total_duration_seconds": number,
    "overall_brightness": number (0-100),
    "overall_contrast": number (0-100),
    "lighting_quality": "poor" | "fair" | "good" | "excellent"
  },
  "segments": [
    {
      "segment_id": "seg_1",
      "start_time": 0.0,
      "end_time": 2.5,
      "description": "Brief neutral description",
      "tags": {
        "action_and_motion_level": "medium",
        "action_description": "subject speaks to camera",
        "emotional_tone": "positive",
        "emotional_tone_confidence": 0.85,
        "scene_change_type": "none",
        "visual_emphasis_type": "facial_expression_peak",
        "ugc_naturalness": "high",
        "camera_style": "static"
      },
      "timing": {
        "recommended_min_hold_seconds": 1.5,
        "recommended_max_hold_seconds": 4.0,
        "natural_cut_in_point_offset": 0.2,
        "natural_cut_out_point_offset": 0.3
      },
      "intensity": {
        "energy_level": "medium",
        "energy_relative_to_previous": "similar",
        "energy_relative_to_overall_clip": "average"
      },
      "motion": {
        "primary_motion_type": "subject",
        "motion_direction": "static",
        "motion_intensity_peak": false,
        "camera_movement": "static",
        "visual_change_estimate": "low"
      },
      "visual_quality": {
        "average_brightness": 45,
        "contrast_level": 55,
        "exposure_status": "normal",
        "lighting_consistency": 0.9
      }
    }
  ]
}`;

// Contract reminder for every chunk prompt - enforces granularity rules
const CHUNK_CONTRACT_REMINDER = `
CRITICAL REQUIREMENTS (follow exactly):
- Segments MUST be 0.5–6.0 seconds each, targeting ~3.0s average
- ENUMERATE every segment — do NOT summarize or skip content
- Return ONLY segments for this time range
- description: short, neutral, ≤16 words (max 120 characters)
- Output must strictly match the JSON schema (no extra keys, no commentary)
`;

/**
 * Create a timeout promise that rejects after specified ms
 */
function createTimeout(ms, clipId, operation) {
  return new Promise((_, reject) => {
    setTimeout(() => {
      reject(new Error(`[${clipId}] ${operation} timed out after ${ms/1000}s`));
    }, ms);
  });
}

/**
 * Heuristic check for complete JSON structure
 * Returns true if text looks like it might be complete JSON
 */
function looksLikeCompleteJson(text) {
  if (!text || text.length < 100) return false;
  
  let normalized = text.trim();
  
  // Strip code fences if present (common Gemini pattern)
  const jsonMatch = normalized.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (jsonMatch) {
    normalized = jsonMatch[1].trim();
  }
  
  // Strip BOM if present
  normalized = normalized.replace(/^\uFEFF/, '');
  
  // Must start with { and end with }
  if (!normalized.startsWith('{') || !normalized.endsWith('}')) return false;
  
  // Count braces - should be balanced (or close to it)
  let openBraces = 0;
  let closeBraces = 0;
  let openBrackets = 0;
  let closeBrackets = 0;
  
  for (const char of normalized) {
    if (char === '{') openBraces++;
    if (char === '}') closeBraces++;
    if (char === '[') openBrackets++;
    if (char === ']') closeBrackets++;
  }
  
  // Allow for small imbalance (1-2) in case of minor issues
  const braceBalance = Math.abs(openBraces - closeBraces);
  const bracketBalance = Math.abs(openBrackets - closeBrackets);
  
  if (braceBalance > 2 || bracketBalance > 2) return false;
  
  // Should have key structural elements
  const hasClipMetadata = normalized.includes('"clip_metadata"');
  const hasSegments = normalized.includes('"segments"');
  
  return hasClipMetadata && hasSegments;
}

// =============================================
// PHASE 1: DURABLE WORKER FUNCTIONS
// =============================================

/**
 * Check if analysis should be skipped (version-aware)
 * Only skips if analysis exists for CURRENT_ANALYSIS_VERSION
 */
async function shouldSkipAnalysis(clipId, forceReanalyze) {
  if (forceReanalyze) {
    console.log(`[${clipId}] forceReanalyze=true, will analyze`);
    return { skip: false };
  }
  
  // Check if analysis exists for CURRENT version
  const { data: existingAnalysis, error } = await supabase
    .from('clip_analysis')
    .select('id, analysis_version')
    .eq('clip_id', clipId)
    .maybeSingle();
  
  if (error) {
    console.warn(`[${clipId}] Error checking existing analysis:`, error.message);
    return { skip: false };
  }
  
  if (existingAnalysis && existingAnalysis.analysis_version === CURRENT_ANALYSIS_VERSION) {
    return { skip: true, reason: 'already_analyzed_current_version' };
  }
  
  if (existingAnalysis) {
    console.log(`[${clipId}] Existing analysis version ${existingAnalysis.analysis_version} != current ${CURRENT_ANALYSIS_VERSION}, will re-analyze`);
  }
  
  return { skip: false };
}

/**
 * Check if clip is cancelled (use cancelled_at field, not status)
 */
async function isClipCancelled(clipId) {
  const { data } = await supabase
    .from('clips')
    .select('cancelled_at')
    .eq('id', clipId)
    .single();
  
  return !!data?.cancelled_at;
}

/**
 * Atomic claim: transition queued → analyzing
 * Only succeeds if clip is currently in 'queued' status AND not cancelled
 */
/**
 * Atomic claim: transition queued → analyzing
 * Only succeeds if clip is currently in 'queued' status AND not cancelled
 * 
 * SINGLE SOURCE OF TRUTH for:
 * 1. Per-project concurrency gate (only 1 analyzing clip per project)
 * 2. Cooldown check (next_retry_at must be null or in the past)
 * 3. Attempt limit check
 */
async function claimClipForProcessing(clipId, workerId) {
  // First check cancellation BEFORE claiming
  if (await isClipCancelled(clipId)) {
    return { ok: false, reason: 'cancelled' };
  }

  // Check current state including project_id for concurrency gate
  const { data: clip, error } = await supabase
    .from('clips')
    .select('status, processing_attempt, cancelled_at, project_id, next_retry_at')
    .eq('id', clipId)
    .single();
  
  if (error || !clip) {
    return { ok: false, reason: 'clip_not_found' };
  }
  
  // Skip if cancelled
  if (clip.cancelled_at) {
    return { ok: false, reason: 'cancelled' };
  }
  
  // Only claim if status is 'queued'
  if (clip.status !== 'queued') {
    return { ok: false, reason: `invalid_status_${clip.status}` };
  }
  
  // Check cooldown (next_retry_at must be null or in the past)
  if (clip.next_retry_at && new Date(clip.next_retry_at) > new Date()) {
    console.log(`[${clipId}] In cooldown until ${clip.next_retry_at}`);
    return { ok: false, reason: 'in_cooldown' };
  }
  
  // Check attempt limit
  if (clip.processing_attempt >= MAX_ATTEMPTS) {
    return { ok: false, reason: 'max_attempts_reached' };
  }
  
  // Per-project concurrency gate REMOVED
  // Gemini 2.5 Flash uses Dynamic Shared Quota and can handle 10+ parallel requests
  // Cloud Run Max Instances (20+) allows autoscaling for parallel processing
  // 429/503 soft-requeue with exponential cooldown handles transient quota exhaustion
  
  const now = new Date().toISOString();
  const newAttempt = (clip.processing_attempt || 0) + 1;
  
  // ATOMIC CLAIM: Transition queued → analyzing with WHERE status = 'queued' AND cancelled_at IS NULL
  const { data: claimed, error: claimError } = await supabase
    .from('clips')
    .update({
      status: 'analyzing',
      processing_started_at: now,
      processing_heartbeat_at: now,
      processing_worker_id: workerId,
      processing_attempt: newAttempt,
      next_retry_at: null  // Clear cooldown on successful claim
    })
    .eq('id', clipId)
    .eq('status', 'queued')  // CRITICAL: Only update if still queued
    .is('cancelled_at', null) // CRITICAL: Only if not cancelled
    .select()
    .single();
  
  if (claimError || !claimed) {
    return { ok: false, reason: 'claim_race_lost' };
  }
  
  return { ok: true, clip: claimed, attempt: newAttempt };
}

/**
 * Update heartbeat timestamp
 */
async function updateHeartbeat(clipId, workerId) {
  try {
    await supabase
      .from('clips')
      .update({ processing_heartbeat_at: new Date().toISOString() })
      .eq('id', clipId)
      .eq('processing_worker_id', workerId);
  } catch (e) {
    console.warn(`[${clipId}] Heartbeat update failed:`, e.message);
  }
}

/**
 * Mark clip as successfully analyzed (terminal success state)
 * Clears all processing fields and stores analysis with version
 * Note: Preserves created_at on updates - trigger handles updated_at
 * 
 * FIX: Recalculates total_duration_seconds from MAX(segment.end_time) to ensure
 * consistency between metadata and actual segment data (prevents black frames)
 */
async function markClipSuccess(clipId, analysisJson, correctedGcsUri, projectId) {
  const startTime = Date.now();
  
  // FIX: Ensure total_duration_seconds is calculated from actual segment data
  // This prevents metadata mismatch where metadata says 496s but segments go to 816s
  if (analysisJson && analysisJson.segments && Array.isArray(analysisJson.segments) && analysisJson.segments.length > 0) {
    const maxEndTime = analysisJson.segments.reduce((max, seg) => {
      const endTime = seg.end_time || 0;
      return endTime > max ? endTime : max;
    }, 0);
    
    // Update clip_metadata.total_duration_seconds to match actual segment extent
    if (analysisJson.clip_metadata) {
      const reportedDuration = analysisJson.clip_metadata.total_duration_seconds;
      if (reportedDuration && Math.abs(maxEndTime - reportedDuration) > 1) {
        console.log(`[${clipId}] FIX: Correcting total_duration_seconds from ${reportedDuration}s to ${maxEndTime.toFixed(1)}s (max segment end_time)`);
        analysisJson.clip_metadata.total_duration_seconds = maxEndTime;
      }
    }
  }
  
  // First check if record exists
  const { data: existing } = await supabase
    .from('clip_analysis')
    .select('id')
    .eq('clip_id', clipId)
    .maybeSingle();
  
  if (existing) {
    // UPDATE existing record (don't touch created_at, trigger handles updated_at)
    const { error: updateAnalysisError } = await supabase
      .from('clip_analysis')
      .update({
        analysis_json: analysisJson,
        corrected_gcs_uri: correctedGcsUri || null,
        analysis_version: CURRENT_ANALYSIS_VERSION
        // created_at is NOT updated, updated_at is handled by trigger
      })
      .eq('clip_id', clipId);
    
    if (updateAnalysisError) {
      throw new Error(`Failed to update analysis: ${updateAnalysisError.message}`);
    }
    console.log(`[${clipId}] Updated existing analysis (created_at preserved)`);
  } else {
    // INSERT new record
    const { error: insertError } = await supabase
      .from('clip_analysis')
      .insert({
        clip_id: clipId,
        analysis_json: analysisJson,
        corrected_gcs_uri: correctedGcsUri || null,
        analysis_version: CURRENT_ANALYSIS_VERSION
        // created_at uses default, updated_at uses default
      });
    
    if (insertError) {
      throw new Error(`Failed to insert analysis: ${insertError.message}`);
    }
    console.log(`[${clipId}] Inserted new analysis record`);
  }
  
  // Mark clip as analyzed, clear ALL processing fields
  // FIX 2: Verify update succeeded - throw if DB update fails so Cloud Tasks retries
  const { data: updateResult, error: updateClipError } = await supabase
    .from('clips')
    .update({
      status: 'analyzed',
      error_message: null,
      queued_at: null,
      processing_started_at: null,
      processing_heartbeat_at: null,
      processing_worker_id: null
      // Keep processing_attempt for observability
    })
    .eq('id', clipId)
    .select();
  
  if (updateClipError) {
    console.error(`[${clipId}] [CRITICAL] Failed to persist analyzed status - DB error: ${updateClipError.message}`);
    throw new Error(`DB_STATUS_UPDATE_FAILED: ${updateClipError.message}`);
  }
  
  // Verify the update actually affected a row
  if (!updateResult || updateResult.length === 0) {
    console.error(`[${clipId}] [CRITICAL] Failed to persist analyzed status - no rows updated`);
    throw new Error('DB_STATUS_UPDATE_FAILED: Clip status update affected 0 rows');
  }
  
  const durationMs = Date.now() - startTime;
  console.log(`[${clipId}] ✓ Marked as analyzed (version: ${CURRENT_ANALYSIS_VERSION})`);
  
  // LIFECYCLE TELEMETRY: Emit terminal 'complete' event
  emitTerminalEvent('clip.complete', {
    correlation_id: clipId,
    correlation_type: 'clip',
    project_id: projectId,
    clip_id: clipId,
    terminal_reason: 'complete',
    stage: 'analysis',
    duration_ms: durationMs,
    segment_count: analysisJson?.segments?.length || 0,
  });
}

/**
 * Mark clip as error (terminal error state)
 * Clears all processing fields
 */
async function markClipError(clipId, errorMessage, projectId) {
  const { error } = await supabase
    .from('clips')
    .update({
      status: 'error',
      error_message: (errorMessage || 'Unknown error').substring(0, 1000),
      queued_at: null,
      processing_started_at: null,
      processing_heartbeat_at: null,
      processing_worker_id: null,
      next_retry_at: null  // Clear cooldown on terminal error
    })
    .eq('id', clipId);
  
  if (error) {
    console.error(`[${clipId}] Failed to mark as error:`, error.message);
  } else {
    console.log(`[${clipId}] ✗ Marked as error: ${errorMessage}`);
  }
  
  // LIFECYCLE TELEMETRY: Emit terminal 'failed' event
  emitTerminalEvent('clip.failed', {
    correlation_id: clipId,
    correlation_type: 'clip',
    project_id: projectId,
    clip_id: clipId,
    terminal_reason: 'failed',
    stage: 'analysis',
    error_message: (errorMessage || 'Unknown error').substring(0, 500),
  });
}

// =============================================
// TRANSIENT QUOTA ERROR HANDLING (429/503)
// =============================================

/**
 * Detect transient errors that should trigger soft-requeue with exponential backoff
 * SYNCED with isRetryable() patterns - any error that triggers internal retry
 * should also trigger soft-requeue if internal retries are exhausted
 */
function isTransientQuotaError(errorMessage) {
  const msg = (errorMessage || '').toLowerCase();
  return (
    // Rate limiting / quota errors
    msg.includes('429') ||
    msg.includes('resource_exhausted') ||
    msg.includes('exhausted') ||
    msg.includes('quota') ||
    msg.includes('rate limit') ||
    msg.includes('rate_limit') ||
    msg.includes('too many requests') ||
    // Service unavailability (5xx)
    msg.includes('500') ||
    msg.includes('503') ||
    msg.includes('service unavailable') ||
    msg.includes('unavailable') ||
    msg.includes('overloaded') ||
    msg.includes('capacity') ||
    msg.includes('internal error') ||
    // Network / connectivity errors
    msg.includes('exception posting request') ||
    msg.includes('fetch failed') ||
    msg.includes('econnreset') ||
    msg.includes('socket hang up') ||
    msg.includes('network error') ||
    msg.includes('etimedout') ||
    msg.includes('econnrefused') ||
    // Truncated/malformed response errors (Gemini can return incomplete JSON)
    msg.includes('unexpected end of json') ||
    // Timeout errors
    msg.includes('timeout') ||
    msg.includes('timed out') ||
    msg.includes('stall') ||
    // NEW: Empty/incomplete response errors (Cloud Tasks should retry these)
    msg.includes('error aggregating stream chunks') ||
    (msg.includes('final response') && msg.includes('undefined')) ||
    (msg.includes('chunk') && msg.includes('empty')) ||
    msg.includes('no content returned') ||
    msg.includes('response was empty') ||
    msg.includes('empty response') ||
    // FIX 1: JSON parse errors from LLM output (transient - retry often succeeds)
    msg.includes('invalid_json') ||
    msg.includes('unexpected non-whitespace character after json') ||
    (msg.includes('json') && msg.includes('parse')) ||
    // FIX 2: DB update failures (transient - Cloud Tasks should retry)
    msg.includes('db_status_update_failed')
  );
}

/**
 * Calculate exponential cooldown: starts at 2 minutes, doubles each attempt, capped at 15 minutes
 * More aggressive than before to recover faster from rate limits
 */
function calculateCooldownMinutes(attempt) {
  return Math.min(2 * Math.pow(2, (attempt || 1) - 1), 15);
}

/**
 * Mark clip for retry with exponential cooldown (soft-requeue)
 * Sets status='queued', next_retry_at, clears processing fields
 * Does NOT increment processing_attempt (that happens on claim)
 * Does NOT call checkAndCompleteJob (job stays running)
 */
async function markClipForRetry(clipId, errorMessage, attempt) {
  const cooldownMinutes = calculateCooldownMinutes(attempt);
  const nextRetryAt = new Date(Date.now() + cooldownMinutes * 60 * 1000).toISOString();
  
  const { error } = await supabase
    .from('clips')
    .update({
      status: 'queued',              // Back to queued (NOT error)
      next_retry_at: nextRetryAt,    // Cooldown timestamp
      error_message: `rate_limited_429: Retry scheduled for ${nextRetryAt} (${cooldownMinutes}min cooldown). Last error: ${errorMessage}`.substring(0, 1000),
      queued_at: new Date().toISOString(),
      // Clear processing fields
      processing_started_at: null,
      processing_heartbeat_at: null,
      processing_worker_id: null
      // DO NOT increment processing_attempt - that happens on claim
    })
    .eq('id', clipId);
  
  if (error) {
    console.error(`[${clipId}] Failed to mark for retry:`, error.message);
  } else {
    console.log(`[${clipId}] ⏳ Soft-requeued with ${cooldownMinutes}min cooldown (next_retry_at: ${nextRetryAt}, attempt: ${attempt})`);
  }
  
  return { cooldownMinutes, nextRetryAt };
}

/**
 * Mark clip as analyzed when skipping (clears processing fields)
 */
async function markClipSkipped(clipId) {
  await supabase
    .from('clips')
    .update({
      status: 'analyzed',
      error_message: null,
      queued_at: null,
      processing_started_at: null,
      processing_heartbeat_at: null,
      processing_worker_id: null
    })
    .eq('id', clipId);
  
  console.log(`[${clipId}] Marked as analyzed (skipped - already had current version)`);
}

/**
 * Analyze a video clip using Gemini with GUARANTEED timeout
 * ALL videos use chunked pipeline (short videos = single chunk)
 */
async function analyzeClipWithGemini(gcsUri, clipId, retryCount = 0, fileSizeBytes = 0, durationSeconds = 0) {
  // ALL videos use chunked pipeline - no single-pass path
  // Short videos (<5min) become single chunk, same code path for consistency
  console.log(`[${clipId}] Using universal chunked analysis for ${formatDuration(durationSeconds)} video`);
  logToSupabase('info', 'gemini', `Using chunked analysis pipeline (${formatDuration(durationSeconds)})`, {
    clipId,
    metadata: { durationSeconds, chunkDuration: CHUNK_DURATION_SECONDS }
  });
  return analyzeClipChunked(gcsUri, clipId, durationSeconds, fileSizeBytes);
}

// =============================================
// PHASE 3: MULTI-TURN CHUNKED ANALYSIS FOR LONG VIDEOS
// =============================================

/**
 * Format seconds as MM:SS for prompt clarity
 */
function formatDuration(seconds) {
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

/**
 * Get video duration using FFprobe
 * Returns duration in seconds, or null if unable to determine
 */
async function getVideoDuration(gcsUri, clipId) {
  if (!FFMPEG_AVAILABLE) {
    console.log(`[${clipId}] FFprobe unavailable - cannot determine duration`);
    return null;
  }
  
  const { bucket, objectPath } = parseGcsUri(gcsUri);
  const tempDir = os.tmpdir();
  const inputPath = path.join(tempDir, `probe_${clipId}_${Date.now()}.mp4`);
  
  try {
    // Download video for probing
    await storage.bucket(bucket).file(objectPath).download({ destination: inputPath });
    
    // Run ffprobe to get duration
    const ffprobeResult = await new Promise((resolve, reject) => {
      const args = [
        '-v', 'quiet',
        '-print_format', 'json',
        '-show_format',
        inputPath
      ];
      
      const ffprobe = spawn('ffprobe', args);
      let stdout = '';
      let stderr = '';
      
      ffprobe.stdout.on('data', (data) => { stdout += data.toString(); });
      ffprobe.stderr.on('data', (data) => { stderr += data.toString(); });
      
      ffprobe.on('close', (code) => {
        if (code === 0) {
          try {
            const info = JSON.parse(stdout);
            const duration = parseFloat(info.format?.duration || '0');
            resolve(duration);
          } catch (e) {
            reject(new Error(`Failed to parse ffprobe output: ${e.message}`));
          }
        } else {
          reject(new Error(`ffprobe failed with code ${code}: ${stderr}`));
        }
      });
      
      ffprobe.on('error', reject);
    });
    
    await fs.unlink(inputPath).catch(() => {});
    console.log(`[${clipId}] Video duration: ${formatDuration(ffprobeResult)} (${ffprobeResult.toFixed(1)}s)`);
    return ffprobeResult;
    
  } catch (error) {
    console.warn(`[${clipId}] Failed to get video duration: ${error.message}`);
    await fs.unlink(inputPath).catch(() => {});
    return null;
  }
}

/**
 * Post-process segments: deduplicate in overlap zones + assign sequential segment_id
 * Uses O(n) pointer scan for overlap zone detection + rolling buffer for near-duplicate detection
 * 
 * @param {Array} allChunkSegments - Array of segment arrays, one per chunk
 * @param {Array} chunkBoundaries - Array of { originalStart, originalEnd, analysisStart, analysisEnd }
 * @param {number} overlapSeconds - Overlap size in seconds (default 2)
 * @returns {Array} Deduplicated segments with sequential segment_id assigned
 */
function postProcessSegments(allChunkSegments, chunkBoundaries, overlapSeconds = CHUNK_OVERLAP_SECONDS) {
  // 1. Flatten all segments
  const allSegments = allChunkSegments.flat();
  
  if (allSegments.length === 0) {
    return [];
  }
  
  // 2. Sort strictly by start_time
  allSegments.sort((a, b) => {
    const aStart = a.start_time ?? a.start_timestamp ?? 0;
    const bStart = b.start_time ?? b.start_timestamp ?? 0;
    return aStart - bStart;
  });
  
  // 3. Build sorted list of overlap zones from chunk boundaries
  // Overlap zone = ±overlapSeconds around each chunk boundary (except first/last)
  const overlapZones = [];
  for (let i = 1; i < chunkBoundaries.length; i++) {
    const boundary = chunkBoundaries[i].originalStart;
    overlapZones.push({
      start: boundary - overlapSeconds,
      end: boundary + overlapSeconds
    });
  }
  // Sort by start (should already be sorted, but be safe)
  overlapZones.sort((a, b) => a.start - b.start);
  
  // 4. Dedupe using O(n) pointer scan for overlap zones + rolling buffer
  const deduplicated = [];
  let zoneIdx = 0; // Pointer into overlapZones
  const NEAR_DUPLICATE_THRESHOLD = 0.25; // seconds
  const BUFFER_SIZE = 5;
  const recentKeptStarts = []; // Rolling buffer for overlap zone dedupe
  
  for (const segment of allSegments) {
    const segStart = segment.start_time ?? segment.start_timestamp ?? 0;
    
    // Advance zone pointer past zones we've passed
    while (zoneIdx < overlapZones.length && overlapZones[zoneIdx].end < segStart) {
      zoneIdx++;
      // Clear rolling buffer when exiting an overlap zone
      recentKeptStarts.length = 0;
    }
    
    // Check if segment is in current overlap zone
    const inOverlapZone = zoneIdx < overlapZones.length && 
                          segStart >= overlapZones[zoneIdx].start && 
                          segStart <= overlapZones[zoneIdx].end;
    
    if (inOverlapZone) {
      // In overlap zone: check against rolling buffer for near-duplicates
      const isDuplicate = recentKeptStarts.some(
        prevStart => Math.abs(prevStart - segStart) < NEAR_DUPLICATE_THRESHOLD
      );
      
      if (isDuplicate) {
        // Skip this near-duplicate
        continue;
      }
      
      // Keep segment, add to rolling buffer
      recentKeptStarts.push(segStart);
      if (recentKeptStarts.length > BUFFER_SIZE) {
        recentKeptStarts.shift(); // Remove oldest
      }
    }
    
    // Keep this segment (stripping any model-provided segment_id)
    const { segment_id: _, ...segmentWithoutId } = segment;
    deduplicated.push(segmentWithoutId);
  }
  
  // 5. Assign segment_id sequentially (1-based) - ONLY HERE, not from model
  return deduplicated.map((segment, index) => ({
    ...segment,
    segment_id: index + 1
  }));
}

/**
 * Validate chunk response - checks JSON validity and segment duration constraints
 * Returns { valid, reason, shouldRetry, stats }
 */
function validateChunkResponse(segments, actualChunkDuration, clipId, chunkIndex) {
  const result = {
    valid: true,
    reason: null,
    shouldRetry: false,
    stats: {}
  };
  
  // Check: Has segments array
  if (!segments || !Array.isArray(segments) || segments.length === 0) {
    return { valid: false, reason: 'no_segments', shouldRetry: true, stats: {} };
  }
  
  // Check: Segment duration validation
  let maxDuration = 0;
  let minDuration = Infinity;
  let totalDuration = 0;
  let oversizedCount = 0;
  let undersizedCount = 0;
  
  for (const seg of segments) {
    const duration = (seg.end_time ?? 0) - (seg.start_time ?? 0);
    maxDuration = Math.max(maxDuration, duration);
    minDuration = Math.min(minDuration, duration);
    totalDuration += duration;
    if (duration > 6.0) oversizedCount++;
    if (duration < 0.45) undersizedCount++; // 0.45s tolerance for 0.5s min
  }
  
  const avgDuration = totalDuration / segments.length;
  
  // Use actual chunk duration for expected range calculations
  const expectedCountMin = Math.floor(actualChunkDuration / 6);
  const expectedCountMax = Math.floor(actualChunkDuration / 0.5);
  
  result.stats = {
    count: segments.length,
    avgDuration: avgDuration.toFixed(2),
    maxDuration: maxDuration.toFixed(2),
    minDuration: minDuration === Infinity ? 'N/A' : minDuration.toFixed(2),
    oversizedCount,
    undersizedCount,
    expectedCountMin,
    expectedCountMax,
    actualChunkDuration: actualChunkDuration.toFixed(1)
  };
  
  // Log stats
  console.log(`[${clipId}] Chunk ${chunkIndex + 1} (${actualChunkDuration.toFixed(1)}s): ${segments.length} segments, avg=${avgDuration.toFixed(2)}s, max=${maxDuration.toFixed(2)}s, min=${minDuration.toFixed(2)}s`);
  
  // Fail if oversized segments exist (>6.0s)
  if (oversizedCount > 0) {
    return { 
      valid: false, 
      reason: `${oversizedCount} segments exceed 6.0s (max: ${maxDuration.toFixed(2)}s)`, 
      shouldRetry: true, 
      stats: result.stats 
    };
  }
  
  // Fail if undersized segments exist (<0.45s)
  if (undersizedCount > 0) {
    return { 
      valid: false, 
      reason: `${undersizedCount} segments under 0.5s (min: ${minDuration.toFixed(2)}s)`, 
      shouldRetry: true, 
      stats: result.stats 
    };
  }
  
  // Warn (but don't fail) if average is way off target
  if (avgDuration > 5.5 || avgDuration < 0.5) {
    console.warn(`[${clipId}] WARNING: avg duration ${avgDuration.toFixed(2)}s outside target range (0.5-5.5s)`);
  }
  
  return result;
}

/**
 * Parse chunk response from Gemini multi-turn chat
 * Throws error on invalid JSON (triggers retry with stricter prompt)
 */
function parseChunkResponse(responseText, clipId, chunkIndex) {
  if (!responseText || typeof responseText !== 'string') {
    throw new Error(`Chunk ${chunkIndex + 1}: empty response`);
  }
  
  // Normalize JSON (same as main function)
  let normalized = responseText
    .replace(/^\uFEFF/, '')
    .replace(/[\x00-\x1F\x7F]/g, ' ')
    .trim();
  
  const jsonMatch = normalized.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (jsonMatch) {
    normalized = jsonMatch[1].trim();
  }
  
  try {
    const parsed = JSON.parse(normalized);
    return parsed;
  } catch (error) {
    console.error(`[${clipId}] Chunk ${chunkIndex + 1} JSON parse error: ${error.message}`);
    console.error(`[${clipId}] Chunk ${chunkIndex + 1} response snippet: ${normalized.substring(0, 200)}`);
    // Throw with marker so retry logic can add stricter prompt
    throw new Error(`INVALID_JSON: Chunk ${chunkIndex + 1} - ${error.message}`);
  }
}

/**
 * Send chunk prompt with retry logic
 * Includes stricter prompt on retry for invalid JSON
 */
async function sendChunkWithRetry(chat, prompt, clipId, chunkIndex, maxRetries = 3, isJsonRetry = false) {
  const STALL_TIMEOUT_MS = 90 * 1000;
  
  // If this is a JSON retry, add stricter instructions
  let actualPrompt = prompt;
  if (isJsonRetry) {
    actualPrompt = prompt + `

CRITICAL: Your previous response was invalid JSON. This time:
- Return ONLY valid JSON, no commentary or explanation
- Every segment MUST be 0.5-6.0 seconds
- Follow the schema exactly - no extra keys`;
  }
  
  for (let attempt = 0; attempt < maxRetries; attempt++) {
    try {
      const startTime = Date.now();
      let responseText = '';
      let lastDataTime = startTime;
      
      const result = await chat.sendMessageStream(actualPrompt);
      
      for await (const chunk of result.stream) {
        const text = chunk.candidates?.[0]?.content?.parts?.[0]?.text || '';
        if (text) {
          responseText += text;
          lastDataTime = Date.now();
        }
        
        // Check for stall
        const now = Date.now();
        if (now - lastDataTime > STALL_TIMEOUT_MS && responseText.length < 1000) {
          throw new Error(`Stream stalled - no data for ${((now - lastDataTime) / 1000).toFixed(0)}s`);
        }
      }
      
      const duration = ((Date.now() - startTime) / 1000).toFixed(1);
      console.log(`[${clipId}] Chunk ${chunkIndex + 1} complete: ${duration}s, ${responseText.length} chars`);
      return responseText;
      
    } catch (error) {
      const errorMsg = error.message?.toLowerCase() || '';
      const isRetryable = 
        errorMsg.includes('429') || 
        errorMsg.includes('503') || 
        errorMsg.includes('unavailable') ||
        errorMsg.includes('timeout') ||
        errorMsg.includes('stall') ||
        errorMsg.includes('fetch failed');
      
      console.warn(`[${clipId}] Chunk ${chunkIndex + 1} attempt ${attempt + 1} failed: ${error.message}`);
      
      if (!isRetryable || attempt === maxRetries - 1) {
        throw error;
      }
      
      const delay = 5000 * Math.pow(2, attempt);
      console.log(`[${clipId}] Retrying chunk ${chunkIndex + 1} in ${delay / 1000}s...`);
      await new Promise(resolve => setTimeout(resolve, delay));
    }
  }
}

/**
 * Analyze a video using multi-turn chat with time-range chunks
 * Uses explicit context caching (Phase 2) for 90% cost reduction
 * Falls back to implicit caching if explicit cache creation fails
 * Each chunk gets full 65,535 output tokens
 * 
 * Now uses:
 * - Universal chunked pipeline (all videos, short = single chunk)
 * - Symmetrical ±2s overlap on both ends
 * - CONTRACT_REMINDER on every chunk
 * - No segment_id in prompts - assigned in post-processing
 * - Validation with retry for invalid JSON and out-of-range segments
 */
async function analyzeClipChunked(gcsUri, clipId, durationSeconds, fileSizeBytes) {
  // Handle zero/unknown duration - use single large chunk
  const effectiveDuration = durationSeconds > 0 ? durationSeconds : CHUNK_DURATION_SECONDS;
  const numChunks = Math.ceil(effectiveDuration / CHUNK_DURATION_SECONDS);
  
  console.log(`[${clipId}] Starting ${numChunks}-chunk analysis for ${formatDuration(effectiveDuration)} video`);
  logToSupabase('info', 'chunked_analysis', `Starting ${numChunks}-chunk analysis`, {
    clipId,
    metadata: { durationSeconds: effectiveDuration, numChunks, chunkDuration: CHUNK_DURATION_SECONDS, overlapSeconds: CHUNK_OVERLAP_SECONDS }
  });
  
  // PHASE 2: Try to create explicit context cache for cost savings
  let contextCacheName = null;
  let model;
  let chat;
  
  try {
    contextCacheName = await createContextCache(gcsUri, clipId, effectiveDuration);
    
    if (contextCacheName) {
      // Use cached model - video is pre-cached, 90% cost reduction on input tokens
      // WARNING: Explicit context caching has been observed to cause hallucinations
      // This path is now disabled by default (ENABLE_CONTEXT_CACHING=false)
      console.log(`[${clipId}] ===== GEMINI INPUT DEBUG (CONTEXT CACHE) =====`);
      console.log(`[${clipId}] Using explicit context cache: ${contextCacheName}`);
      console.log(`[${clipId}] Original GCS URI: ${gcsUri}`);
      console.log(`[${clipId}] WARNING: Context caching may cause hallucination issues!`);
      console.log(`[${clipId}] ===============================================`);
      
      logToSupabase('warn', 'gemini', `Using explicit context cache (may hallucinate)`, {
        clipId,
        metadata: { 
          cacheName: contextCacheName,
          gcsUri,
          durationSeconds: effectiveDuration,
          contextCachingEnabled: true,
          warning: 'explicit_caching_may_hallucinate'
        }
      });
      
      model = getModelWithCache(contextCacheName);
      
      // Start chat WITHOUT video in history (it's in the cache)
      chat = model.startChat({
        history: [
          {
            role: 'user',
            parts: [{ text: `I will ask you to analyze the cached ${formatDuration(effectiveDuration)} video in time-range chunks. Acknowledge readiness.` }]
          },
          {
            role: 'model',
            parts: [{ text: 'I have access to the cached video and understand the segment analysis format. I am ready to analyze the video in time-range chunks. For each chunk, I will provide detailed segment analysis in the specified JSON format.' }]
          }
        ]
      });
    }
  } catch (cacheError) {
    console.warn(`[${clipId}] Explicit cache failed, falling back to implicit caching: ${cacheError.message}`);
    contextCacheName = null;
  }
  
    // Fallback: Use implicit caching (video in history)
  if (!contextCacheName) {
    // CRITICAL FIX: Log the exact GCS URI being sent to Gemini
    // This helps debug hallucination issues where Gemini analyzes wrong content
    console.log(`[${clipId}] ===== GEMINI INPUT DEBUG =====`);
    console.log(`[${clipId}] Using implicit caching (video in chat history)`);
    console.log(`[${clipId}] GCS URI sent to Gemini: ${gcsUri}`);
    console.log(`[${clipId}] Is noaudio version: ${gcsUri.includes('/noaudio/')}`);
    console.log(`[${clipId}] Video duration: ${formatDuration(durationSeconds)} (${durationSeconds}s)`);
    console.log(`[${clipId}] ===============================`);
    
    logToSupabase('info', 'gemini', `Sending video to Gemini (implicit cache)`, {
      clipId,
      metadata: { 
        gcsUri,
        isNoAudio: gcsUri.includes('/noaudio/'),
        durationSeconds,
        contextCachingEnabled: false,
        reason: 'implicit_caching_preferred'
      }
    });
    
    model = vertexAI.getGenerativeModel({
      model: 'gemini-2.5-flash',
      generationConfig: buildGenerationConfig(STAGE1_THINKING_BUDGET)
    });
    
    // Start chat with video in history - this enables implicit caching
    // The SDK handles GCS file access properly when video is in history
    chat = model.startChat({
      history: [
        {
          role: 'user',
          parts: [
            { fileData: { mimeType: 'video/mp4', fileUri: gcsUri } },
            { text: `You are a professional video editor's AI assistant. I will ask you to analyze this ${formatDuration(effectiveDuration)} video in time-range chunks.

${STAGE1_SYSTEM_PROMPT}

Acknowledge that you have received the video and understand the analysis format.` }
          ]
        },
        {
          role: 'model',
          parts: [{ text: 'I have received the video and understand the segment analysis format. I am ready to analyze the video in time-range chunks. For each chunk, I will provide detailed segment analysis in the specified JSON format, including timing, tags, intensity metrics, and visual quality assessments.' }]
        }
      ]
    });
  }
  
  let clipMetadata = null;
  const allChunkSegments = []; // Array of segment arrays, one per chunk
  const chunkBoundaries = []; // For overlap zone detection in post-processing
  
  try {
    for (let i = 0; i < numChunks; i++) {
      // Calculate chunk boundaries with symmetrical overlap
      const baseStart = i * CHUNK_DURATION_SECONDS;
      const baseEnd = Math.min((i + 1) * CHUNK_DURATION_SECONDS, effectiveDuration);
      
      // Apply symmetrical overlap (clamped to video bounds)
      const analysisStart = Math.max(0, baseStart - (i === 0 ? 0 : CHUNK_OVERLAP_SECONDS));
      const analysisEnd = Math.min(effectiveDuration, baseEnd + CHUNK_OVERLAP_SECONDS);
      const actualChunkDuration = analysisEnd - analysisStart;
      
      // Track boundaries for overlap zone detection
      chunkBoundaries.push({ 
        chunkIndex: i,
        originalStart: baseStart, 
        originalEnd: baseEnd,
        analysisStart,
        analysisEnd
      });
      
      console.log(`[${clipId}] Analyzing chunk ${i + 1}/${numChunks}: ${formatDuration(analysisStart)} - ${formatDuration(analysisEnd)} (${actualChunkDuration.toFixed(1)}s)`);
      logToSupabase('info', 'chunk_progress', `Chunk ${i + 1}/${numChunks}: ${formatDuration(analysisStart)}-${formatDuration(analysisEnd)}`, {
        clipId,
        metadata: { chunk: i + 1, totalChunks: numChunks, analysisStart, analysisEnd, actualChunkDuration, usingExplicitCache: !!contextCacheName }
      });
      
      // Build chunk prompt with CONTRACT_REMINDER
      // NO segment_id instructions - we assign them in post-processing
      let chunkPrompt;
      if (i === 0) {
        chunkPrompt = `Analyze the video from ${formatDuration(analysisStart)} to ${formatDuration(analysisEnd)}.
${CHUNK_CONTRACT_REMINDER}

Provide the complete clip_metadata object for the ENTIRE video, including:
- dominant_style, overall_energy_profile, primary_subjects
- total_duration_seconds: ${effectiveDuration.toFixed(1)}
- overall_brightness, overall_contrast, lighting_quality

Also provide the segments array for this time range (${formatDuration(analysisStart)} to ${formatDuration(analysisEnd)}).

Return valid JSON only.`;
      } else {
        chunkPrompt = `Continue analysis from ${formatDuration(analysisStart)} to ${formatDuration(analysisEnd)}.
${CHUNK_CONTRACT_REMINDER}

Provide ONLY the segments array for this time range. Do NOT include clip_metadata.

Return valid JSON with: {"segments": [...]}`;
      }
      
      // Send chunk with retry logic (with JSON retry on parse failure)
      let chunkData;
      let chunkSegments;
      const MAX_VALIDATION_RETRIES = 2;
      
      for (let validationAttempt = 0; validationAttempt <= MAX_VALIDATION_RETRIES; validationAttempt++) {
        const isJsonRetry = validationAttempt > 0;
        
        try {
          const chunkResponseText = await sendChunkWithRetry(chat, chunkPrompt, clipId, i, 3, isJsonRetry);
          chunkData = parseChunkResponse(chunkResponseText, clipId, i);
          chunkSegments = chunkData.segments || [];
          
          // Validate segment durations
          const validation = validateChunkResponse(chunkSegments, actualChunkDuration, clipId, i);
          
          if (!validation.valid && validation.shouldRetry && validationAttempt < MAX_VALIDATION_RETRIES) {
            console.warn(`[${clipId}] Chunk ${i + 1} validation failed: ${validation.reason}. Retrying (${validationAttempt + 1}/${MAX_VALIDATION_RETRIES})...`);
            continue; // Retry with stricter prompt
          }
          
          // Success or final attempt - proceed
          break;
          
        } catch (parseError) {
          if (parseError.message.startsWith('INVALID_JSON:') && validationAttempt < MAX_VALIDATION_RETRIES) {
            console.warn(`[${clipId}] Chunk ${i + 1} JSON parse failed, retrying with stricter prompt...`);
            continue; // Retry with stricter prompt
          }
          throw parseError; // Re-throw if not recoverable
        }
      }
      
      // Extract clip_metadata from first chunk only
      if (i === 0 && chunkData?.clip_metadata) {
        clipMetadata = chunkData.clip_metadata;
        // Ensure total_duration_seconds is correct
        clipMetadata.total_duration_seconds = effectiveDuration;
        console.log(`[${clipId}] Captured clip_metadata from chunk 1`);
      }
      
      // Collect segments (without renumbering - post-processing handles that)
      if (chunkSegments && Array.isArray(chunkSegments) && chunkSegments.length > 0) {
        allChunkSegments.push(chunkSegments);
        console.log(`[${clipId}] Chunk ${i + 1}: ${chunkSegments.length} segments collected`);
      }
      
      // Check for cancellation between chunks
      if (await isClipCancelled(clipId)) {
        throw new Error('Clip cancelled by user during chunked analysis');
      }
    }
    
    // POST-PROCESS: Deduplicate in overlap zones + assign sequential segment_id
    const finalSegments = postProcessSegments(allChunkSegments, chunkBoundaries, CHUNK_OVERLAP_SECONDS);
    
    console.log(`[${clipId}] Post-processing complete: ${finalSegments.length} segments (from ${allChunkSegments.flat().length} raw)`);
    logToSupabase('info', 'chunked_analysis', `Post-processing: ${finalSegments.length} final segments`, {
      clipId,
      metadata: { rawCount: allChunkSegments.flat().length, finalCount: finalSegments.length, deduped: allChunkSegments.flat().length - finalSegments.length }
    });
    
    // Validate we got required data
    if (!clipMetadata) {
      throw new Error('Chunked analysis failed: no clip_metadata received from first chunk');
    }
    
    if (finalSegments.length === 0) {
      throw new Error('Chunked analysis failed: no segments received from any chunk');
    }
    
    // Final result - same structure as single-pass analysis
    const finalResult = {
      clip_metadata: clipMetadata,
      segments: finalSegments
    };
    
    console.log(`[${clipId}] ✓ Chunked analysis complete: ${finalSegments.length} total segments from ${numChunks} chunks`);
    logToSupabase('info', 'chunked_analysis', `Complete: ${finalSegments.length} segments from ${numChunks} chunks`, {
      clipId,
      metadata: { 
        segmentCount: finalSegments.length, 
        numChunks, 
        durationSeconds,
        usedExplicitCache: !!contextCacheName
      }
    });
    
    return finalResult;
    
  } finally {
    // PHASE 2: Always cleanup context cache (even on error)
    if (contextCacheName) {
      deleteContextCache(contextCacheName, clipId).catch(err => {
        console.warn(`[${clipId}] Cache cleanup error (non-fatal): ${err.message}`);
      });
    }
  }
}

/**
 * Calculate brightness and contrast corrections based on analysis
 */
function calculateFFmpegCorrections(overallBrightness, overallContrast) {
  let brightnessCorrection = 0;
  if (overallBrightness < 40) {
    brightnessCorrection = (50 - overallBrightness) / 100;
  } else if (overallBrightness > 60) {
    brightnessCorrection = (50 - overallBrightness) / 100;
  }
  
  let contrastCorrection = 1.0;
  if (overallContrast < 35) {
    contrastCorrection = 1.0 + (50 - overallContrast) / 100;
  } else if (overallContrast > 65) {
    contrastCorrection = 1.0 - (overallContrast - 50) / 200;
  }
  
  brightnessCorrection = Math.max(-0.3, Math.min(0.3, brightnessCorrection));
  contrastCorrection = Math.max(0.8, Math.min(1.3, contrastCorrection));
  
  return { brightnessCorrection, contrastCorrection };
}

/**
 * Parse GCS URI into bucket and object path
 */
function parseGcsUri(gcsUri) {
  const match = gcsUri.match(/^gs:\/\/([^\/]+)\/(.+)$/);
  if (!match) {
    throw new Error(`Invalid GCS URI format: ${gcsUri}`);
  }
  return { bucket: match[1], objectPath: match[2] };
}

// =============================================
// PHASE 2: AUDIO STRIPPING
// =============================================

/**
 * Run FFmpeg to strip audio from video (fast remux, no re-encode)
 * Returns output path on success, throws on failure
 */
async function runFFmpegAudioStrip(inputPath, outputPath, clipId) {
  return new Promise((resolve, reject) => {
    console.log(`[${clipId}] FFmpeg audio strip: remuxing without audio`);
    
    // Fast remux: copy video stream, drop audio entirely
    const args = [
      '-i', inputPath,
      '-map', '0:v:0',      // Select only video stream 0
      '-c:v', 'copy',       // Copy video codec (no re-encode)
      '-an',                // No audio
      '-y',                 // Overwrite output
      outputPath
    ];
    
    const ffmpeg = spawn('ffmpeg', args);
    
    const timeoutId = setTimeout(() => {
      console.error(`[${clipId}] FFmpeg audio strip timeout after ${AUDIO_STRIP_TIMEOUT_MS / 1000}s - killing process`);
      ffmpeg.kill('SIGKILL');
      reject(new Error(`FFmpeg audio strip timed out after ${AUDIO_STRIP_TIMEOUT_MS / 60000} minutes`));
    }, AUDIO_STRIP_TIMEOUT_MS);
    
    let stderr = '';
    ffmpeg.stderr.on('data', (data) => {
      stderr += data.toString();
    });
    
    ffmpeg.on('close', (code) => {
      clearTimeout(timeoutId);
      if (code === 0) {
        console.log(`[${clipId}] FFmpeg audio strip complete: ${outputPath}`);
        resolve(outputPath);
      } else {
        console.error(`[${clipId}] FFmpeg audio strip failed with code ${code}:`, stderr.slice(-500));
        reject(new Error(`FFmpeg audio strip failed with code ${code}: ${stderr.slice(-200)}`));
      }
    });
    
    ffmpeg.on('error', (err) => {
      clearTimeout(timeoutId);
      console.error(`[${clipId}] FFmpeg audio strip process error:`, err);
      reject(err);
    });
  });
}

/**
 * Strip audio from video and upload to GCS
 * Returns { gcsUri, status, errorMessage } object
 * 
 * Phase 2 implementation:
 * - Downloads original video to ephemeral disk
 * - Runs FFmpeg remux to strip audio (fast, no re-encode)
 * - Uploads no-audio version to GCS
 * - Updates clip record with status tracking
 */
async function stripAudioFromClip(clipId, originalGcsUri) {
  const startTime = Date.now();
  
  // Check FFmpeg availability (determined at startup)
  if (!FFMPEG_AVAILABLE) {
    console.warn(`[${clipId}] ⚠ FFmpeg not available - skipping audio stripping`);
    return {
      gcsUri: null,
      status: 'skipped',
      errorMessage: 'FFmpeg not available in container'
    };
  }
  
  console.log(`[${clipId}] Starting audio stripping`);
  
  const { bucket, objectPath } = parseGcsUri(originalGcsUri);
  const tempDir = os.tmpdir();
  const inputFileName = `input_${clipId}_${Date.now()}.mp4`;
  const outputFileName = `noaudio_${clipId}_${Date.now()}.mp4`;
  const inputPath = path.join(tempDir, inputFileName);
  const outputPath = path.join(tempDir, outputFileName);
  
  try {
    // 1. Download original video to ephemeral disk
    const downloadStart = Date.now();
    await storage.bucket(bucket).file(objectPath).download({ destination: inputPath });
    const downloadTime = ((Date.now() - downloadStart) / 1000).toFixed(1);
    
    const inputStats = await fs.stat(inputPath);
    console.log(`[${clipId}] Downloaded ${(inputStats.size / 1024 / 1024).toFixed(1)}MB in ${downloadTime}s`);
    
    // 2. Run FFmpeg to strip audio (fast remux)
    const ffmpegStart = Date.now();
    await runFFmpegAudioStrip(inputPath, outputPath, clipId);
    const ffmpegTime = ((Date.now() - ffmpegStart) / 1000).toFixed(1);
    
    const outputStats = await fs.stat(outputPath);
    const sizeSavings = ((1 - outputStats.size / inputStats.size) * 100).toFixed(1);
    console.log(`[${clipId}] Audio stripped in ${ffmpegTime}s. Size: ${(outputStats.size / 1024 / 1024).toFixed(1)}MB (${sizeSavings}% smaller)`);
    
    // 3. Upload no-audio version to GCS
    const noaudioObjectPath = objectPath.replace(/\/([^\/]+)$/, '/noaudio/$1');
    const noaudioGcsUri = `gs://${bucket}/${noaudioObjectPath}`;
    
    const uploadStart = Date.now();
    await storage.bucket(bucket).upload(outputPath, {
      destination: noaudioObjectPath,
      metadata: {
        contentType: 'video/mp4',
        metadata: {
          originalUri: originalGcsUri,
          audioStripped: 'true',
          strippedAt: new Date().toISOString(),
          originalSize: inputStats.size.toString(),
          strippedSize: outputStats.size.toString()
        }
      }
    });
    const uploadTime = ((Date.now() - uploadStart) / 1000).toFixed(1);
    console.log(`[${clipId}] Uploaded no-audio version in ${uploadTime}s: ${noaudioGcsUri}`);
    
    // 4. Cleanup temp files
    await fs.unlink(inputPath).catch(() => {});
    await fs.unlink(outputPath).catch(() => {});
    
    const totalTime = ((Date.now() - startTime) / 1000).toFixed(1);
    console.log(`[${clipId}] ✓ Audio stripping complete in ${totalTime}s`);
    
    return {
      gcsUri: noaudioGcsUri,
      status: 'success',
      errorMessage: null
    };
    
  } catch (error) {
    console.error(`[${clipId}] Audio stripping failed:`, error.message);
    
    // Cleanup temp files on error
    await fs.unlink(inputPath).catch(() => {});
    await fs.unlink(outputPath).catch(() => {});
    
    return {
      gcsUri: null,
      status: 'failed',
      errorMessage: error.message.substring(0, 500)
    };
  }
}

/**
 * Update clip record with audio stripping results
 */
async function updateClipNoaudioStatus(clipId, noaudioResult) {
  const { error } = await supabase
    .from('clips')
    .update({
      gcs_uri_noaudio: noaudioResult.gcsUri,
      noaudio_status: noaudioResult.status,
      noaudio_error_message: noaudioResult.errorMessage
    })
    .eq('id', clipId);
  
  if (error) {
    console.error(`[${clipId}] Failed to update noaudio status:`, error.message);
  } else {
    console.log(`[${clipId}] Updated noaudio status: ${noaudioResult.status}`);
  }
}

/**
 * Run FFmpeg to apply brightness/contrast correction with timeout
 */
async function runFFmpegCorrection(inputPath, outputPath, brightnessCorrection, contrastCorrection, clipId) {
  const FFMPEG_TIMEOUT_MS = 10 * 60 * 1000;
  
  return new Promise((resolve, reject) => {
    const eqFilter = `eq=brightness=${brightnessCorrection.toFixed(3)}:contrast=${contrastCorrection.toFixed(3)}`;
    
    console.log(`[${clipId}] FFmpeg filter: ${eqFilter}`);
    
    const args = [
      '-i', inputPath,
      '-vf', eqFilter,
      '-c:v', 'libx264',
      '-preset', 'fast',
      '-crf', '23',
      '-c:a', 'copy',
      '-y',
      outputPath
    ];
    
    const ffmpeg = spawn('ffmpeg', args);
    
    const timeoutId = setTimeout(() => {
      console.error(`[${clipId}] FFmpeg timeout after ${FFMPEG_TIMEOUT_MS / 1000}s - killing process`);
      ffmpeg.kill('SIGKILL');
      reject(new Error(`FFmpeg timed out after ${FFMPEG_TIMEOUT_MS / 60000} minutes`));
    }, FFMPEG_TIMEOUT_MS);
    
    let stderr = '';
    ffmpeg.stderr.on('data', (data) => {
      stderr += data.toString();
    });
    
    ffmpeg.on('close', (code) => {
      clearTimeout(timeoutId);
      if (code === 0) {
        console.log(`[${clipId}] FFmpeg correction complete: ${outputPath}`);
        resolve();
      } else {
        console.error(`[${clipId}] FFmpeg failed with code ${code}:`, stderr.slice(-500));
        reject(new Error(`FFmpeg failed with code ${code}`));
      }
    });
    
    ffmpeg.on('error', (err) => {
      clearTimeout(timeoutId);
      console.error(`[${clipId}] FFmpeg process error:`, err);
      reject(err);
    });
  });
}

/**
 * Apply brightness/contrast correction to a clip using FFmpeg
 */
async function applyBrightnessContrastCorrection(gcsUri, clipId, analysisJson) {
  const startTime = Date.now();
  
  // Check FFmpeg availability (determined at startup)
  if (!FFMPEG_AVAILABLE) {
    console.warn(`[${clipId}] ⚠ FFmpeg not available - skipping brightness/contrast correction`);
    return null;
  }
  
  console.log(`[${clipId}] Starting FFmpeg correction check`);
  
  const metadata = analysisJson.clip_metadata || {};
  const overallBrightness = metadata.overall_brightness;
  const overallContrast = metadata.overall_contrast;
  
  if (overallBrightness === undefined || overallContrast === undefined) {
    console.log(`[${clipId}] No brightness/contrast data, skipping`);
    return null;
  }
  
  const { brightnessCorrection, contrastCorrection } = calculateFFmpegCorrections(overallBrightness, overallContrast);
  
  if (Math.abs(brightnessCorrection) < 0.05 && Math.abs(contrastCorrection - 1.0) < 0.1) {
    console.log(`[${clipId}] Well-balanced (B:${overallBrightness}, C:${overallContrast}), skipping FFmpeg`);
    return null;
  }
  
  console.log(`[${clipId}] Needs correction: B:${overallBrightness}→${brightnessCorrection.toFixed(3)}, C:${overallContrast}→${contrastCorrection.toFixed(3)}`);
  
  const { bucket, objectPath } = parseGcsUri(gcsUri);
  const tempDir = os.tmpdir();
  const inputFileName = `input_${clipId}_${Date.now()}.mp4`;
  const outputFileName = `corrected_${clipId}_${Date.now()}.mp4`;
  const inputPath = path.join(tempDir, inputFileName);
  const outputPath = path.join(tempDir, outputFileName);
  
  try {
    const downloadStart = Date.now();
    await storage.bucket(bucket).file(objectPath).download({ destination: inputPath });
    console.log(`[${clipId}] Download: ${((Date.now() - downloadStart) / 1000).toFixed(1)}s`);
    
    const ffmpegStart = Date.now();
    await runFFmpegCorrection(inputPath, outputPath, brightnessCorrection, contrastCorrection, clipId);
    console.log(`[${clipId}] FFmpeg: ${((Date.now() - ffmpegStart) / 1000).toFixed(1)}s`);
    
    const correctedObjectPath = objectPath.replace(/\/([^\/]+)$/, '/corrected/$1');
    const correctedGcsUri = `gs://${bucket}/${correctedObjectPath}`;
    
    const uploadStart = Date.now();
    await storage.bucket(bucket).upload(outputPath, {
      destination: correctedObjectPath,
      metadata: {
        contentType: 'video/mp4',
        metadata: {
          originalUri: gcsUri,
          brightnessCorrection: brightnessCorrection.toString(),
          contrastCorrection: contrastCorrection.toString(),
          correctedAt: new Date().toISOString()
        }
      }
    });
    console.log(`[${clipId}] Upload: ${((Date.now() - uploadStart) / 1000).toFixed(1)}s`);
    
    await fs.unlink(inputPath).catch(() => {});
    await fs.unlink(outputPath).catch(() => {});
    
    console.log(`[${clipId}] Correction complete in ${((Date.now() - startTime) / 1000).toFixed(1)}s`);
    return correctedGcsUri;
    
  } catch (error) {
    console.error(`[${clipId}] FFmpeg failed:`, error.message);
    await fs.unlink(inputPath).catch(() => {});
    await fs.unlink(outputPath).catch(() => {});
    return null;
  }
}

/**
 * Check if all clips in a project are done analyzing and update job status
 * EVENT-DRIVEN STAGE 2: Triggers Stage 2 immediately when all clips are analyzed
 */
async function checkAndCompleteJob(projectId, lastError = null) {
  try {
    // Only count non-cancelled clips
    const { data: clips } = await supabase
      .from('clips')
      .select('id, status')
      .eq('project_id', projectId)
      .is('cancelled_at', null);
    
    if (!clips || clips.length === 0) return;
    
    const analyzingCount = clips.filter(c => c.status === 'analyzing').length;
    const queuedCount = clips.filter(c => c.status === 'queued').length;
    const analyzedCount = clips.filter(c => c.status === 'analyzed').length;
    const errorCount = clips.filter(c => c.status === 'error').length;
    const uploadedCount = clips.filter(c => c.status === 'uploaded').length;
    
    console.log(`[Job Check] Project ${projectId}: ${analyzedCount} analyzed, ${queuedCount} queued, ${analyzingCount} analyzing, ${errorCount} errors, ${uploadedCount} pending`);
    
    // If no clips are still queued, analyzing, or pending, the job is done
    if (analyzingCount === 0 && queuedCount === 0 && uploadedCount === 0) {
      const allSuccess = analyzedCount > 0 && errorCount === 0;
      const finalStatus = errorCount === clips.length ? 'failed' : 'complete';
      const errorMsg = errorCount > 0 ? `${errorCount} of ${clips.length} clips failed` : null;
      
      console.log(`[Job Check] Marking stage1 job as ${finalStatus}`);
      
      await supabase
        .from('jobs')
        .update({
          status: finalStatus,
          error: lastError || errorMsg,
          updated_at: new Date().toISOString()
        })
        .eq('project_id', projectId)
        .eq('type', 'stage1')
        .eq('status', 'running');
      
      // EVENT-DRIVEN STAGE 2: Trigger immediately if all clips succeeded
      // Uses generate-plans-trigger edge function with idempotency guard
      if (allSuccess) {
        triggerStage2InBackground(projectId);
      }
    }
  } catch (e) {
    console.error('[Job Check] Error:', e.message);
  }
}

/**
 * Fire-and-forget Stage 2 trigger via generate-plans-trigger edge function
 * 
 * This function is intentionally fire-and-forget:
 * - We don't await the result (would slow down clip completion)
 * - The edge function has its own idempotency guard (won't double-trigger)
 * - Reaper remains as fallback if this fails for any reason
 * 
 * Auth: Uses INTERNAL_SERVICE_TOKEN (dedicated token, NOT service role key)
 * SECURITY: Never log authorization headers or token values
 */
function triggerStage2InBackground(projectId) {
  const supabaseUrl = SUPABASE_URL;
  if (!supabaseUrl) {
    console.error('[Stage2 Trigger] SUPABASE_URL not set, cannot trigger Stage 2');
    return;
  }
  
  if (!INTERNAL_SERVICE_TOKEN) {
    console.log(`[Stage2 Trigger] INTERNAL_SERVICE_TOKEN not set, relying on Reaper fallback`);
    return;
  }
  
  console.log(`[Stage2 Trigger] Triggering Stage 2 for project ${projectId}`);
  
  // Fire-and-forget - don't await
  // SECURITY: Token passed via header, never logged
  fetch(`${supabaseUrl}/functions/v1/generate-plans-trigger`, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${INTERNAL_SERVICE_TOKEN}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ projectId })
  })
    .then(async (response) => {
      if (response.ok) {
        const result = await response.json();
        console.log(`[Stage2 Trigger] Success: ${JSON.stringify(result)}`);
      } else {
        const errorText = await response.text();
        console.warn(`[Stage2 Trigger] Failed (Reaper will recover): ${response.status} ${errorText}`);
      }
    })
    .catch(e => {
      console.warn(`[Stage2 Trigger] Error (Reaper will recover): ${e.message}`);
    });
}

/**
 * Main HTTP request handler - SYNCHRONOUS DURABLE WORKER
 * Responds AFTER writing terminal state to database
 */
async function handleRequest(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS, GET');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  // Health check endpoint
  if (req.method === 'GET' && (req.url === '/health' || req.url === '/')) {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ 
      status: 'healthy', 
      timestamp: new Date().toISOString(),
      version: CURRENT_ANALYSIS_VERSION,
      gitSha: process.env.GIT_SHA || 'unknown',
      revision: process.env.K_REVISION || 'unknown',
      ffmpegPath: FFMPEG_PATH,
      ffmpegVersionLine: FFMPEG_VERSION_LINE
    }));
    return;
  }

  if (req.method !== 'POST') {
    res.writeHead(405, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Method not allowed' }));
    return;
  }

  // Parse request body
  let body = '';
  for await (const chunk of req) {
    body += chunk;
  }

  let payload;
  try {
    payload = JSON.parse(body);
  } catch (e) {
    res.writeHead(400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Invalid JSON' }));
    return;
  }

  // Verify secret token
  const authHeader = req.headers['authorization'];
  const token = authHeader?.replace('Bearer ', '');
  
  if (token !== ANALYZER_SECRET_TOKEN) {
    console.warn('Unauthorized request attempt');
    res.writeHead(401, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Unauthorized' }));
    return;
  }

  const { clipId, projectId, gcsUri, forceReanalyze } = payload;
 
  if (!clipId || !projectId) {
    res.writeHead(400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Missing clipId or projectId' }));
    return;
  }

  const workerId = `worker-${Date.now()}-${Math.random().toString(36).substring(7)}`;
  logToSupabase('info', 'request', `Request received (forceReanalyze: ${!!forceReanalyze})`, {
    clipId, projectId, workerId,
    metadata: { forceReanalyze: !!forceReanalyze }
  });

  // Heartbeat interval - ONLY started after successful claim
  let heartbeatInterval = null;

  try {
    // 1. VERSION CHECK: Skip if already analyzed for current version
    const skipCheck = await shouldSkipAnalysis(clipId, forceReanalyze);
    if (skipCheck.skip) {
      console.log(`[${clipId}] Skipping: ${skipCheck.reason}`);
      // Mark as analyzed and clear processing fields
      await markClipSkipped(clipId);
      
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: 'skipped', reason: skipCheck.reason, clipId }));
      return;
    }

    // 2. CLAIM: Atomic transition queued → analyzing
    const claimResult = await claimClipForProcessing(clipId, workerId);
    if (!claimResult.ok) {
      logToSupabase('info', 'claim', `Claim skipped: ${claimResult.reason}`, { clipId, projectId, workerId });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: 'skipped', reason: claimResult.reason, clipId }));
      return;
    }

    logToSupabase('info', 'claim', `Claimed successfully (attempt ${claimResult.attempt}/${MAX_ATTEMPTS})`, {
      clipId, projectId, workerId,
      metadata: { attempt: claimResult.attempt, maxAttempts: MAX_ATTEMPTS }
    });

    // 3. START HEARTBEAT (only after successful claim!)
    heartbeatInterval = setInterval(() => {
      updateHeartbeat(clipId, workerId);
    }, HEARTBEAT_INTERVAL_MS);

    // 4. GET CLIP DATA
    const { data: clip, error: clipError } = await supabase
      .from('clips')
      .select('*')
      .eq('id', clipId)
      .single();

    if (clipError || !clip) {
      throw new Error(`Clip not found: ${clipId}`);
    }

    const clipGcsUri = gcsUri || clip.gcs_uri;
    if (!clipGcsUri) {
      throw new Error(`Clip ${clipId} has no GCS URI`);
    }

    // CHECK FOR CANCELLATION (using cancelled_at field, not status)
    if (await isClipCancelled(clipId)) {
      console.log(`[${clipId}] Clip cancelled, skipping processing`);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: 'cancelled', clipId }));
      return;
    }

    logToSupabase('info', 'process', `Starting analysis: ${clip.original_filename}`, {
      clipId, projectId, workerId,
      metadata: { filename: clip.original_filename, gcsUri: clipGcsUri }
    });

    // =============================================
    // PHASE 2: AUDIO STRIPPING (before Gemini)
    // =============================================
    let geminiInputUri = clipGcsUri; // Default to original
    const audioStripTimer = createTimer('ffmpeg_audio', clipId, projectId);
    // Check if we already have a no-audio version (idempotent)
    if (clip.gcs_uri_noaudio && clip.noaudio_status === 'success') {
      logToSupabase('info', 'ffmpeg_audio', 'Using existing no-audio version', { clipId, projectId, workerId });
      geminiInputUri = clip.gcs_uri_noaudio;
    } else {
      // Strip audio from clip
      const noaudioResult = await stripAudioFromClip(clipId, clipGcsUri);
      await updateClipNoaudioStatus(clipId, noaudioResult);
      
      if (noaudioResult.status === 'success') {
        geminiInputUri = noaudioResult.gcsUri;
        audioStripTimer.end('info', 'Audio stripping complete', { status: 'success' });
      } else {
        // Audio stripping failed
        if (AUDIO_STRIP_MODE === 'strict-if-available' && noaudioResult.status === 'failed') {
          audioStripTimer.end('error', `Audio stripping failed: ${noaudioResult.errorMessage}`, { status: 'failed' });
          throw new Error(`Audio stripping failed (strict-if-available mode): ${noaudioResult.errorMessage}`);
        } else {
          audioStripTimer.end('warn', `Audio stripping ${noaudioResult.status}, using original`, { 
            status: noaudioResult.status, 
            error: noaudioResult.errorMessage 
          });
          geminiInputUri = clipGcsUri;
        }
      }
    }
    
    // Re-check cancellation before Gemini (expensive operation)
    if (await isClipCancelled(clipId)) {
      console.log(`[${clipId}] Clip cancelled before Gemini - skipping`);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: 'cancelled', clipId }));
      return;
    }

    // 5. GET VIDEO DURATION for chunked analysis routing
    const durationTimer = createTimer('duration_probe', clipId, projectId);
    let videoDurationSeconds = 0;
    try {
      videoDurationSeconds = await getVideoDuration(geminiInputUri, clipId) || 0;
      durationTimer.end('info', `Duration: ${formatDuration(videoDurationSeconds)}`, { durationSeconds: videoDurationSeconds });
    } catch (durationError) {
      durationTimer.end('warn', `Duration probe failed: ${durationError.message}`, { error: durationError.message });
      // Continue with 0 duration - will use single-pass analysis
    }

    // 6. GEMINI ANALYSIS (using no-audio URI if available, routing to chunked if long)
    const geminiTimer = createTimer('gemini', clipId, projectId);
    const fileSizeBytes = clip.file_size_bytes || 0;
    const estimatedChunks = Math.ceil(videoDurationSeconds / CHUNK_DURATION_SECONDS);
    logToSupabase('info', 'gemini', `Starting Gemini analysis (${(fileSizeBytes / 1024 / 1024).toFixed(1)}MB, ${formatDuration(videoDurationSeconds)})`, {
      clipId, projectId, workerId,
      metadata: { fileSizeBytes, geminiInputUri, durationSeconds: videoDurationSeconds, estimatedChunks }
    });
    const geminiResult = await analyzeClipWithGemini(geminiInputUri, clipId, 0, fileSizeBytes, videoDurationSeconds);
    const segmentCount = geminiResult?.segments?.length || 0;
    geminiTimer.end('info', `Gemini complete (${segmentCount} segments)`, { segmentCount, chunked: true, chunks: estimatedChunks });

    // 6.5. HALLUCINATION DETECTION (admin observability only)
    try {
      const hallucinationResult = await detectHallucination({
        clipId,
        projectId,
        analysisResult: geminiResult,
        durationSeconds: videoDurationSeconds
      });

      if (hallucinationResult.suspicious) {
        // Log warning for admin visibility
        logToSupabase('warn', 'hallucination', 
          `Suspicious analysis detected (score: ${hallucinationResult.score.toFixed(2)})`, {
          clipId, projectId, workerId,
          metadata: {
            score: hallucinationResult.score,
            reasons: hallucinationResult.reasons,
            subjects: geminiResult?.clip_metadata?.primary_subjects,
            segmentCount,
            durationSeconds: videoDurationSeconds
          }
        });

        // Embed flag in analysis_json for queryability
        geminiResult.hallucination_flag = buildHallucinationFlag(hallucinationResult);
      } else {
        logToSupabase('debug', 'hallucination', 
          `Analysis passed hallucination checks (score: ${hallucinationResult.score.toFixed(2)})`, {
          clipId, projectId, workerId,
          metadata: { score: hallucinationResult.score }
        });
      }
    } catch (hallucinationError) {
      // Non-fatal - log and continue
      logToSupabase('warn', 'hallucination', 
        `Hallucination detection failed: ${hallucinationError.message}`, {
        clipId, projectId, workerId,
        metadata: { error: hallucinationError.message }
      });
    }

    // 7. FFmpeg CORRECTION (only if needed)
    let correctedGcsUri = null;
    const analysisMetadata = geminiResult.clip_metadata || {};
    const overallBrightness = analysisMetadata.overall_brightness;
    const overallContrast = analysisMetadata.overall_contrast;
    
    const needsCorrection = (
      overallBrightness !== undefined && 
      overallContrast !== undefined &&
      (Math.abs(overallBrightness - 50) > 10 || Math.abs(overallContrast - 50) > 15)
    );
    
    if (needsCorrection) {
      // Re-check cancellation before expensive FFmpeg (using cancelled_at field)
      if (await isClipCancelled(clipId)) {
        logToSupabase('info', 'cancelled', 'Clip cancelled before FFmpeg correction', { clipId, projectId, workerId });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: 'cancelled', clipId }));
        return;
      }
      
      try {
        const correctionTimer = createTimer('ffmpeg_correction', clipId, projectId);
        logToSupabase('info', 'ffmpeg_correction', `Starting correction (B:${overallBrightness}, C:${overallContrast})`, {
          clipId, projectId, workerId,
          metadata: { brightness: overallBrightness, contrast: overallContrast }
        });
        correctedGcsUri = await applyBrightnessContrastCorrection(clipGcsUri, clipId, geminiResult);
        correctionTimer.end('info', correctedGcsUri ? 'Correction complete' : 'Correction skipped', { 
          hasCorrectedVideo: !!correctedGcsUri 
        });
      } catch (correctionError) {
        logToSupabase('warn', 'ffmpeg_correction', `FFmpeg failed (non-fatal): ${correctionError.message}`, {
          clipId, projectId, workerId,
          metadata: { error: correctionError.message }
        });
      }
    } else {
      logToSupabase('debug', 'ffmpeg_correction', 'Skipping - clip is well-balanced', {
        clipId, projectId, workerId,
        metadata: { brightness: overallBrightness, contrast: overallContrast }
      });
    }

    // 8. WRITE TERMINAL SUCCESS STATE
    await markClipSuccess(clipId, geminiResult, correctedGcsUri);

    // 9. CHECK JOB COMPLETION
    await checkAndCompleteJob(projectId);

    // 10. RESPOND AFTER TERMINAL STATE WRITTEN
    // Get final noaudio status for response
    const { data: finalClip } = await supabase
      .from('clips')
      .select('noaudio_status')
      .eq('id', clipId)
      .single();
    
    logToSupabase('info', 'success', 'Analysis complete', {
      clipId, projectId, workerId,
      metadata: { 
        hasCorrectedVideo: !!correctedGcsUri, 
        noaudioStatus: finalClip?.noaudio_status,
        attempt: claimResult.attempt
      }
    });
    
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ 
      status: 'analyzed', 
      clipId, 
      hasCorrectedVideo: !!correctedGcsUri,
      noaudioStatus: finalClip?.noaudio_status || 'unknown',
      attempt: claimResult.attempt
    }));

  } catch (error) {
    // CRITICAL: Distinguish transient quota errors from permanent failures
    const errorMessage = error.message || 'Unknown error';
    const isQuotaError = isTransientQuotaError(errorMessage);
    
    logToSupabase(isQuotaError ? 'warn' : 'error', 'handler_error', 
      `${isQuotaError ? 'Transient quota error' : 'Permanent error'}: ${errorMessage.substring(0, 500)}`, {
      clipId, projectId, workerId,
      metadata: { isQuotaError, errorType: error.name, stack: error.stack?.substring(0, 500) }
    });
    
    if (isQuotaError) {
      // Get current attempt count for exponential cooldown
      const { data: clipData, error: fetchError } = await supabase
        .from('clips')
        .select('processing_attempt')
        .eq('id', clipId)
        .single();
      
      if (fetchError) {
        console.error(`[${clipId}] Failed to fetch clip data for retry:`, fetchError.message);
      }
      
      const currentAttempt = clipData?.processing_attempt || 1;
      
      // SOFT REQUEUE: Set state and STOP - reaper will handle re-triggering
      const retryResult = await markClipForRetry(clipId, errorMessage, currentAttempt);
      
      if (!retryResult) {
        logToSupabase('error', 'soft_requeue_failed', 'markClipForRetry returned null - falling back to terminal error', {
          clipId, projectId, workerId
        });
        await markClipError(clipId, `Soft-requeue failed: ${errorMessage}`, projectId);
        await checkAndCompleteJob(projectId, errorMessage);
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: 'error', clipId, error: errorMessage }));
        return;
      }
      
      const { cooldownMinutes, nextRetryAt } = retryResult;
      logToSupabase('info', 'soft_requeue', `Requeued with ${cooldownMinutes}min cooldown`, {
        clipId, projectId, workerId,
        metadata: { cooldownMinutes, nextRetryAt, attempt: currentAttempt }
      });
      
      // DO NOT call checkAndCompleteJob - job stays running since clip is still queued
      // Job completion will be checked when clips eventually reach terminal states
      
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ 
        status: 'requeued_for_retry', 
        clipId, 
        next_retry_at: nextRetryAt,
        cooldown_minutes: cooldownMinutes,
        attempt: currentAttempt,
        error: errorMessage 
      }));
    } else {
      logToSupabase('error', 'terminal_error', `Permanent error: ${errorMessage.substring(0, 500)}`, {
        clipId, projectId, workerId,
        metadata: { errorType: error.name }
      });
      
      // PERMANENT ERROR: Mark as terminal
      await markClipError(clipId, errorMessage, projectId);
      await checkAndCompleteJob(projectId, errorMessage);
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: 'error', clipId, error: errorMessage }));
    }

  } finally {
    // ALWAYS clear heartbeat interval
    if (heartbeatInterval) {
      clearInterval(heartbeatInterval);
    }
  }
}

// Global error handlers
process.on('uncaughtException', (error) => {
  console.error('UNCAUGHT EXCEPTION:', error.message);
  console.error('Stack:', error.stack);
  logToSupabase('error', 'uncaught_exception', error.message, {
    metadata: { stack: error.stack?.substring(0, 1000), errorName: error.name }
  });
});

process.on('unhandledRejection', (reason, promise) => {
  console.error('UNHANDLED REJECTION at:', promise);
  console.error('Reason:', reason);
  logToSupabase('error', 'unhandled_rejection', String(reason), {
    metadata: { reason: String(reason).substring(0, 500) }
  });
});

/**
 * Cloud Tasks endpoint - synchronous analysis for Cloud Tasks integration
 * Same auth and processing logic as handleRequest, but returns 503 for transient errors
 * so Cloud Tasks will retry automatically
 * 
 * Response codes:
 * - 200: Success, permanent error (too long, too big, corrupt, cancelled), or idempotent (already done)
 * - 400: Invalid payload
 * - 401: Unauthorized
 * - 503: Transient error (Cloud Tasks will retry)
 */
async function handleAnalyzeTask(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  if (req.method !== 'POST') {
    res.writeHead(405, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Method not allowed' }));
    return;
  }

  // Parse request body
  let body = '';
  for await (const chunk of req) {
    body += chunk;
  }

  let payload;
  try {
    payload = JSON.parse(body);
  } catch (e) {
    res.writeHead(400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Invalid JSON' }));
    return;
  }

  // Verify secret token - SAME auth as existing endpoint
  const authHeader = req.headers['authorization'];
  const token = authHeader?.replace('Bearer ', '');
  
  if (token !== ANALYZER_SECRET_TOKEN) {
    console.warn('[/analyzeTask] Unauthorized request attempt');
    res.writeHead(401, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Unauthorized' }));
    return;
  }

  const { clipId, projectId, gcsUri, forceReanalyze } = payload;
 
  if (!clipId || !projectId) {
    res.writeHead(400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Missing clipId or projectId' }));
    return;
  }

  const workerId = `task-worker-${Date.now()}-${Math.random().toString(36).substring(7)}`;
  logToSupabase('info', 'analyzeTask', `Cloud Tasks request received`, {
    clipId, projectId, workerId,
    metadata: { forceReanalyze: !!forceReanalyze }
  });

  // Heartbeat interval - ONLY started after successful claim
  let heartbeatInterval = null;

  try {
    // 1. VERSION CHECK: Skip if already analyzed for current version
    const skipCheck = await shouldSkipAnalysis(clipId, forceReanalyze);
    if (skipCheck.skip) {
      console.log(`[${clipId}] [/analyzeTask] Skipping: ${skipCheck.reason}`);
      await markClipSkipped(clipId);
      // 200 = idempotent success
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: 'skipped', reason: skipCheck.reason, clipId }));
      return;
    }

    // 2. CLAIM: Atomic transition queued → analyzing
    const claimResult = await claimClipForProcessing(clipId, workerId);
    if (!claimResult.ok) {
      logToSupabase('info', 'analyzeTask', `Claim skipped: ${claimResult.reason}`, { clipId, projectId, workerId });
      // 200 = idempotent (already in progress or done)
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: 'skipped', reason: claimResult.reason, clipId }));
      return;
    }

    logToSupabase('info', 'analyzeTask', `Claimed successfully (attempt ${claimResult.attempt}/${MAX_ATTEMPTS})`, {
      clipId, projectId, workerId,
      metadata: { attempt: claimResult.attempt, maxAttempts: MAX_ATTEMPTS }
    });

    // LIFECYCLE TELEMETRY: Emit non-terminal 'started' event
    emitLifecycleEvent('clip.started', {
      correlation_id: clipId,
      correlation_type: 'clip',
      project_id: projectId,
      clip_id: clipId,
      stage: 'analysis',
      attempt: claimResult.attempt,
    });

    // 3. START HEARTBEAT (only after successful claim!)
    heartbeatInterval = setInterval(() => {
      updateHeartbeat(clipId, workerId);
    }, HEARTBEAT_INTERVAL_MS);

    // 4. GET CLIP DATA
    const { data: clip, error: clipError } = await supabase
      .from('clips')
      .select('*')
      .eq('id', clipId)
      .single();

    if (clipError || !clip) {
      throw new Error(`Clip not found: ${clipId}`);
    }

    const clipGcsUri = gcsUri || clip.gcs_uri;
    if (!clipGcsUri) {
      throw new Error(`Clip ${clipId} has no GCS URI`);
    }

    // CHECK FOR CANCELLATION
    if (await isClipCancelled(clipId)) {
      console.log(`[${clipId}] [/analyzeTask] Clip cancelled, skipping processing`);
      // 200 = permanent state (cancelled)
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: 'cancelled', clipId }));
      return;
    }

    logToSupabase('info', 'analyzeTask', `Starting analysis: ${clip.original_filename}`, {
      clipId, projectId, workerId,
      metadata: { filename: clip.original_filename, gcsUri: clipGcsUri }
    });

    // =============================================
    // AUDIO STRIPPING
    // =============================================
    let geminiInputUri = clipGcsUri;
    if (clip.gcs_uri_noaudio && clip.noaudio_status === 'success') {
      logToSupabase('info', 'analyzeTask', 'Using existing no-audio version', { clipId, projectId, workerId });
      geminiInputUri = clip.gcs_uri_noaudio;
    } else {
      const noaudioResult = await stripAudioFromClip(clipId, clipGcsUri);
      await updateClipNoaudioStatus(clipId, noaudioResult);
      
      if (noaudioResult.status === 'success') {
        geminiInputUri = noaudioResult.gcsUri;
      } else if (AUDIO_STRIP_MODE === 'strict-if-available' && noaudioResult.status === 'failed') {
        throw new Error(`Audio stripping failed (strict-if-available mode): ${noaudioResult.errorMessage}`);
      } else {
        geminiInputUri = clipGcsUri;
      }
    }
    
    // Re-check cancellation before expensive operations
    if (await isClipCancelled(clipId)) {
      console.log(`[${clipId}] [/analyzeTask] Clip cancelled before Gemini - skipping`);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: 'cancelled', clipId }));
      return;
    }

    // 5. GET VIDEO DURATION - and check limit
    let videoDurationSeconds = 0;
    try {
      videoDurationSeconds = await getVideoDuration(geminiInputUri, clipId) || 0;
    } catch (durationError) {
      logToSupabase('warn', 'analyzeTask', `Duration probe failed: ${durationError.message}`, { clipId, projectId, workerId });
    }

    // HARD LIMIT: Max 45 minutes
    if (videoDurationSeconds > MAX_DURATION_SECONDS) {
      const errorMsg = `Video exceeds 45-minute limit (${formatDuration(videoDurationSeconds)})`;
      logToSupabase('warn', 'analyzeTask', errorMsg, { clipId, projectId, workerId });
      await markClipError(clipId, errorMsg);
      await checkAndCompleteJob(projectId, errorMsg);
      // 200 = permanent error (Cloud Tasks should NOT retry)
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: 'error', clipId, error: errorMsg, permanent: true }));
      return;
    }

    // 6. GEMINI ANALYSIS
    const fileSizeBytes = clip.file_size_bytes || 0;
    const geminiResult = await analyzeClipWithGemini(geminiInputUri, clipId, 0, fileSizeBytes, videoDurationSeconds);

    // 7. FFmpeg CORRECTION (if needed)
    let correctedGcsUri = null;
    const analysisMetadata = geminiResult.clip_metadata || {};
    const overallBrightness = analysisMetadata.overall_brightness;
    const overallContrast = analysisMetadata.overall_contrast;
    
    const needsCorrection = (
      overallBrightness !== undefined && 
      overallContrast !== undefined &&
      (Math.abs(overallBrightness - 50) > 10 || Math.abs(overallContrast - 50) > 15)
    );
    
    if (needsCorrection) {
      if (await isClipCancelled(clipId)) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: 'cancelled', clipId }));
        return;
      }
      
      try {
        correctedGcsUri = await applyBrightnessContrastCorrection(clipGcsUri, clipId, geminiResult);
      } catch (correctionError) {
        logToSupabase('warn', 'analyzeTask', `FFmpeg failed (non-fatal): ${correctionError.message}`, {
          clipId, projectId, workerId
        });
      }
    }

    // 8. CANCEL-BEFORE-SUCCESS GUARD
    // Check cancelled_at field before writing success to prevent race condition
    if (await isClipCancelledAt(clipId)) {
      console.log(`[${clipId}] [/analyzeTask] Clip cancelled before success - emitting terminal cancelled`);
      
      // Emit terminal cancelled event
      emitTerminalEvent('clip.cancelled', {
        correlation_id: clipId,
        correlation_type: 'clip',
        project_id: projectId,
        clip_id: clipId,
        terminal_reason: 'cancelled',
        stage: 'analysis',
      });
      
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: 'cancelled', clipId }));
      return;
    }

    // 9. WRITE TERMINAL SUCCESS STATE
    await markClipSuccess(clipId, geminiResult, correctedGcsUri, projectId);

    // 10. CHECK JOB COMPLETION
    await checkAndCompleteJob(projectId);

    // 10. RESPOND SUCCESS
    logToSupabase('info', 'analyzeTask', 'Analysis complete', {
      clipId, projectId, workerId,
      metadata: { hasCorrectedVideo: !!correctedGcsUri, attempt: claimResult.attempt }
    });
    
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ 
      status: 'analyzed', 
      clipId, 
      hasCorrectedVideo: !!correctedGcsUri,
      attempt: claimResult.attempt
    }));

  } catch (error) {
    const errorMessage = error.message || 'Unknown error';
    const isQuotaError = isTransientQuotaError(errorMessage);
    
    logToSupabase(isQuotaError ? 'warn' : 'error', 'analyzeTask', 
      `${isQuotaError ? 'Transient error' : 'Permanent error'}: ${errorMessage.substring(0, 500)}`, {
      clipId, projectId, workerId,
      metadata: { isQuotaError, errorType: error.name }
    });
    
    if (isQuotaError) {
      // For Cloud Tasks: return 503 so it will retry automatically
      // Don't mark clip for retry here - Cloud Tasks handles retry scheduling
      // Just clear processing fields so reaper doesn't think it's stuck
      await supabase
        .from('clips')
        .update({
          status: 'queued',
          processing_started_at: null,
          processing_heartbeat_at: null,
          processing_worker_id: null
        })
        .eq('id', clipId);
      
      res.writeHead(503, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ 
        status: 'transient_error', 
        clipId, 
        error: errorMessage,
        retry: true 
      }));
    } else {
      // Permanent error - mark terminal
      await markClipError(clipId, errorMessage, projectId);
      await checkAndCompleteJob(projectId, errorMessage);
      // 200 = permanent error (Cloud Tasks should NOT retry)
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: 'error', clipId, error: errorMessage, permanent: true }));
    }

  } finally {
    if (heartbeatInterval) {
      clearInterval(heartbeatInterval);
    }
  }
}

/**
 * Router - directs requests to appropriate handler
 */
function routeRequest(req, res) {
  const url = new URL(req.url, `http://${req.headers.host}`);
  
  if (url.pathname === '/analyzeTask') {
    return handleAnalyzeTask(req, res);
  }
  
  // All other requests go to the original handler
  return handleRequest(req, res);
}

// Create and start HTTP server
const server = http.createServer(routeRequest);

server.listen(PORT, () => {
  console.log(`Video Analyzer service listening on port ${PORT}`);
  console.log(`Vertex AI Project: ${VERTEX_PROJECT_ID}`);
  console.log(`Vertex AI Location: ${VERTEX_LOCATION}`);
  console.log(`Analysis Version: ${CURRENT_ANALYSIS_VERSION}`);
  console.log(`Supabase URL: ${SUPABASE_URL}`);
  console.log(`FFmpeg Available: ${FFMPEG_AVAILABLE}`);
  console.log(`Endpoints: POST / (legacy), POST /analyzeTask (Cloud Tasks)`);
  console.log(`Hard limits: ${MAX_DURATION_SECONDS/60}min duration, ${MAX_FILE_SIZE_BYTES/(1024*1024*1024)}GB size`);
  
  // Log startup to Supabase
  logToSupabase('info', 'startup', 'Video Analyzer service started', {
    metadata: {
      port: PORT,
      vertexProject: VERTEX_PROJECT_ID,
      vertexLocation: VERTEX_LOCATION,
      analysisVersion: CURRENT_ANALYSIS_VERSION,
      ffmpegAvailable: FFMPEG_AVAILABLE,
      ffmpegPath: FFMPEG_PATH,
      nodeVersion: process.version,
      gitSha: process.env.GIT_SHA || 'unknown',
      revision: process.env.K_REVISION || 'unknown'
    }
  });
});
