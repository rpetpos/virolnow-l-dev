/**
 * HIGHLY OPTIMIZED VIDEO COMPOSITOR v3.3
 * 
 * Maximum efficiency video rendering pipeline with pixel-perfect subtitles.
 * 
 * CRITICAL FIXES v3.3:
 * ✅ Composition-level timeout (15 min max) with forced failure
 * ✅ Critical cloudLog BEFORE all ffprobe/ffmpeg operations
 * ✅ Synchronous console.error for critical debugging points
 * ✅ Process group kill for all FFmpeg timeouts
 * ✅ Guaranteed markFailed() on any crash
 * 
 * OPTIMIZATIONS IMPLEMENTED:
 * ✅ Parallel TTS + clip downloads (don't wait for TTS to start downloads)
 * ✅ Parallel downloads (4x concurrency)
 * ✅ Sequential segment processing (MAX_PARALLEL_SEGMENTS=1 for stability)
 * ✅ Stream copy for segment concatenation (no re-encoding)
 * ✅ Ultrafast preset for intermediate files
 * ✅ PNG sequence directly to final composite (skip VP9 WebM encoding)
 * ✅ Reduced subtitle frame rate (15fps - still smooth, half the frames)
 * ✅ Smart frame skipping for identical subtitle states
 * ✅ Single-pass final composite with PNG overlay
 * 
 * Stages:
 * 1. Generate TTS voiceover (PARALLEL with stage 2)
 * 2. Download source clips from GCS (PARALLEL with stage 1)
 * 3. Process segments to common format (PARALLEL processing)
 * 4. Concatenate segments (STREAM COPY - no re-encode)
 * 5. Render subtitle PNG frames (15fps with smart skipping)
 * 6. Final composite: base video + PNG overlay + audio (SINGLE PASS)
 * 7. Upload to GCS
 */

const express = require('express');
const { Storage } = require('@google-cloud/storage');
const { createClient } = require('@supabase/supabase-js');
const ffmpeg = require('fluent-ffmpeg');
const fs = require('fs').promises;
const path = require('path');
const { v4: uuidv4 } = require('uuid');
const { spawn, execSync } = require('child_process');

// Playwright - loaded dynamically to handle failures gracefully
let playwrightModule = null;
let playwrightError = null;
try {
  playwrightModule = require('playwright');
  console.log('[Compositor] Playwright module loaded');
} catch (e) {
  playwrightError = e.message;
  console.error('[Compositor] Failed to load Playwright:', e.message);
}

const app = express();
app.use(express.json({ limit: '100mb' }));

// ============================================================
// CONCURRENCY GUARD - Prevents OOM from multiple compositions
// Cloud Run may route multiple requests to same instance during
// cold-start scaling. This guard explicitly rejects concurrent requests.
// ============================================================
let activeComposition = null; // Track currently processing outputId

// ============================================================
// INSTANCE LIFECYCLE TRACKING - Cold Start Detection
// Tracks instance age and warmth for telemetry
// ============================================================
const INSTANCE_START_TIME = Date.now();
let firstCompositionTime = null;
let compositionCount = 0;

function getInstanceAge() {
  return Date.now() - INSTANCE_START_TIME;
}

function isWarmInstance() {
  return firstCompositionTime !== null;
}

const PORT = process.env.PORT || 8080;
const GCS_BUCKET = 'viralnow-raw-clips';
const RENDERS_BUCKET = 'viralnow-renders'; // Public bucket for rendered videos (no signed URLs needed)
const RENDERS_PREFIX = 'renders';

// ============================================================
// SCALABILITY SETTINGS - PRODUCTION MODE
// Optimized for 45-minute clips, 2GB files, 10 clips per project
// ============================================================
const MAX_PARALLEL_DOWNLOADS = 6;   // More parallel downloads for multi-clip projects
const MAX_PARALLEL_SEGMENTS = 2;    // Allow 2 parallel segments for faster processing
const SUBTITLE_FPS = 10;            // Reduced to 10fps for long videos (still smooth, fewer frames)

// Maximum clip size: 2GB
const MAX_CLIP_SIZE_BYTES = 2 * 1024 * 1024 * 1024;

// Maximum video duration: 45 minutes
const MAX_VIDEO_DURATION_SEC = 45 * 60;

// DYNAMIC COMPOSITION TIMEOUT - based on video length
// Short videos (< 1 min): 10 minutes max
// Medium videos (1-10 min): 20 minutes max  
// Long videos (10-45 min): 45 minutes max
const COMPOSITION_TIMEOUT_SHORT_MS = 10 * 60 * 1000;
const COMPOSITION_TIMEOUT_MEDIUM_MS = 20 * 60 * 1000;
const COMPOSITION_TIMEOUT_LONG_MS = 45 * 60 * 1000;

// HEARTBEAT STALENESS THRESHOLD - 90 seconds
// If a heartbeat is older than this, the compositor is considered stale/dead
const HEARTBEAT_STALE_MS = 90 * 1000;

/**
 * Calculate dynamic composition timeout based on total video duration
 * @param {number} totalDurationSeconds - Total video duration in seconds
 * @returns {number} Timeout in milliseconds
 */
function getCompositionTimeout(totalDurationSeconds) {
  if (totalDurationSeconds < 60) {
    return COMPOSITION_TIMEOUT_SHORT_MS; // 10 minutes for < 1 min video
  } else if (totalDurationSeconds < 600) {
    return COMPOSITION_TIMEOUT_MEDIUM_MS; // 20 minutes for 1-10 min video
  } else {
    return COMPOSITION_TIMEOUT_LONG_MS; // 45 minutes for 10-45 min video
  }
}

// Stage 3 Watchdog: 60 minutes for 45-minute video processing
const STAGE3_WATCHDOG_TIMEOUT_MS = 60 * 60 * 1000;

// ffprobe CLI timeout - dynamic based on file size, minimum 60s for cold starts
const FFPROBE_CLI_TIMEOUT_BASE_MS = 60 * 1000;
const FFPROBE_CLI_TIMEOUT_PER_GB_MS = 30 * 1000;

// Calculate ffprobe timeout based on file size
function getFfprobeTimeout(fileSizeBytes) {
  const sizeGB = (fileSizeBytes || 0) / (1024 * 1024 * 1024);
  return Math.max(FFPROBE_CLI_TIMEOUT_BASE_MS, FFPROBE_CLI_TIMEOUT_BASE_MS + (sizeGB * FFPROBE_CLI_TIMEOUT_PER_GB_MS));
}

// Segment processing timeout - dynamic based on segment duration
// For long segments: 5 minutes base + 60x segment duration
const SEGMENT_TIMEOUT_BASE_MS = 5 * 60 * 1000;
const SEGMENT_TIMEOUT_MULTIPLIER = 60;

// Initialize GCS
let storage;
try {
  const gcpCredentials = JSON.parse(process.env.GCP_SERVICE_ACCOUNT_JSON || '{}');
  storage = new Storage({ credentials: gcpCredentials });
} catch (e) {
  console.error('[Compositor] Failed to init GCS:', e.message);
}

// Initialize Supabase
const supabaseUrl = process.env.SUPABASE_URL;
const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
let supabase;
if (supabaseUrl && supabaseServiceKey) {
  supabase = createClient(supabaseUrl, supabaseServiceKey);
  console.log(`[Compositor] Supabase initialized: URL=${supabaseUrl.substring(0, 30)}..., Key present: true`);
} else {
  console.error(`[Compositor] Supabase NOT initialized: URL present: ${!!supabaseUrl}, Key present: ${!!supabaseServiceKey}`);
}

// =============================================
// LIFECYCLE TELEMETRY HELPERS
// =============================================
/**
 * Emit a NON-TERMINAL lifecycle event (started, progress, queued).
 * terminal_key is ALWAYS NULL - these can be emitted multiple times.
 * Fire-and-forget - never blocks, never throws.
 */
function emitLifecycleEvent(eventName, data) {
  if (!supabase) return;
  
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
  if (!supabase) return;
  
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
 * Check if output has been cancelled by checking cancelled_at field.
 * Returns true if cancelled_at is set (regardless of status value).
 * This is the authoritative cancel check for cancel-before-success guard.
 */
async function isOutputCancelledAt(outputId) {
  if (!supabase) {
    console.warn(`[Cancellation] Supabase not initialized, assuming not cancelled`);
    return false;
  }
  
  try {
    const { data, error } = await supabase
      .from('outputs')
      .select('cancelled_at')
      .eq('id', outputId)
      .single();
    
    if (error) {
      console.warn(`[Cancellation] Failed to check cancelled_at for ${outputId}: ${error.message}`);
      return false; // Don't cancel on DB errors
    }
    
    return !!data?.cancelled_at;
  } catch (err) {
    console.warn(`[Cancellation] Network error checking ${outputId}: ${err.message}`);
    return false; // Don't cancel on network errors
  }
}

// ElevenLabs config
const ELEVENLABS_API_KEY = process.env.ELEVENLABS_API_KEY;
const ELEVENLABS_VOICE_ID = process.env.ELEVENLABS_VOICE_ID || 'EXAVITQu4vr4xnSDxMaL';

// ============================================================
// DATABASE HELPERS & LOGGING
// ============================================================

const WORKER_ID = `compositor-${uuidv4().substring(0, 8)}`;

// ============================================================
// GLOBAL ERROR HANDLERS - CAPTURE ALL CRASHES
// These ensure we log fatal errors even when the process dies unexpectedly
// ============================================================
process.on('uncaughtException', async (error) => {
  const errorLog = {
    event: 'UNCAUGHT_EXCEPTION',
    error: error.message,
    stack: error.stack?.substring(0, 1000),
    worker_id: WORKER_ID,
    timestamp: new Date().toISOString()
  };
  console.error('[FATAL] UNCAUGHT_EXCEPTION:', JSON.stringify(errorLog));
  
  // Try to flush buffered logs before dying
  try {
    if (typeof flushLogs === 'function') await flushLogs();
  } catch (e) { /* ignore */ }
  
  // Give logs a moment to flush
  await new Promise(resolve => setTimeout(resolve, 500));
  process.exit(1);
});

process.on('unhandledRejection', async (reason, promise) => {
  const errorLog = {
    event: 'UNHANDLED_REJECTION',
    reason: String(reason),
    stack: reason?.stack?.substring(0, 1000) || 'no stack',
    worker_id: WORKER_ID,
    timestamp: new Date().toISOString()
  };
  console.error('[FATAL] UNHANDLED_REJECTION:', JSON.stringify(errorLog));
  
  // Try to flush buffered logs
  try {
    if (typeof flushLogs === 'function') await flushLogs();
  } catch (e) { /* ignore */ }
});

process.on('beforeExit', (code) => {
  console.log(JSON.stringify({
    event: 'PROCESS_BEFOREEXIT',
    exit_code: code,
    worker_id: WORKER_ID,
    timestamp: new Date().toISOString()
  }));
});

/**
 * CRITICAL: Synchronous log for debugging - unbuffered, immediate output
 * Use this at critical points where we need to see exactly where hangs occur
 */
function criticalLog(operation, message, data = {}) {
  const timestamp = new Date().toISOString();
  const logLine = JSON.stringify({
    timestamp,
    level: 'CRITICAL',
    operation,
    message,
    worker_id: WORKER_ID,
    ...data
  });
  // console.error is unbuffered and writes immediately
  console.error(`[CRITICAL] ${logLine}`);
}

/**
 * Batched logger - reduces DB writes
 */
const logBuffer = [];
let logFlushTimer = null;

async function cloudLog(level, operation, message, metadata = {}, context = {}) {
  const timestamp = new Date().toISOString();
  const logEntry = `[${level.toUpperCase()}] [${operation}] ${message}`;
  
  if (level === 'error') {
    console.error(logEntry, metadata);
  } else if (level === 'warn') {
    console.warn(logEntry, metadata);
  } else {
    console.log(logEntry, metadata);
  }
  
  if (!supabase) return;
  
  // Buffer logs for batch insert
  logBuffer.push({
    level,
    operation,
    message,
    metadata: { ...metadata, timestamp, worker_id: WORKER_ID },
    worker_id: WORKER_ID,
    clip_id: context.clipId || null,
    project_id: context.projectId || null,
    duration_ms: metadata.duration_ms || null,
  });
  
  // Flush every 2 seconds or when buffer gets large
  if (!logFlushTimer) {
    logFlushTimer = setTimeout(flushLogs, 2000);
  }
  if (logBuffer.length >= 20) {
    await flushLogs();
  }
}

async function flushLogs() {
  if (logFlushTimer) {
    clearTimeout(logFlushTimer);
    logFlushTimer = null;
  }
  
  if (logBuffer.length === 0 || !supabase) return;
  
  const logsToInsert = [...logBuffer];
  logBuffer.length = 0;
  
  try {
    const { error } = await supabase.from('cloud_run_logs').insert(logsToInsert);
    if (error) console.error('[cloudLog] Batch insert failed:', error.message);
  } catch (err) {
    console.error('[cloudLog] Exception:', err.message);
  }
}

async function updateOutputStatus(outputId, status, additionalFields = {}) {
  if (!supabase) {
    console.error(`[updateOutputStatus] Supabase client not initialized, cannot update ${outputId} to ${status}`);
    return;
  }
  
  try {
    const updateData = { status, ...additionalFields };
    console.log(`[updateOutputStatus] Updating ${outputId} -> ${status}`, additionalFields.error_message ? `(error: ${additionalFields.error_message.substring(0, 100)})` : '');
    
    const { error } = await supabase
      .from('outputs')
      .update(updateData)
      .eq('id', outputId);
    
    if (error) {
      console.error(`[updateOutputStatus] DB error for ${outputId}: ${error.message} (code: ${error.code || 'N/A'})`);
      await cloudLog('error', 'db_update', `Failed to update output ${outputId}`, { error: error.message, outputId });
    } else {
      console.log(`[updateOutputStatus] Successfully updated ${outputId} -> ${status}`);
      await cloudLog('info', 'db_update', `Output ${outputId} -> ${status}`, { outputId, status });
    }
    
    // QUEUE CALLBACK: Update render_queue status to match output status
    await updateRenderQueueStatus(outputId, status, additionalFields.error_message);
    
  } catch (err) {
    // Catch network-level errors
    console.error(`[updateOutputStatus] Network error for ${outputId}: ${err.name} - ${err.message}`);
  }
}

/**
 * Update render_queue entry status based on output status
 * This ensures the queue accurately reflects render progress
 */
async function updateRenderQueueStatus(outputId, outputStatus, errorMessage = null) {
  if (!supabase) return;
  
  try {
    // Map output status to queue status
    let queueStatus;
    let queueUpdate = {};
    
    switch (outputStatus) {
      case 'ready':
        queueStatus = 'complete';
        queueUpdate = {
          status: queueStatus,
          completed_at: new Date().toISOString(),
          last_error: null
        };
        break;
      case 'failed':
        queueStatus = 'failed';
        queueUpdate = {
          status: queueStatus,
          completed_at: new Date().toISOString(),
          last_error: errorMessage || 'Unknown error'
        };
        break;
      case 'rendering':
        queueStatus = 'processing';
        queueUpdate = {
          status: queueStatus,
          started_at: new Date().toISOString()
        };
        break;
      default:
        // Don't update queue for other statuses
        return;
    }
    
    const { error } = await supabase
      .from('render_queue')
      .update(queueUpdate)
      .eq('output_id', outputId);
    
    if (error) {
      console.warn(`[updateRenderQueueStatus] Failed to update queue for output ${outputId}: ${error.message}`);
    } else {
      console.log(`[updateRenderQueueStatus] Queue entry for ${outputId} -> ${queueStatus}`);
    }
  } catch (err) {
    console.warn(`[updateRenderQueueStatus] Error updating queue for ${outputId}: ${err.message}`);
  }
}

/**
 * Update output heartbeat (updated_at) to signal still processing
 * This helps the Reaper distinguish between active and crashed jobs
 * 
 * IMPORTANT: Heartbeat failures should NOT block or mask final status updates
 */
async function updateOutputHeartbeat(outputId) {
  if (!supabase) {
    console.warn(`[Heartbeat] Supabase client not initialized, skipping heartbeat for ${outputId}`);
    return;
  }
  
  try {
    const now = new Date().toISOString();
    console.log(`[Heartbeat] Updating ${outputId} (updated_at + compositor_heartbeat_at)`);
    
    // Update BOTH updated_at and compositor_heartbeat_at for redundancy
    // compositor_heartbeat_at is the new dedicated heartbeat column
    const { error } = await supabase
      .from('outputs')
      .update({ 
        updated_at: now,
        compositor_heartbeat_at: now
      })
      .eq('id', outputId);
    
    if (error) {
      console.error(`[Heartbeat] Failed to update ${outputId}: ${error.message} (code: ${error.code || 'N/A'})`);
    } else {
      console.log(`[Heartbeat] Successfully updated ${outputId}`);
    }
  } catch (err) {
    // Catch network-level errors (fetch failed, DNS, etc.)
    console.error(`[Heartbeat] Network error for ${outputId}: ${err.name} - ${err.message}`);
    // DO NOT throw - heartbeat failures should not crash the job
  }
}

async function markFailed(outputId, errorMessage, context = {}) {
  criticalLog('mark_failed', `MARKING OUTPUT FAILED: ${outputId}`, { errorMessage: errorMessage.substring(0, 200) });
  await cloudLog('error', 'composition', `Output ${outputId} FAILED: ${errorMessage}`, { outputId, errorMessage }, context);
  await updateOutputStatus(outputId, 'failed', { error_message: errorMessage });
  
  // LIFECYCLE TELEMETRY: Emit terminal 'failed' event
  emitTerminalEvent('render.failed', {
    correlation_id: outputId,
    correlation_type: 'render',
    project_id: context.projectId,
    output_id: outputId,
    terminal_reason: 'failed',
    stage: 'composition',
    error_message: (errorMessage || 'Unknown error').substring(0, 500),
  });
  
  await flushLogs();
}

/**
 * Check if output has been cancelled by user
 * Returns true if cancelled, false otherwise
 * Used for early exit from long-running compositions
 */
async function isOutputCancelled(outputId) {
  if (!supabase) {
    console.warn(`[Cancellation] Supabase not initialized, assuming not cancelled`);
    return false;
  }
  
  try {
    const { data, error } = await supabase
      .from('outputs')
      .select('status')
      .eq('id', outputId)
      .single();
    
    if (error) {
      console.warn(`[Cancellation] Failed to check status for ${outputId}: ${error.message}`);
      return false; // Don't cancel on DB errors
    }
    
    return data?.status === 'cancelled';
  } catch (err) {
    console.warn(`[Cancellation] Network error checking ${outputId}: ${err.message}`);
    return false; // Don't cancel on network errors
  }
}

// ============================================================
// TTS: ElevenLabs V3 with word timings
// ============================================================

async function synthesizeVoiceover(text, segmentKey, context = {}) {
  if (!text || text.trim().length === 0) {
    await cloudLog('info', 'tts', `Skipping empty text for ${segmentKey}`, {}, context);
    return { audioBuffer: null, wordTimings: [] };
  }

  if (!ELEVENLABS_API_KEY) {
    throw new Error('ELEVENLABS_API_KEY not configured');
  }

  const startTime = Date.now();
  await cloudLog('info', 'tts', `Synthesizing: \"${text.substring(0, 60)}...\"`, { textLength: text.length }, context);

  const response = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${ELEVENLABS_VOICE_ID}/with-timestamps`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'xi-api-key': ELEVENLABS_API_KEY,
    },
    body: JSON.stringify({
      text: text.trim(),
      model_id: 'eleven_v3',
      voice_settings: {
        stability: 0.5,
        similarity_boost: 0.8,
        style: 0.5,
        use_speaker_boost: true,
      },
    }),
  });

  if (!response.ok) {
    const errorText = await response.text();
    await cloudLog('error', 'tts', `ElevenLabs API error: ${response.status}`, { status: response.status, errorText }, context);
    throw new Error(`ElevenLabs API error: ${response.status} - ${errorText}`);
  }

  const responseData = await response.json();
  
  const audioBase64 = responseData.audio_base64;
  if (!audioBase64) {
    throw new Error('No audio_base64 in ElevenLabs response');
  }

  const audioBuffer = Buffer.from(audioBase64, 'base64');
  const elapsed = Date.now() - startTime;
  await cloudLog('info', 'tts', `Received ${audioBuffer.length} bytes of audio`, { bytes: audioBuffer.length, duration_ms: elapsed }, context);

  const wordTimings = [];
  const alignment = responseData.alignment;
  
  if (alignment && alignment.characters && alignment.character_start_times_seconds && alignment.character_end_times_seconds) {
    const chars = alignment.characters;
    const startTimes = alignment.character_start_times_seconds;
    const endTimes = alignment.character_end_times_seconds;
    
    let currentWord = '';
    let wordStartTime = 0;
    let wordEndTime = 0;
    
    for (let i = 0; i < chars.length; i++) {
      const char = chars[i];
      
      if (char === ' ' || char === '\n' || char === '\t') {
        if (currentWord.trim()) {
          wordTimings.push({ word: currentWord.trim(), start: wordStartTime, end: wordEndTime });
        }
        currentWord = '';
      } else {
        if (currentWord === '') wordStartTime = startTimes[i];
        currentWord += char;
        wordEndTime = endTimes[i];
      }
    }
    
    if (currentWord.trim()) {
      wordTimings.push({ word: currentWord.trim(), start: wordStartTime, end: wordEndTime });
    }
    
    // Validate timings
    for (let i = 0; i < wordTimings.length; i++) {
      const word = wordTimings[i];
      if (word.end <= word.start) word.end = word.start + 0.05;
      if (i > 0) {
        const prevWord = wordTimings[i - 1];
        if (word.start < prevWord.end) {
          prevWord.end = Math.max(prevWord.start + 0.05, word.start - 0.01);
        }
      }
    }
    
    await cloudLog('info', 'tts', `Extracted ${wordTimings.length} word timings`, { wordCount: wordTimings.length }, context);
  }

  return { audioBuffer, wordTimings };
}

// ============================================================
// GCS HELPERS (with streaming for large files)
// ============================================================

const fsSync = require('fs');

/**
 * Download a file from GCS with streaming for large files.
 * Uses streaming to avoid memory issues with 2GB files.
 * Returns { localPath, actualBytes, expectedBytes, downloadSpeedMBps } for logging.
 */
async function downloadFromGcs(gcsUri, localPath, context = {}) {
  const match = gcsUri.match(/^gs:\/\/([^\/]+)\/(.+)$/);
  if (!match) throw new Error(`Invalid GCS URI: ${gcsUri}`);
  
  const bucketName = match[1];
  const objectPath = match[2];
  
  const startTime = Date.now();
  const timing = {
    metadata_start_ms: 0,
    metadata_end_ms: 0,
    stream_start_ms: 0,
    first_chunk_ms: 0,
    stream_end_ms: 0,
    verify_start_ms: 0,
    verify_end_ms: 0
  };
  
  // Get expected file size from GCS metadata before download
  let expectedBytes = null;
  timing.metadata_start_ms = Date.now() - startTime;
  try {
    const [metadata] = await storage.bucket(bucketName).file(objectPath).getMetadata();
    expectedBytes = metadata.size ? parseInt(metadata.size, 10) : null;
  } catch (metaErr) {
    // Non-fatal: continue without expected size
    console.warn(`[downloadFromGcs] Could not fetch metadata for ${objectPath}: ${metaErr.message}`);
  }
  timing.metadata_end_ms = Date.now() - startTime;
  
  // Use streaming download for large files (more efficient, less memory)
  const file = storage.bucket(bucketName).file(objectPath);
  const writeStream = fsSync.createWriteStream(localPath);
  
  timing.stream_start_ms = Date.now() - startTime;
  let firstChunkReceived = false;
  let bytesReceived = 0;
  
  await new Promise((resolve, reject) => {
    const readStream = file.createReadStream()
      .on('error', reject)
      .on('data', (chunk) => {
        if (!firstChunkReceived) {
          firstChunkReceived = true;
          timing.first_chunk_ms = Date.now() - startTime;
        }
        bytesReceived += chunk.length;
      });
    
    readStream.pipe(writeStream)
      .on('finish', resolve)
      .on('error', reject);
  });
  
  timing.stream_end_ms = Date.now() - startTime;
  const elapsed = Date.now() - startTime;
  
  // Verify downloaded file
  timing.verify_start_ms = Date.now() - startTime;
  let actualBytes = 0;
  try {
    const stat = await fs.stat(localPath);
    actualBytes = stat.size;
  } catch (statErr) {
    throw new Error(`Download missing: file not found after download (gcsUri=${gcsUri}, localPath=${localPath})`);
  }
  timing.verify_end_ms = Date.now() - startTime;
  
  // Calculate download speed
  const downloadSpeedMBps = actualBytes > 0 ? ((actualBytes / (1024 * 1024)) / (elapsed / 1000)).toFixed(2) : 0;
  const streamDurationMs = timing.stream_end_ms - timing.stream_start_ms;
  const timeToFirstChunkMs = timing.first_chunk_ms - timing.stream_start_ms;
  
  // Detailed timing log for download performance analysis
  console.log(JSON.stringify({
    event: 'gcs_download_timing',
    gcs_uri: gcsUri,
    bucket: bucketName,
    object_path: objectPath,
    expected_bytes: expectedBytes,
    actual_bytes: actualBytes,
    total_ms: elapsed,
    metadata_ms: timing.metadata_end_ms - timing.metadata_start_ms,
    time_to_first_chunk_ms: timeToFirstChunkMs,
    stream_duration_ms: streamDurationMs,
    verify_ms: timing.verify_end_ms - timing.verify_start_ms,
    download_speed_mbps: parseFloat(downloadSpeedMBps),
    // Performance indicators
    is_cold_start: timeToFirstChunkMs > 1000, // >1s to first chunk suggests cold start
    throughput_mb_per_sec: streamDurationMs > 0 ? ((actualBytes / (1024 * 1024)) / (streamDurationMs / 1000)).toFixed(2) : 0
  }));
  
  // Minimum file size check (50KB threshold for video files)
  const MIN_CLIP_SIZE_BYTES = 50 * 1024;
  if (actualBytes < MIN_CLIP_SIZE_BYTES) {
    throw new Error(`Download incomplete: file too small (gcsUri=${gcsUri}, actualBytes=${actualBytes}, minExpected=${MIN_CLIP_SIZE_BYTES})`);
  }
  
  // Validate file size is within limits
  if (actualBytes > MAX_CLIP_SIZE_BYTES) {
    throw new Error(`File too large: ${(actualBytes / (1024 * 1024 * 1024)).toFixed(2)}GB exceeds max ${MAX_CLIP_SIZE_BYTES / (1024 * 1024 * 1024)}GB`);
  }
  
  // If we have expected size, verify it matches
  if (expectedBytes !== null && actualBytes !== expectedBytes) {
    throw new Error(`Download incomplete: size mismatch (gcsUri=${gcsUri}, expectedBytes=${expectedBytes}, actualBytes=${actualBytes})`);
  }
  
  await cloudLog('info', 'gcs_download', `Downloaded ${objectPath} at ${downloadSpeedMBps} MB/s`, { 
    gcsUri, 
    duration_ms: elapsed, 
    actualBytes, 
    expectedBytes,
    download_speed_mbps: parseFloat(downloadSpeedMBps),
    time_to_first_chunk_ms: timeToFirstChunkMs
  }, context);
  
  return { localPath, actualBytes, expectedBytes, downloadSpeedMBps: parseFloat(downloadSpeedMBps), timeToFirstChunkMs };
}

async function uploadToGcs(localPath, gcsPath, contentType, context = {}, bucketName = GCS_BUCKET) {
  const bucket = storage.bucket(bucketName);
  const startTime = Date.now();
  
  await bucket.upload(localPath, { destination: gcsPath, metadata: { contentType } });
  
  const gcsUri = `gs://${bucketName}/${gcsPath}`;
  const elapsed = Date.now() - startTime;
  await cloudLog('info', 'gcs_upload', `Uploaded to ${gcsUri}`, { gcsUri, duration_ms: elapsed, bucket: bucketName }, context);
  return gcsUri;
}

async function generateSignedUrl(gcsUri, expirationMinutes = 240) {
  const match = gcsUri.match(/^gs:\/\/([^\/]+)\/(.+)$/);
  if (!match) throw new Error(`Invalid GCS URI: ${gcsUri}`);
  
  const bucket = match[1];
  const objectPath = match[2];
  
  const [url] = await storage.bucket(bucket).file(objectPath).getSignedUrl({
    action: 'read',
    expires: Date.now() + expirationMinutes * 60 * 1000,
  });
  
  return url;
}

/**
 * Download multiple files in parallel with concurrency limit and integrity verification.
 * Emits clip_download_integrity event for each clip.
 */
async function downloadFilesParallel(downloads, maxConcurrency, context = {}, outputId = null, requestId = null) {
  const startTime = Date.now();
  await cloudLog('info', 'parallel_download', `Downloading ${downloads.length} files (max ${maxConcurrency} parallel)`, {}, context);
  
  const results = [];
  const executing = new Set();
  
  for (const download of downloads) {
    const promise = (async () => {
      try {
        const { localPath, actualBytes, expectedBytes } = await downloadFromGcs(download.gcsUri, download.localPath, context);
        
        // Emit structured clip_download_integrity log
        console.log(JSON.stringify({
          event: 'clip_download_integrity',
          output_id: outputId,
          request_id: requestId,
          clip_id: download.id,
          gcs_uri: download.gcsUri,
          local_path: localPath,
          expected_bytes: expectedBytes,
          actual_bytes: actualBytes,
          status: 'ok'
        }));
        
        return { success: true, id: download.id, localPath, actualBytes };
      } catch (err) {
        console.log(JSON.stringify({
          event: 'clip_download_integrity',
          output_id: outputId,
          request_id: requestId,
          clip_id: download.id,
          gcs_uri: download.gcsUri,
          local_path: download.localPath,
          status: 'error',
          error: err.message
        }));
        return { success: false, id: download.id, error: err.message };
      }
    })();
    
    results.push(promise);
    executing.add(promise);
    
    promise.finally(() => executing.delete(promise));
    
    if (executing.size >= maxConcurrency) {
      await Promise.race(executing);
    }
  }
  
  const outcomes = await Promise.all(results);
  const elapsed = Date.now() - startTime;
  const failed = outcomes.filter(o => !o.success);
  
  if (failed.length > 0) {
    throw new Error(`Failed to download ${failed.length} clips: ${failed.map(f => `${f.id} (${f.error})`).join(', ')}`);
  }
  
  await cloudLog('info', 'parallel_download', `All ${downloads.length} files downloaded`, { duration_ms: elapsed }, context);
  return outcomes;
}

// ============================================================
// SUBTITLE STYLING (matches frontend SubtitlePreview)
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

// ============================================================
// SEGMENT-WORD BOUNDARY CALCULATION FOR PER-SEGMENT SYNC
// Maps TTS word timings back to their source segments
// ============================================================

/**
 * Calculate segment-word boundaries from global TTS word timings.
 * This enables per-segment speed adjustment to align video with voiceover.
 * 
 * @param {Array} timelineSegments - Timeline segments with spoken_text
 * @param {Array} wordTimings - Global word timings from TTS (sorted by start time)
 * @returns {Array} Segment boundaries with voiceover timing info and speed adjustment
 */
function calculateSegmentWordBoundaries(timelineSegments, wordTimings) {
  const segmentBoundaries = [];
  let wordIndex = 0;
  
  // TTS words per second rate (ElevenLabs averages 2.3-2.5 wps)
  const TTS_WORDS_PER_SECOND = 2.3;
  
  // Speed adjustment limits: ±15% per segment
  const MIN_SPEED_FACTOR = 0.85;
  const MAX_SPEED_FACTOR = 1.15;
  
  for (let i = 0; i < timelineSegments.length; i++) {
    const seg = timelineSegments[i];
    const spokenText = seg.script?.spoken_text?.trim() || '';
    const visualDuration = seg.use_from_clip_end - seg.use_from_clip_start;
    
    // Handle segments with no voiceover
    if (!spokenText) {
      segmentBoundaries.push({
        segmentIndex: i,
        clipId: seg.clip_id,
        wordStartIndex: wordIndex,
        wordEndIndex: wordIndex,
        words: [],
        expectedWordCount: 0,
        actualWordCount: 0,
        voiceoverStart: null,
        voiceoverEnd: null,
        voiceoverDuration: 0,
        visualDuration,
        speedAdjustment: 1.0,
        adjustedVisualDuration: visualDuration,
        syncQuality: 'no_voiceover',
        driftSeconds: 0
      });
      continue;
    }
    
    // Normalize and count expected words (match TTS tokenization)
    // Remove punctuation that TTS typically ignores during word timing
    const normalizedText = spokenText
      .replace(/[.,!?;:"""''()[\]{}—–-]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    const expectedWords = normalizedText.split(' ').filter(w => w.length > 0);
    const wordCount = expectedWords.length;
    
    // Get word timings for this segment
    const segmentWords = wordTimings.slice(wordIndex, wordIndex + wordCount);
    
    let voiceoverStart = null;
    let voiceoverEnd = null;
    let voiceoverDuration = 0;
    
    if (segmentWords.length > 0) {
      voiceoverStart = segmentWords[0].start;
      voiceoverEnd = segmentWords[segmentWords.length - 1].end;
      voiceoverDuration = voiceoverEnd - voiceoverStart;
    }
    
    // Calculate per-segment speed adjustment
    // Speed > 1 = video plays faster (to fit more video into voiceover time)
    // Speed < 1 = video plays slower (to stretch video to match voiceover time)
    let speedAdjustment = 1.0;
    let adjustedVisualDuration = visualDuration;
    
    if (voiceoverDuration > 0 && visualDuration > 0) {
      // We want: adjustedVisualDuration = voiceoverDuration
      // Speed adjustment: speedAdjustment = visualDuration / voiceoverDuration
      // If visual is 3s and voiceover is 2s, speed = 1.5 (play faster)
      // If visual is 2s and voiceover is 3s, speed = 0.67 (play slower)
      const rawSpeed = visualDuration / voiceoverDuration;
      speedAdjustment = Math.max(MIN_SPEED_FACTOR, Math.min(MAX_SPEED_FACTOR, rawSpeed));
      adjustedVisualDuration = visualDuration / speedAdjustment;
    }
    
    // Calculate drift (how far off we are after speed clamping)
    const driftSeconds = voiceoverDuration > 0 
      ? Math.abs(adjustedVisualDuration - voiceoverDuration) 
      : 0;
    
    // Determine sync quality grade
    let syncQuality = 'excellent';
    if (driftSeconds > 1.0) {
      syncQuality = 'poor';
    } else if (driftSeconds > 0.5) {
      syncQuality = 'needs_attention';
    } else if (driftSeconds > 0.2) {
      syncQuality = 'good';
    }
    
    segmentBoundaries.push({
      segmentIndex: i,
      clipId: seg.clip_id,
      wordStartIndex: wordIndex,
      wordEndIndex: wordIndex + wordCount,
      words: segmentWords,
      expectedWordCount: wordCount,
      actualWordCount: segmentWords.length,
      voiceoverStart,
      voiceoverEnd,
      voiceoverDuration,
      visualDuration,
      speedAdjustment,
      adjustedVisualDuration,
      syncQuality,
      driftSeconds,
      speedWasClipped: Math.abs(speedAdjustment - (visualDuration / voiceoverDuration)) > 0.001
    });
    
    wordIndex += wordCount;
  }
  
  return segmentBoundaries;
}

/**
 * Log comprehensive sync quality analysis for telemetry
 */
function logSyncQualityAnalysis(segmentBoundaries, outputId, requestId, voiceoverDuration, baseVideoDuration) {
  const withVoiceover = segmentBoundaries.filter(s => s.syncQuality !== 'no_voiceover');
  
  const stats = {
    total_segments: segmentBoundaries.length,
    segments_with_voiceover: withVoiceover.length,
    excellent_count: withVoiceover.filter(s => s.syncQuality === 'excellent').length,
    good_count: withVoiceover.filter(s => s.syncQuality === 'good').length,
    needs_attention_count: withVoiceover.filter(s => s.syncQuality === 'needs_attention').length,
    poor_count: withVoiceover.filter(s => s.syncQuality === 'poor').length,
    word_count_match: withVoiceover.every(s => s.expectedWordCount === s.actualWordCount),
    total_expected_words: withVoiceover.reduce((sum, s) => sum + s.expectedWordCount, 0),
    total_actual_words: withVoiceover.reduce((sum, s) => sum + s.actualWordCount, 0),
    max_drift_seconds: Math.max(...withVoiceover.map(s => s.driftSeconds), 0),
    avg_speed_adjustment: withVoiceover.length > 0 
      ? withVoiceover.reduce((sum, s) => sum + s.speedAdjustment, 0) / withVoiceover.length 
      : 1.0,
    segments_with_speed_clip: withVoiceover.filter(s => s.speedWasClipped).length
  };
  
  // Calculate overall sync grade
  let syncGrade = 'A';
  if (stats.poor_count > 0) {
    syncGrade = 'D';
  } else if (stats.needs_attention_count > withVoiceover.length * 0.3) {
    syncGrade = 'C';
  } else if (stats.needs_attention_count > 0 || stats.good_count > withVoiceover.length * 0.5) {
    syncGrade = 'B';
  }
  
  console.log(JSON.stringify({
    event: 'segment_sync_analysis',
    output_id: outputId,
    request_id: requestId,
    ...stats,
    sync_grade: syncGrade,
    voiceover_duration: voiceoverDuration,
    base_video_duration: baseVideoDuration,
    duration_ratio: baseVideoDuration > 0 ? (baseVideoDuration / voiceoverDuration).toFixed(4) : null
  }));

  // Emit to telemetry database (non-terminal lifecycle event)
  emitLifecycleEvent('segment_sync_analysis', {
    output_id: outputId,
    request_id: requestId,
    ...stats,
    sync_grade: syncGrade,
    voiceover_duration: voiceoverDuration,
    base_video_duration: baseVideoDuration,
    duration_ratio: baseVideoDuration > 0 ? parseFloat((baseVideoDuration / voiceoverDuration).toFixed(4)) : null
  });
  
  // Log individual segment sync details
  for (const boundary of segmentBoundaries) {
    if (boundary.syncQuality === 'no_voiceover') continue;
    
    console.log(JSON.stringify({
      event: 'segment_sync_detail',
      output_id: outputId,
      request_id: requestId,
      segment_index: boundary.segmentIndex,
      clip_id: boundary.clipId?.substring(0, 8),
      visual_duration: boundary.visualDuration.toFixed(3),
      voiceover_duration: boundary.voiceoverDuration.toFixed(3),
      speed_adjustment: boundary.speedAdjustment.toFixed(4),
      adjusted_visual_duration: boundary.adjustedVisualDuration.toFixed(3),
      drift_seconds: boundary.driftSeconds.toFixed(3),
      sync_quality: boundary.syncQuality,
      expected_words: boundary.expectedWordCount,
      actual_words: boundary.actualWordCount,
      speed_was_clipped: boundary.speedWasClipped
    }));

    // Emit individual segment detail to telemetry database
    emitLifecycleEvent('segment_sync_detail', {
      output_id: outputId,
      request_id: requestId,
      segment_index: boundary.segmentIndex,
      clip_id: boundary.clipId,
      visual_duration: parseFloat(boundary.visualDuration.toFixed(3)),
      voiceover_duration: parseFloat(boundary.voiceoverDuration.toFixed(3)),
      speed_adjustment: parseFloat(boundary.speedAdjustment.toFixed(4)),
      adjusted_visual_duration: parseFloat(boundary.adjustedVisualDuration.toFixed(3)),
      drift_seconds: parseFloat(boundary.driftSeconds.toFixed(3)),
      sync_quality: boundary.syncQuality,
      expected_words: boundary.expectedWordCount,
      actual_words: boundary.actualWordCount,
      speed_was_clipped: boundary.speedWasClipped
    });
  }
  
  return { stats, syncGrade };
}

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

  let highlightScale = 1;
  let highlightGlow = '';
  let highlightExtraShadow = '';

  if (settings.motion_level === 'static') {
    highlightScale = 1;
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
    highlightScale,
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
    return `<!DOCTYPE html><html><head><style>* { margin: 0; padding: 0; } body { width: ${width}px; height: ${height}px; background: transparent; }</style></head><body></body></html>`;
  }

  const highlightTextColor = getHighlightTextColor(settings, styling.useBackgroundHighlight);
  const lineHeight = 1.3;
  // Pre-calculated gap: reserves space for max scale + background highlight padding
  const maxScale = styling.highlightScale || 1;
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
      
      const motionLevel = settings.motion_level || 'static';
      const animConfig = ANIMATION_CONFIGS[motionLevel] || ANIMATION_CONFIGS.static;
      const ANIMATION_LEAD_MS = Math.round(animConfig.duration * 0.25);
      const wordStartTime = wordTiming.start;
      const elapsedMs = (currentTime - wordStartTime) * 1000 + ANIMATION_LEAD_MS;
      const animTransform = getAnimationTransformAtTime(motionLevel, elapsedMs);
      
      // Override base transform with animation scale + translateZ for GPU acceleration
      styles[6] = `transform: ${animTransform.transform} translateZ(0)`;
      
      // Dynamic margin calculation - matches frontend getHighlightMargin() exactly
      // Uses styling.highlightScale (final/max scale) not current animation scale
      const currentScale = styling.highlightScale || 1;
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

  return `<!DOCTYPE html><html><head><meta charset="UTF-8"><style>* { margin: 0; padding: 0; box-sizing: border-box; } body { width: ${width}px; height: ${height}px; background: transparent; overflow: hidden; } .subtitle-container { position: absolute; left: 0; right: 0; bottom: ${bottomPosition}%; display: flex; justify-content: center; padding: 0 ${padding}px; } .subtitle-text { display: flex; flex-wrap: wrap; justify-content: center; align-items: center; gap: ${gap}px; font-family: ${styling.fontFamily}; font-weight: ${styling.fontWeight}; font-size: ${styling.fontSize}px; letter-spacing: ${styling.letterSpacing}px; text-shadow: ${styling.textShadow}; color: ${styling.regularTextColor}; line-height: ${lineHeight}; max-width: 90%; }</style></head><body><div class="subtitle-container"><div class="subtitle-text">${wordSpans}</div></div></body></html>`;
}

// ============================================================
// FFMPEG HELPERS
// ============================================================

/**
 * Kill FFmpeg process group (includes all child processes)
 * Uses negative PID to kill entire process group
 * Returns structured result for logging
 */
function killFFmpegProcessGroup(proc, description, outputId = null, requestId = null) {
  if (!proc || !proc.pid) {
    console.log(JSON.stringify({ 
      event: 'ffmpeg_process_group_kill_skipped', 
      output_id: outputId,
      request_id: requestId,
      reason: 'no_pid', 
      description 
    }));
    return { killed: false, reason: 'no_pid' };
  }
  
  const result = { 
    pid: proc.pid, 
    pgid: -proc.pid, 
    signal: 'SIGKILL',
    group_kill_attempted: false,
    group_kill_threw: false,
    group_kill_error: null,
    direct_kill_attempted: false,
    direct_kill_threw: false,
    direct_kill_error: null
  };
  
  // Attempt process group kill (negative PID)
  result.group_kill_attempted = true;
  try {
    process.kill(-proc.pid, 'SIGKILL');
    // Signal sent - we don't verify if process actually died
  } catch (e) {
    result.group_kill_threw = true;
    result.group_kill_error = e.message;
  }
  
  // Fallback: direct kill
  result.direct_kill_attempted = true;
  try {
    proc.kill('SIGKILL');
  } catch (e) {
    result.direct_kill_threw = true;
    result.direct_kill_error = e.message;
  }
  
  console.log(JSON.stringify({ 
    event: 'ffmpeg_process_group_kill_result', 
    output_id: outputId,
    request_id: requestId,
    description,
    ...result
  }));
  
  return result;
}

/**
 * Run FFmpeg with stabilization flags to prevent hangs.
 * Used for non-segment operations where external timeout control is not needed.
 * -threads 1: Single thread to prevent oversubscription
 * -nostdin: Prevent stdin blocking
 * -hide_banner: Reduce log noise
 */
function runFFmpeg(args, description, context = {}) {
  return new Promise(async (resolve, reject) => {
    const startTime = Date.now();
    const isSignificant = !description.includes('segment');
    console.log(`[FFmpeg] Starting: ${description}`);
    if (isSignificant) {
      await cloudLog('info', 'ffmpeg', `Starting: ${description}`, {}, context);
    }
    
    const stabilizedArgs = [
      '-threads', '1',
      '-nostdin',
      '-hide_banner',
      ...args
    ];
    
    const proc = spawn('ffmpeg', stabilizedArgs, { 
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true  // Enable process group killing
    });
    let stderr = '';
    
    proc.stderr.on('data', (data) => { stderr += data.toString(); });
    
    proc.on('close', async (code) => {
      const elapsed = Date.now() - startTime;
      if (code === 0) {
        console.log(`[FFmpeg] Complete: ${description} (${elapsed}ms)`);
        if (isSignificant) {
          await cloudLog('info', 'ffmpeg', `Complete: ${description}`, { duration_ms: elapsed }, context);
        }
        resolve();
      } else {
        const errorSummary = stderr.slice(-500);
        console.error(`[FFmpeg] Failed: ${description} (${elapsed}ms)`, errorSummary);
        await cloudLog('error', 'ffmpeg', `Failed: ${description}`, { duration_ms: elapsed, stderr: errorSummary }, context);
        reject(new Error(`FFmpeg failed: ${description}`));
      }
    });
    
    proc.on('error', async (err) => {
      console.error(`[FFmpeg] Error: ${description} - ${err.message}`);
      await cloudLog('error', 'ffmpeg', `Error: ${description} - ${err.message}`, { error: err.message }, context);
      reject(err);
    });
  });
}

/**
 * Run FFmpeg with killable process handle for external timeout control.
 * Returns { proc, promise } so caller can kill the process group on timeout.
 */
function runFFmpegWithKillable(args, description, context = {}) {
  const startTime = Date.now();
  console.log(`[FFmpeg] Starting (killable): ${description}`);
  
  const stabilizedArgs = [
    '-threads', '1',
    '-nostdin',
    '-hide_banner',
    ...args
  ];
  
  const proc = spawn('ffmpeg', stabilizedArgs, { 
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: true  // CRITICAL: Enable process group killing
  });
  let stderr = '';
  
  proc.stderr.on('data', (data) => { stderr += data.toString(); });
  
  const promise = new Promise((resolve, reject) => {
    proc.on('close', (code) => {
      const elapsed = Date.now() - startTime;
      if (code === 0) {
        console.log(`[FFmpeg] Complete: ${description} (${elapsed}ms)`);
        resolve({ elapsed });
      } else {
        const errorSummary = stderr.slice(-500);
        console.error(`[FFmpeg] Failed: ${description} (${elapsed}ms)`, errorSummary);
        reject(new Error(`FFmpeg failed: ${description} - ${errorSummary.substring(0, 200)}`));
      }
    });
    
    proc.on('error', (err) => {
      console.error(`[FFmpeg] Error: ${description} - ${err.message}`);
      reject(err);
    });
  });
  
  return { proc, promise };
}

// ============================================================
// FFPROBE CLI VALIDATION WITH NOAUDIO FALLBACK
// ============================================================

/**
 * Run ffprobe CLI with hard timeout, capturing stderr.
 * Returns { success, duration, error, stderr }
 * CRITICAL: Logs to database BEFORE spawning process
 */
function runFfprobeCli(clipPath, segmentIndex, clipId, actualBytes, gcsUri, outputId, requestId, startTime, context = {}) {
  return new Promise(async (resolve) => {
    let resolved = false;
    let stderr = '';
    let stdout = '';
    
    // Dynamic timeout based on file size
    const timeoutMs = getFfprobeTimeout(actualBytes);
    
    // CRITICAL: Log to database BEFORE spawning ffprobe
    criticalLog('ffprobe_spawn_start', `About to spawn ffprobe for segment ${segmentIndex}`, {
      output_id: outputId,
      request_id: requestId,
      segment_index: segmentIndex,
      clip_id: clipId,
      clip_path: clipPath,
      actual_bytes: actualBytes,
      timeout_ms: timeoutMs
    });
    
    await cloudLog('info', 'ffprobe_spawn', `Spawning ffprobe for segment ${segmentIndex} (timeout=${timeoutMs}ms)`, {
      segment_index: segmentIndex,
      clip_id: clipId,
      actual_bytes: actualBytes,
      timeout_ms: timeoutMs
    }, context);
    await flushLogs(); // Ensure log is written BEFORE spawn
    
    // Spawn ffprobe CLI directly
    const proc = spawn('ffprobe', [
      '-v', 'error',
      '-show_entries', 'format=duration',
      '-of', 'default=nk=1:nw=1',
      clipPath
    ], {
      stdio: ['ignore', 'pipe', 'pipe']
    });
    
    criticalLog('ffprobe_spawned', `ffprobe spawned with PID ${proc.pid}`, {
      output_id: outputId,
      request_id: requestId,
      segment_index: segmentIndex,
      pid: proc.pid
    });
    
    proc.stdout.on('data', (data) => { stdout += data.toString(); });
    proc.stderr.on('data', (data) => { stderr += data.toString(); });
    
    // Hard timeout - dynamic based on file size
    const timer = setTimeout(() => {
      if (resolved) return;
      resolved = true;
      
      const elapsedMs = Date.now() - startTime;
      const errMsg = `ffprobe timeout: segment ${segmentIndex} (clip ${clipId.substring(0, 8)}) exceeded ${timeoutMs}ms`;
      
      criticalLog('ffprobe_timeout', errMsg, {
        output_id: outputId,
        request_id: requestId,
        segment_index: segmentIndex,
        elapsed_ms: elapsedMs,
        timeout_ms: timeoutMs
      });
      
      // Kill the process
      try {
        proc.kill('SIGKILL');
      } catch (e) { /* ignore */ }
      
      console.log(JSON.stringify({
        event: 'ffprobe_validation',
        output_id: outputId,
        request_id: requestId,
        segment_index: segmentIndex,
        clip_id: clipId,
        local_path: clipPath,
        gcs_uri: gcsUri,
        actual_bytes: actualBytes,
        elapsed_ms: elapsedMs,
        timeout_ms: timeoutMs,
        stderr: stderr.substring(0, 500),
        status: 'timeout',
        error: errMsg
      }));
      
      resolve({ success: false, error: errMsg, stderr });
    }, timeoutMs);
    
    proc.on('close', (code) => {
      if (resolved) return;
      resolved = true;
      clearTimeout(timer);
      
      const elapsedMs = Date.now() - startTime;
      
      criticalLog('ffprobe_close', `ffprobe closed with code ${code}`, {
        output_id: outputId,
        request_id: requestId,
        segment_index: segmentIndex,
        exit_code: code,
        elapsed_ms: elapsedMs
      });
      
      if (code === 0) {
        const duration = parseFloat(stdout.trim());
        if (isNaN(duration) || duration <= 0) {
          const errMsg = `Invalid clip: segment ${segmentIndex} (clip ${clipId.substring(0, 8)}) has no valid duration`;
          console.log(JSON.stringify({
            event: 'ffprobe_validation',
            output_id: outputId,
            request_id: requestId,
            segment_index: segmentIndex,
            clip_id: clipId,
            local_path: clipPath,
            gcs_uri: gcsUri,
            actual_bytes: actualBytes,
            elapsed_ms: elapsedMs,
            stdout: stdout.substring(0, 100),
            status: 'error',
            error: errMsg
          }));
          resolve({ success: false, error: errMsg });
        } else {
          console.log(JSON.stringify({
            event: 'ffprobe_validation',
            output_id: outputId,
            request_id: requestId,
            segment_index: segmentIndex,
            clip_id: clipId,
            local_path: clipPath,
            gcs_uri: gcsUri,
            actual_bytes: actualBytes,
            elapsed_ms: elapsedMs,
            duration_sec: duration,
            status: 'ok'
          }));
          resolve({ success: true, duration });
        }
      } else {
        const errMsg = `ffprobe failed: segment ${segmentIndex} (clip ${clipId.substring(0, 8)}) - exit_code=${code}`;
        console.log(JSON.stringify({
          event: 'ffprobe_validation',
          output_id: outputId,
          request_id: requestId,
          segment_index: segmentIndex,
          clip_id: clipId,
          local_path: clipPath,
          gcs_uri: gcsUri,
          actual_bytes: actualBytes,
          elapsed_ms: elapsedMs,
          exit_code: code,
          stderr: stderr.substring(0, 500),
          status: 'error',
          error: errMsg
        }));
        resolve({ success: false, error: errMsg, stderr });
      }
    });
    
    proc.on('error', (err) => {
      if (resolved) return;
      resolved = true;
      clearTimeout(timer);
      
      const elapsedMs = Date.now() - startTime;
      const errMsg = `ffprobe spawn error: segment ${segmentIndex} (clip ${clipId.substring(0, 8)}) - ${err.message}`;
      
      criticalLog('ffprobe_spawn_error', errMsg, {
        output_id: outputId,
        request_id: requestId,
        segment_index: segmentIndex,
        error: err.message
      });
      
      console.log(JSON.stringify({
        event: 'ffprobe_validation',
        output_id: outputId,
        request_id: requestId,
        segment_index: segmentIndex,
        clip_id: clipId,
        local_path: clipPath,
        gcs_uri: gcsUri,
        actual_bytes: actualBytes,
        elapsed_ms: elapsedMs,
        status: 'error',
        error: errMsg
      }));
      
      resolve({ success: false, error: errMsg });
    });
  });
}

/**
 * Validate clip with ffprobe CLI before processing.
 * Uses direct CLI invocation with hard timeout and stderr capture.
 * If main clip fails, tries noaudio fallback.
 * Returns { duration, clipPathToUse } if valid, throws if corrupt/timeout.
 */
async function validateClipWithFfprobe(clipPath, segmentIndex, clipId, context, outputId = null, requestId = null, gcsUri = null, noaudioPath = null, noaudioGcsUri = null) {
  const ffprobeStartTime = Date.now();
  
  criticalLog('validate_clip_start', `Starting validation for segment ${segmentIndex}`, {
    output_id: outputId,
    request_id: requestId,
    segment_index: segmentIndex,
    clip_id: clipId,
    clip_path: clipPath
  });
  
  // Get file size for diagnostics
  let actualBytes = null;
  try {
    const stat = await fs.stat(clipPath);
    actualBytes = stat.size;
  } catch (statErr) {
    const elapsedMs = Date.now() - ffprobeStartTime;
    const errMsg = `ffprobe pre-check failed: segment ${segmentIndex} (clip ${clipId.substring(0, 8)}) - file not accessible: ${statErr.message}`;
    console.log(JSON.stringify({
      event: 'ffprobe_validation',
      output_id: outputId,
      request_id: requestId,
      segment_index: segmentIndex,
      clip_id: clipId,
      local_path: clipPath,
      gcs_uri: gcsUri,
      actual_bytes: null,
      elapsed_ms: elapsedMs,
      status: 'error',
      error: errMsg
    }));
    throw new Error(errMsg);
  }
  
  criticalLog('validate_clip_stat_ok', `File stat OK: ${actualBytes} bytes`, {
    output_id: outputId,
    request_id: requestId,
    segment_index: segmentIndex,
    actual_bytes: actualBytes
  });
  
  // Try main clip first
  const mainResult = await runFfprobeCli(clipPath, segmentIndex, clipId, actualBytes, gcsUri, outputId, requestId, ffprobeStartTime, context);
  
  if (mainResult.success) {
    criticalLog('validate_clip_success', `Validation passed for segment ${segmentIndex}`, {
      output_id: outputId,
      request_id: requestId,
      segment_index: segmentIndex,
      duration: mainResult.duration
    });
    return { duration: mainResult.duration, clipPathToUse: clipPath };
  }
  
  // Main clip failed - try noaudio fallback if available
  if (noaudioPath) {
    console.log(JSON.stringify({
      event: 'ffprobe_fallback_noaudio',
      output_id: outputId,
      request_id: requestId,
      segment_index: segmentIndex,
      clip_id: clipId,
      main_error: mainResult.error,
      noaudio_path: noaudioPath,
      noaudio_gcs_uri: noaudioGcsUri
    }));
    
    // Check noaudio file exists and get size
    let noaudioBytes = null;
    try {
      const noaudioStat = await fs.stat(noaudioPath);
      noaudioBytes = noaudioStat.size;
    } catch (statErr) {
      // noaudio file not accessible, throw original error
      throw new Error(mainResult.error);
    }
    
    const noaudioResult = await runFfprobeCli(noaudioPath, segmentIndex, clipId, noaudioBytes, noaudioGcsUri, outputId, requestId, Date.now(), context);
    
    if (noaudioResult.success) {
      console.log(JSON.stringify({
        event: 'ffprobe_fallback_success',
        output_id: outputId,
        request_id: requestId,
        segment_index: segmentIndex,
        clip_id: clipId,
        noaudio_path: noaudioPath,
        duration_sec: noaudioResult.duration
      }));
      return { duration: noaudioResult.duration, clipPathToUse: noaudioPath };
    }
    
    // Both failed
    throw new Error(`Both main and noaudio clips failed ffprobe: main=${mainResult.error}, noaudio=${noaudioResult.error}`);
  }
  
  // No noaudio fallback available
  throw new Error(mainResult.error);
}

async function getVideoDuration(filePath) {
  return new Promise((resolve, reject) => {
    ffmpeg.ffprobe(filePath, (err, metadata) => {
      if (err) reject(err);
      else resolve(metadata.format.duration);
    });
  });
}

/**
 * OPTIMIZED: Process a single segment to a standardized format
 * Uses ultrafast preset for intermediates (will be re-encoded in final pass anyway)
 */
async function processSegment(seg, clipPath, outputPath, targetWidth, targetHeight, targetFps, context) {
  const duration = seg.use_from_clip_end - seg.use_from_clip_start;
  
  await runFFmpeg([
    '-y',
    '-ss', String(seg.use_from_clip_start),
    '-i', clipPath,
    '-t', String(duration),
    '-vf', `crop=ih*9/16:ih,scale=${targetWidth}:${targetHeight}`,
    '-c:v', 'libx264',
    '-preset', 'ultrafast',  // OPTIMIZED: ultrafast for intermediates
    '-crf', '18',            // Lower CRF for intermediate (quality preserved in final)
    '-an',
    '-r', String(targetFps),
    '-pix_fmt', 'yuv420p',   // Ensure consistent pixel format for concat
    outputPath
  ], `Trim/crop segment`, context);
  
  return outputPath;
}

/**
 * Process a single segment with per-segment timeout and process group kill.
 * Uses Promise.race for hard timeout that actually kills FFmpeg.
 * Supports noaudio fallback if main clip ffprobe fails.
 */
async function processSegmentWithTimeout(seg, segmentIndex, clipPath, outputPath, targetWidth, targetHeight, targetFps, context, outputId, requestId, clipInfo = {}, segmentBoundary = null) {
  const segmentDuration = seg.use_from_clip_end - seg.use_from_clip_start;
  const segmentStartTime = Date.now();
  
  // Dynamic timeout: 5 min base + 60x segment duration (handles 45-min segments)
  const SEGMENT_TIMEOUT_MS = Math.max(SEGMENT_TIMEOUT_BASE_MS, segmentDuration * SEGMENT_TIMEOUT_MULTIPLIER * 1000);
  
  // ============================================================
  // DETAILED TIMING INSTRUMENTATION
  // Track every phase to identify the real bottleneck
  // ============================================================
  const timing = {
    segment_index: segmentIndex,
    segment_duration_sec: segmentDuration,
    ffprobe_start_ms: 0,
    ffprobe_end_ms: 0,
    ffprobe_duration_ms: 0,
    ffmpeg_spawn_ms: 0,
    ffmpeg_first_data_ms: 0,  // Time to first stderr output
    ffmpeg_complete_ms: 0,
    ffmpeg_encoding_ms: 0,
    total_ms: 0,
    clip_size_bytes: clipInfo.fileSizeBytes || 0,
    used_noaudio: false
  };
  
  // CRITICAL: Log to database BEFORE starting segment
  criticalLog('segment_processing_start', `Starting segment ${segmentIndex} processing`, {
    output_id: outputId,
    request_id: requestId,
    segment_index: segmentIndex,
    clip_id: seg.clip_id,
    duration_sec: segmentDuration,
    timeout_ms: SEGMENT_TIMEOUT_MS,
    clip_size_bytes: clipInfo.fileSizeBytes || 'unknown'
  });
  
  await cloudLog('info', 'segment_start', `Processing segment ${segmentIndex} (duration=${segmentDuration.toFixed(2)}s, timeout=${SEGMENT_TIMEOUT_MS}ms)`, {
    segment_index: segmentIndex,
    clip_id: seg.clip_id,
    duration_sec: segmentDuration,
    timeout_ms: SEGMENT_TIMEOUT_MS
  }, context);
  await flushLogs(); // Ensure log is written BEFORE processing
  
  // Structured logging BEFORE start
  console.log(JSON.stringify({
    event: 'segment_start',
    output_id: outputId,
    request_id: requestId,
    segment_index: segmentIndex,
    clip_id: seg.clip_id,
    clip_path: clipPath,
    noaudio_path: clipInfo.noaudioPath || null,
    gcs_uri: clipInfo.gcsUri || null,
    file_size_bytes: clipInfo.fileSizeBytes || null,
    trim_start: seg.use_from_clip_start,
    trim_end: seg.use_from_clip_end,
    duration_sec: segmentDuration,
    timeout_ms: SEGMENT_TIMEOUT_MS
  }));
  
  // ============================================================
  // PHASE 1: FFPROBE VALIDATION
  // ============================================================
  timing.ffprobe_start_ms = Date.now() - segmentStartTime;
  
  const { clipPathToUse } = await validateClipWithFfprobe(
    clipPath, 
    segmentIndex, 
    seg.clip_id, 
    context, 
    outputId, 
    requestId,
    clipInfo.gcsUri || null,
    clipInfo.noaudioPath || null,
    clipInfo.noaudioGcsUri || null
  );
  
  timing.ffprobe_end_ms = Date.now() - segmentStartTime;
  timing.ffprobe_duration_ms = timing.ffprobe_end_ms - timing.ffprobe_start_ms;
  timing.used_noaudio = clipPathToUse !== clipPath;
  
  // Log ffprobe timing
  console.log(JSON.stringify({
    event: 'segment_phase_complete',
    output_id: outputId,
    request_id: requestId,
    segment_index: segmentIndex,
    phase: 'ffprobe',
    duration_ms: timing.ffprobe_duration_ms,
    used_noaudio: timing.used_noaudio
  }));
  
  // Log if we're using noaudio fallback
  if (timing.used_noaudio) {
    console.log(JSON.stringify({
      event: 'segment_using_noaudio',
      output_id: outputId,
      request_id: requestId,
      segment_index: segmentIndex,
      clip_id: seg.clip_id,
      original_path: clipPath,
      noaudio_path: clipPathToUse
    }));
  }
  
  // ============================================================
  // PHASE 2: FFMPEG ENCODING
  // ============================================================
  criticalLog('segment_ffmpeg_start', `About to spawn FFmpeg for segment ${segmentIndex}`, {
    output_id: outputId,
    request_id: requestId,
    segment_index: segmentIndex,
    clip_path_to_use: clipPathToUse,
    ffprobe_took_ms: timing.ffprobe_duration_ms
  });
  
  await cloudLog('info', 'segment_ffmpeg_spawn', `Spawning FFmpeg for segment ${segmentIndex}`, {
    segment_index: segmentIndex,
    clip_id: seg.clip_id,
    ffprobe_duration_ms: timing.ffprobe_duration_ms
  }, context);
  await flushLogs();
  
  timing.ffmpeg_spawn_ms = Date.now() - segmentStartTime;
  
  // ============================================================
  // PER-SEGMENT SPEED ADJUSTMENT FOR VOICEOVER SYNC
  // Adjust video playback speed to match voiceover duration
  // ============================================================
  const speedAdjustment = segmentBoundary?.speedAdjustment || 1.0;
  const needsSpeedAdjustment = Math.abs(speedAdjustment - 1.0) > 0.001;
  
  // Log per-segment speed adjustment
  if (needsSpeedAdjustment) {
    console.log(JSON.stringify({
      event: 'segment_speed_adjustment',
      output_id: outputId,
      request_id: requestId,
      segment_index: segmentIndex,
      clip_id: seg.clip_id,
      visual_duration: segmentDuration,
      voiceover_duration: segmentBoundary?.voiceoverDuration || 0,
      speed_adjustment: speedAdjustment,
      sync_quality: segmentBoundary?.syncQuality || 'unknown',
      drift_seconds: segmentBoundary?.driftSeconds || 0
    }));

    // Emit speed adjustment event to telemetry database
    emitLifecycleEvent('segment_speed_adjustment', {
      output_id: outputId,
      request_id: requestId,
      segment_index: segmentIndex,
      clip_id: seg.clip_id,
      visual_duration: segmentDuration,
      voiceover_duration: segmentBoundary?.voiceoverDuration || 0,
      speed_adjustment: speedAdjustment,
      sync_quality: segmentBoundary?.syncQuality || 'unknown',
      drift_seconds: segmentBoundary?.driftSeconds || 0
    });
  }
  
  // Build video filter chain
  // setpts adjusts playback speed: PTS/speed makes video faster, PTS*speed makes it slower
  // For speed > 1 (video plays faster): setpts = PTS/speed
  // For speed < 1 (video plays slower): setpts = PTS/speed (which means PTS*larger_number)
  const setptsValue = (1 / speedAdjustment).toFixed(6);
  
  let videoFilters = `crop=ih*9/16:ih,scale=${targetWidth}:${targetHeight}`;
  if (needsSpeedAdjustment) {
    videoFilters += `,setpts=PTS*${setptsValue}`;
  }
  
  // Build FFmpeg args with the validated clip path and optional speed adjustment
  const ffmpegArgs = [
    '-y',
    '-ss', String(seg.use_from_clip_start),
    '-i', clipPathToUse,  // Use validated path (may be noaudio fallback)
    '-t', String(segmentDuration),
    '-vf', videoFilters,
    '-c:v', 'libx264',
    '-preset', 'ultrafast',
    '-crf', '18',
    '-an',
    '-r', String(targetFps),
    '-pix_fmt', 'yuv420p',
    outputPath
  ];
  
  // Run FFmpeg with per-segment timeout + process group kill
  const description = `Segment ${segmentIndex} (clip ${seg.clip_id.substring(0, 8)})`;
  const { proc, promise } = runFFmpegWithKillable(ffmpegArgs, description, context);
  
  criticalLog('segment_ffmpeg_spawned', `FFmpeg spawned with PID ${proc.pid}`, {
    output_id: outputId,
    request_id: requestId,
    segment_index: segmentIndex,
    pid: proc.pid,
    time_to_spawn_ms: Date.now() - segmentStartTime - timing.ffmpeg_spawn_ms
  });
  
  // Track first data from FFmpeg (indicates it started processing)
  let firstDataReceived = false;
  proc.stderr.on('data', () => {
    if (!firstDataReceived) {
      firstDataReceived = true;
      timing.ffmpeg_first_data_ms = Date.now() - segmentStartTime;
      console.log(JSON.stringify({
        event: 'segment_ffmpeg_first_output',
        output_id: outputId,
        request_id: requestId,
        segment_index: segmentIndex,
        time_to_first_output_ms: timing.ffmpeg_first_data_ms - timing.ffmpeg_spawn_ms
      }));
    }
  });
  
  // Create timeout promise that kills process group
  let timeoutId;
  const timeoutPromise = new Promise((_, reject) => {
    timeoutId = setTimeout(() => {
      const elapsedMs = Date.now() - segmentStartTime;
      
      criticalLog('segment_timeout', `Segment ${segmentIndex} TIMEOUT after ${elapsedMs}ms`, {
        output_id: outputId,
        request_id: requestId,
        segment_index: segmentIndex,
        elapsed_ms: elapsedMs,
        timeout_ms: SEGMENT_TIMEOUT_MS,
        timing_breakdown: timing
      });
      
      console.log(JSON.stringify({
        event: 'segment_timeout',
        output_id: outputId,
        request_id: requestId,
        segment_index: segmentIndex,
        clip_id: seg.clip_id,
        trim_start: seg.use_from_clip_start,
        trim_end: seg.use_from_clip_end,
        timeout_ms: SEGMENT_TIMEOUT_MS,
        elapsed_ms: elapsedMs,
        timing_breakdown: timing
      }));
      killFFmpegProcessGroup(proc, description, outputId, requestId);
      
      // Log segment exit for timeout path
      console.log(JSON.stringify({
        event: 'segment_exit',
        output_id: outputId,
        request_id: requestId,
        segment_index: segmentIndex,
        clip_id: seg.clip_id,
        status: 'timeout',
        elapsed_ms: elapsedMs,
        timeout_fired: true,
        timing_breakdown: timing
      }));
      
      reject(new Error(
        `Segment ${segmentIndex} timeout after ${SEGMENT_TIMEOUT_MS}ms ` +
        `(clip=${seg.clip_id.substring(0, 8)}, ` +
        `trim=${seg.use_from_clip_start.toFixed(2)}-${seg.use_from_clip_end.toFixed(2)}s, ` +
        `ffprobe=${timing.ffprobe_duration_ms}ms, ` +
        `timeout_type=per_segment_hard)`
      ));
    }, SEGMENT_TIMEOUT_MS);
  });
  
  try {
    // Race: FFmpeg completion vs timeout
    const result = await Promise.race([promise, timeoutPromise]);
    clearTimeout(timeoutId);
    
    timing.ffmpeg_complete_ms = Date.now() - segmentStartTime;
    timing.ffmpeg_encoding_ms = timing.ffmpeg_complete_ms - timing.ffmpeg_spawn_ms;
    timing.total_ms = Date.now() - segmentStartTime;
    
    criticalLog('segment_complete', `Segment ${segmentIndex} completed in ${timing.total_ms}ms`, {
      output_id: outputId,
      request_id: requestId,
      segment_index: segmentIndex,
      elapsed_ms: timing.total_ms,
      timing_breakdown: timing
    });
    
    // DETAILED TIMING LOG - This is the key diagnostic output
    console.log(JSON.stringify({
      event: 'segment_timing_breakdown',
      output_id: outputId,
      request_id: requestId,
      segment_index: segmentIndex,
      clip_id: seg.clip_id,
      segment_duration_sec: segmentDuration,
      clip_size_mb: clipInfo.fileSizeBytes ? (clipInfo.fileSizeBytes / (1024 * 1024)).toFixed(2) : 'unknown',
      ffprobe_ms: timing.ffprobe_duration_ms,
      ffmpeg_spawn_to_first_output_ms: timing.ffmpeg_first_data_ms ? timing.ffmpeg_first_data_ms - timing.ffmpeg_spawn_ms : 'no_output',
      ffmpeg_encoding_ms: timing.ffmpeg_encoding_ms,
      total_ms: timing.total_ms,
      used_noaudio: timing.used_noaudio,
      // Calculated metrics
      encoding_ratio: (timing.ffmpeg_encoding_ms / (segmentDuration * 1000)).toFixed(2), // How many ms per second of video
      bottleneck: timing.ffprobe_duration_ms > timing.ffmpeg_encoding_ms ? 'ffprobe' : 'ffmpeg'
    }));
    
    console.log(JSON.stringify({
      event: 'segment_complete',
      output_id: outputId,
      request_id: requestId,
      segment_index: segmentIndex,
      clip_id: seg.clip_id,
      elapsed_ms: result.elapsed,
      used_noaudio: timing.used_noaudio
    }));
    
    // Log segment exit for success path
    console.log(JSON.stringify({
      event: 'segment_exit',
      output_id: outputId,
      request_id: requestId,
      segment_index: segmentIndex,
      clip_id: seg.clip_id,
      status: 'success',
      elapsed_ms: timing.total_ms,
      timeout_fired: false
    }));
    
    return outputPath;
  } catch (err) {
    clearTimeout(timeoutId);
    
    timing.total_ms = Date.now() - segmentStartTime;
    
    criticalLog('segment_error', `Segment ${segmentIndex} FAILED: ${err.message}`, {
      output_id: outputId,
      request_id: requestId,
      segment_index: segmentIndex,
      error: err.message,
      timing_breakdown: timing
    });
    
    // Log timing even on failure
    console.log(JSON.stringify({
      event: 'segment_timing_breakdown',
      output_id: outputId,
      request_id: requestId,
      segment_index: segmentIndex,
      clip_id: seg.clip_id,
      segment_duration_sec: segmentDuration,
      status: 'error',
      error: err.message,
      ffprobe_ms: timing.ffprobe_duration_ms,
      ffmpeg_encoding_ms: timing.ffmpeg_encoding_ms || 'incomplete',
      total_ms: timing.total_ms
    }));
    
    throw err;
  }
}

/**
 * Process segments SEQUENTIALLY with per-segment hard timeout.
 * Each segment has its own timeout with process group kill.
 * 15-minute watchdog as last-resort fallback.
 * Supports noaudio fallback for each clip.
 */
async function processSegmentsParallel(timelineSegments, clipPaths, clipInfoMap, workDir, targetWidth, targetHeight, targetFps, context, outputId, requestId, segmentBoundaries = null) {
  const startTime = Date.now();
  
  criticalLog('stage3_start', `Starting Stage 3: ${timelineSegments.length} segments`, {
    output_id: outputId,
    request_id: requestId,
    segment_count: timelineSegments.length
  });
  
  await cloudLog('info', 'segment_processing', `Processing ${timelineSegments.length} segments with per-segment timeout + process group kill`, {}, context);
  await flushLogs();
  
  const segmentPaths = [];
  let completedCount = 0;
  let lastProgressTime = Date.now();
  let watchdogTriggered = false;
  
  // Per-segment timing accumulator
  const perSegmentMs = [];
  
  // Heartbeat interval during segment processing (every 10 seconds)
  const heartbeatInterval = setInterval(async () => {
    if (outputId) {
      await updateOutputHeartbeat(outputId);
      const timeSinceProgress = Date.now() - lastProgressTime;
      console.log(JSON.stringify({
        event: 'heartbeat_progress',
        output_id: outputId,
        request_id: requestId,
        current_segment: completedCount,
        total_segments: timelineSegments.length,
        completed: completedCount,
        ms_since_last_progress: timeSinceProgress
      }));
    }
  }, 10000);
  
  // Watchdog: 15-minute last-resort fallback
  const watchdogInterval = setInterval(() => {
    const timeSinceProgress = Date.now() - lastProgressTime;
    if (timeSinceProgress > STAGE3_WATCHDOG_TIMEOUT_MS) {
      watchdogTriggered = true;
      criticalLog('watchdog_triggered', `WATCHDOG: No progress for ${Math.round(timeSinceProgress/1000)}s`, {
        output_id: outputId,
        request_id: requestId,
        completed_segments: completedCount,
        total_segments: timelineSegments.length
      });
      console.error(`[WATCHDOG] No progress for ${Math.round(timeSinceProgress/1000)}s - triggering abort`);
    }
  }, 30000);
  
  try {
    for (let i = 0; i < timelineSegments.length; i++) {
      // Check watchdog before starting each segment
      if (watchdogTriggered) {
        const errorMsg = `Stage 3 watchdog triggered: no progress for 15 minutes at segment ${i}/${timelineSegments.length}`;
        criticalLog('watchdog_abort', errorMsg, {
          output_id: outputId,
          request_id: requestId,
          segment_index: i
        });
        if (outputId) {
          await updateOutputStatus(outputId, 'failed', { error_message: errorMsg });
        }
        throw new Error(errorMsg);
      }
      
      const seg = timelineSegments[i];
      const clipPath = clipPaths[seg.clip_id];
      const clipInfo = clipInfoMap[seg.clip_id] || {};
      
      if (!clipPath) {
        const errorMsg = `Clip not found: ${seg.clip_id}`;
        if (outputId) {
          await updateOutputStatus(outputId, 'failed', { error_message: errorMsg });
        }
        throw new Error(errorMsg);
      }
      
      const segmentPath = `${workDir}/segment_${i}.mp4`;
      
      try {
        const segStartTime = Date.now();
        // Get per-segment sync boundary if available
        const segmentBoundary = segmentBoundaries ? segmentBoundaries[i] : null;
        await processSegmentWithTimeout(
          seg, i, clipPath, segmentPath, 
          targetWidth, targetHeight, targetFps, 
          context, outputId, requestId, clipInfo, segmentBoundary
        );
        completedCount++;
        lastProgressTime = Date.now(); // Reset watchdog timer on success
        segmentPaths.push(segmentPath);
        perSegmentMs.push(Date.now() - segStartTime);
        
        criticalLog('segment_loop_complete', `Loop: segment ${i} done, ${completedCount}/${timelineSegments.length}`, {
          output_id: outputId,
          request_id: requestId,
          segment_index: i,
          completed: completedCount,
          total: timelineSegments.length
        });
      } catch (err) {
        // Fail fast: immediately mark as failed and stop
        console.log(JSON.stringify({
          event: 'segment_failed',
          output_id: outputId,
          request_id: requestId,
          segment_index: i,
          clip_id: seg.clip_id,
          error: err.message
        }));
        
        // Log segment exit for error path
        console.log(JSON.stringify({
          event: 'segment_exit',
          output_id: outputId,
          request_id: requestId,
          segment_index: i,
          clip_id: seg.clip_id,
          status: 'error',
          error: err.message,
          timeout_fired: false
        }));
        
        if (outputId) {
          await updateOutputStatus(outputId, 'failed', { error_message: err.message });
        }
        
        throw err; // Stop the job
      }
    }
    
    const elapsed = Date.now() - startTime;
    
    criticalLog('stage3_complete', `Stage 3 complete: ${timelineSegments.length} segments in ${elapsed}ms`, {
      output_id: outputId,
      request_id: requestId,
      duration_ms: elapsed,
      segment_count: timelineSegments.length
    });
    
    await cloudLog('info', 'segment_processing', `All ${timelineSegments.length} segments processed`, { duration_ms: elapsed, completedCount }, context);
    
    return { segmentPaths, perSegmentMs, stage3TotalMs: elapsed };
  } finally {
    clearInterval(heartbeatInterval);
    clearInterval(watchdogInterval);
  }
}

// ============================================================
// OPTIMIZED SUBTITLE FRAME GENERATION v2.0
// PHASE 2: Hybrid FPS + Batch HTML Pre-generation
// Renders at 30fps during word transitions, 15fps for static periods
// ============================================================

/**
 * HYBRID FPS CONFIG: Full speed during transitions, reduced for static
 * Returns { baseFps, transitionFps } for dynamic switching
 */
function getSubtitleFpsConfig(videoDurationSec) {
  // Base FPS for static periods (word not animating)
  let baseFps;
  if (videoDurationSec > 30 * 60) baseFps = 8;   // >30 min: 8fps
  else if (videoDurationSec > 15 * 60) baseFps = 10; // >15 min: 10fps
  else if (videoDurationSec > 5 * 60) baseFps = 12;  // >5 min: 12fps
  else baseFps = 15;                                  // <=5 min: 15fps
  
  // Transition FPS (during word pop animation)
  // Always 30 for smooth animations regardless of video length
  const transitionFps = 30;
  
  return { baseFps, transitionFps };
}

/**
 * Calculate frame timestamps using hybrid FPS strategy.
 * High FPS during word transitions, low FPS during static periods.
 * This reduces total frames by 30-40% without visual impact.
 */
function calculateHybridFrameTimestamps(videoDuration, phrases, animDurationSec, transitionFps, staticFps) {
  const timestamps = [];
  
  // Build list of transition windows (when we need high FPS)
  const transitionWindows = [];
  for (const phrase of phrases) {
    if (!phrase.words) continue;
    for (const word of phrase.words) {
      transitionWindows.push({
        start: word.start,
        end: Math.min(word.end, word.start + animDurationSec + 0.1) // Animation + buffer
      });
    }
  }
  
  // Merge overlapping windows
  transitionWindows.sort((a, b) => a.start - b.start);
  const mergedWindows = [];
  for (const window of transitionWindows) {
    if (mergedWindows.length === 0 || window.start > mergedWindows[mergedWindows.length - 1].end) {
      mergedWindows.push({ ...window });
    } else {
      mergedWindows[mergedWindows.length - 1].end = Math.max(
        mergedWindows[mergedWindows.length - 1].end,
        window.end
      );
    }
  }
  
  // Generate timestamps with appropriate FPS
  let currentTime = 0;
  while (currentTime < videoDuration) {
    timestamps.push(currentTime);
    
    // Check if we're in a transition window
    const inTransition = mergedWindows.some(w => 
      currentTime >= w.start && currentTime < w.end
    );
    
    const fps = inTransition ? transitionFps : staticFps;
    currentTime += 1 / fps;
  }
  
  return timestamps;
}

/**
 * Generate subtitle frames with frame-accurate animations.
 * PHASE 2 OPTIMIZATIONS:
 * - Hybrid FPS: 30fps for animations, 15fps for static (30-40% fewer frames)
 * - Batch HTML pre-generation to reduce GC pressure
 * - Per-frame timing telemetry for performance analysis
 */
async function generateSubtitleFrames(page, framesDir, videoDuration, subtitleFps, phrases, subtitleSettings, styling, bottomPosition, targetWidth, targetHeight, context) {
  const motionLevel = subtitleSettings.motion_level || 'static';
  const animConfig = ANIMATION_CONFIGS[motionLevel] || ANIMATION_CONFIGS.static;
  const animDurationSec = animConfig.duration / 1000;
  
  // PHASE 2: Hybrid FPS config
  const fpsConfig = getSubtitleFpsConfig(videoDuration);
  const TRANSITION_FPS = motionLevel === 'static' ? 10 : fpsConfig.transitionFps;
  const STATIC_FPS = motionLevel === 'static' ? 10 : fpsConfig.baseFps;
  
  // Calculate frame timestamps using hybrid approach
  const frameTimestamps = motionLevel === 'static' 
    ? Array.from({ length: Math.ceil(videoDuration * 10) }, (_, i) => i / 10)
    : calculateHybridFrameTimestamps(videoDuration, phrases, animDurationSec, TRANSITION_FPS, STATIC_FPS);
  
  const totalFrames = frameTimestamps.length;
  const startTime = Date.now();
  
  // PHASE 1: Per-frame timing telemetry
  const frameTimings = {
    setContentTimes: [],
    screenshotTimes: [],
    slowFrames: [], // Frames taking >100ms
    chromeMemorySnapshots: [],
  };
  
  const estimatedTimeMinutes = totalFrames / 20 / 60; // Conservative estimate
  await cloudLog('info', 'subtitle_render', 
    `Generating ${totalFrames} subtitle frames using HYBRID FPS. Motion: ${motionLevel}, transitionFps: ${TRANSITION_FPS}, staticFps: ${STATIC_FPS}. Estimated time: ${estimatedTimeMinutes.toFixed(1)} min`, 
    { totalFrames, transitionFps: TRANSITION_FPS, staticFps: STATIC_FPS, videoDuration, estimatedMinutes: estimatedTimeMinutes, motionLevel, animDurationMs: animConfig.duration }, 
    context
  );
  
  // PHASE 2: Batch HTML pre-generation to reduce GC pressure during render loop
  console.log(`[Subtitles] Pre-generating HTML for ${totalFrames} frames...`);
  const preGenStart = Date.now();
  const preGeneratedFrames = [];
  
  for (let i = 0; i < frameTimestamps.length; i++) {
    const time = frameTimestamps[i];
    const active = getActiveSubtitleAtTime(time, phrases);
    const currentWordIndex = active ? active.wordIndexInPhrase : -1;
    
    const html = generateSubtitleFrameHTML(
      targetWidth, targetHeight, subtitleSettings, styling, bottomPosition,
      active ? active.phrase : null,
      currentWordIndex,
      time // Pass current time for frame-accurate animation
    );
    
    preGeneratedFrames.push({
      time,
      html,
      phraseIndex: active?.phraseIndex ?? -1,
      wordIndex: currentWordIndex,
      wordStartTime: (active?.phrase?.words?.[currentWordIndex])?.start ?? -1
    });
  }
  
  const preGenElapsed = Date.now() - preGenStart;
  console.log(`[Subtitles] Pre-generated ${preGeneratedFrames.length} HTML frames in ${preGenElapsed}ms (${(preGenElapsed / preGeneratedFrames.length).toFixed(2)}ms/frame)`);
  
  let lastPhraseIndex = -1;
  let lastWordIndex = -1;
  let lastWordStartTime = -1;
  let lastFramePath = null;
  let framesRendered = 0;
  let framesCopied = 0;
  
  const progressInterval = Math.max(500, Math.floor(totalFrames / 20));
  
  console.log(`[Subtitles] Starting frame render loop: ${totalFrames} frames, ${phrases.length} phrases, motion: ${motionLevel}`);
  
  for (let frameIndex = 0; frameIndex < totalFrames; frameIndex++) {
    // PHASE 1: Chrome memory stats every 50 frames
    if (frameIndex % 50 === 0) {
      const mem = process.memoryUsage();
      frameTimings.chromeMemorySnapshots.push({
        frameIndex,
        heap_mb: Math.round(mem.heapUsed / 1024 / 1024),
        rss_mb: Math.round(mem.rss / 1024 / 1024),
        timestamp: Date.now() - startTime
      });
      
      console.log(JSON.stringify({
        event: 'frame_heartbeat',
        frame: frameIndex,
        total: totalFrames,
        heap_mb: Math.round(mem.heapUsed / 1024 / 1024),
        rss_mb: Math.round(mem.rss / 1024 / 1024),
        worker_id: WORKER_ID
      }));
    }
    
    const preGen = preGeneratedFrames[frameIndex];
    const time = preGen.time;
    const currentPhraseIndex = preGen.phraseIndex;
    const currentWordIndex = preGen.wordIndex;
    const currentWordStartTime = preGen.wordStartTime;
    
    const framePath = `${framesDir}/frame_${String(frameIndex).padStart(6, '0')}.png`;
    
    // Check if subtitle state changed
    const stateChanged = currentPhraseIndex !== lastPhraseIndex || currentWordIndex !== lastWordIndex;
    
    // Check if we're within the animation period for the current word
    const elapsedSinceWordStart = currentWordStartTime >= 0 ? time - currentWordStartTime : 999;
    const isAnimating = motionLevel !== 'static' && elapsedSinceWordStart >= 0 && elapsedSinceWordStart < animDurationSec;
    
    // Must render if: state changed, no previous frame, or currently animating
    const mustRender = stateChanged || !lastFramePath || isAnimating;
    
    if (mustRender) {
      const html = preGen.html; // Use pre-generated HTML
      
      try {
        // PHASE 1: Track per-frame timing
        const setContentStart = Date.now();
        await Promise.race([
          page.setContent(html, { waitUntil: 'domcontentloaded' }),
          new Promise((_, reject) => setTimeout(() => reject(new Error('setContent timeout after 10s')), 10000))
        ]);
        const setContentMs = Date.now() - setContentStart;
        
        const screenshotStart = Date.now();
        await Promise.race([
          page.screenshot({ path: framePath, omitBackground: true, type: 'png', scale: 'device' }),
          new Promise((_, reject) => setTimeout(() => reject(new Error('screenshot timeout after 10s')), 10000))
        ]);
        const screenshotMs = Date.now() - screenshotStart;
        
        // Track timings
        frameTimings.setContentTimes.push(setContentMs);
        frameTimings.screenshotTimes.push(screenshotMs);
        
        // Track slow frames (>100ms total)
        if (setContentMs + screenshotMs > 100) {
          frameTimings.slowFrames.push({
            frameIndex,
            setContentMs,
            screenshotMs,
            totalMs: setContentMs + screenshotMs
          });
        }
        
      } catch (frameError) {
        console.error(`[Subtitles] Frame ${frameIndex} failed: ${frameError.message}`);
        // Generate a blank/transparent frame on error to keep going
        const blankHtml = `<!DOCTYPE html><html><head><style>* { margin: 0; padding: 0; } body { width: ${targetWidth}px; height: ${targetHeight}px; background: transparent; }</style></head><body></body></html>`;
        await page.setContent(blankHtml, { waitUntil: 'domcontentloaded', timeout: 5000 }).catch(() => {});
        await page.screenshot({ path: framePath, omitBackground: true, type: 'png', timeout: 5000 }).catch(() => {
          // Last resort: copy previous frame if available
          if (lastFramePath) {
            fs.copyFile(lastFramePath, framePath).catch(() => {});
          }
        });
        
        // Track as slow frame
        frameTimings.slowFrames.push({
          frameIndex,
          setContentMs: 0,
          screenshotMs: 0,
          totalMs: 0,
          error: frameError.message
        });
      }
      
      lastFramePath = framePath;
      lastPhraseIndex = currentPhraseIndex;
      lastWordIndex = currentWordIndex;
      lastWordStartTime = currentWordStartTime;
      framesRendered++;
    } else {
      // Copy previous frame (animation complete, state unchanged - much faster)
      await fs.copyFile(lastFramePath, framePath);
      framesCopied++;
    }
    
    // Progress logging at intervals
    if ((frameIndex + 1) % progressInterval === 0 || frameIndex === totalFrames - 1) {
      const elapsed = Date.now() - startTime;
      const fps = (frameIndex + 1) / (elapsed / 1000);
      const remainingFrames = totalFrames - frameIndex - 1;
      const etaSeconds = remainingFrames / fps;
      console.log(`[Subtitles] Progress: ${frameIndex + 1}/${totalFrames} frames (${fps.toFixed(1)} fps, ETA: ${(etaSeconds / 60).toFixed(1)} min)`);
    }
  }
  
  const elapsed = Date.now() - startTime;
  const renderFps = totalFrames / (elapsed / 1000); // Render performance (NOT output framerate)
  
  // CRITICAL FIX: Calculate correct output FPS based on frame timestamps
  // The output FPS is: totalFrames / videoDuration
  // This is the rate at which FFmpeg should read the PNG sequence
  // It's NOT the render performance (how fast we generated frames)
  const outputFps = totalFrames / videoDuration;
  
  // PHASE 1: Calculate timing statistics
  const avgSetContent = frameTimings.setContentTimes.length > 0 
    ? frameTimings.setContentTimes.reduce((a, b) => a + b, 0) / frameTimings.setContentTimes.length 
    : 0;
  const avgScreenshot = frameTimings.screenshotTimes.length > 0 
    ? frameTimings.screenshotTimes.reduce((a, b) => a + b, 0) / frameTimings.screenshotTimes.length 
    : 0;
  
  const sortedSetContent = [...frameTimings.setContentTimes].sort((a, b) => a - b);
  const sortedScreenshot = [...frameTimings.screenshotTimes].sort((a, b) => a - b);
  const p95SetContent = sortedSetContent[Math.floor(sortedSetContent.length * 0.95)] || 0;
  const p95Screenshot = sortedScreenshot[Math.floor(sortedScreenshot.length * 0.95)] || 0;
  
  // PHASE 1: Emit detailed subtitle render timing telemetry
  emitLifecycleEvent('subtitle_render_timing', {
    correlation_id: context.outputId || 'unknown',
    correlation_type: 'render',
    output_id: context.outputId,
    project_id: context.projectId,
    total_frames: totalFrames,
    frames_rendered: framesRendered,
    frames_copied: framesCopied,
    frame_reduction_percent: ((framesCopied / totalFrames) * 100).toFixed(1),
    render_fps: parseFloat(renderFps.toFixed(2)), // Performance metric
    output_fps: parseFloat(outputFps.toFixed(2)), // CORRECT output framerate
    avg_set_content_ms: parseFloat(avgSetContent.toFixed(2)),
    avg_screenshot_ms: parseFloat(avgScreenshot.toFixed(2)),
    p95_set_content_ms: p95SetContent,
    p95_screenshot_ms: p95Screenshot,
    slow_frame_count: frameTimings.slowFrames.length,
    slow_frames_sample: frameTimings.slowFrames.slice(0, 5),
    chrome_memory_final: frameTimings.chromeMemorySnapshots[frameTimings.chromeMemorySnapshots.length - 1] || null,
    pre_gen_html_ms: preGenElapsed,
    duration_ms: elapsed,
    motion_level: motionLevel,
    transition_fps: TRANSITION_FPS,
    static_fps: STATIC_FPS,
    video_duration_sec: videoDuration,
    k_revision: process.env.K_REVISION || 'unknown',
    instance_age_ms: getInstanceAge(),
    was_warm_instance: isWarmInstance(),
  });
  
  await cloudLog('info', 'subtitle_render', 
    `Subtitle frames complete: ${framesRendered} rendered, ${framesCopied} copied (${((framesCopied / totalFrames) * 100).toFixed(0)}% reduction) in ${(elapsed / 1000 / 60).toFixed(1)} min. Render: ${renderFps.toFixed(1)} fps, Output: ${outputFps.toFixed(1)} fps. Slow frames: ${frameTimings.slowFrames.length}`, 
    { totalFrames, framesRendered, framesCopied, duration_ms: elapsed, renderFps, outputFps, p95SetContent, p95Screenshot, slowFrameCount: frameTimings.slowFrames.length }
  , context);
  
  // CRITICAL: Return outputFps (totalFrames/duration) for FFmpeg, NOT renderFps (performance)
  return { totalFrames, framesRendered, framesCopied, outputFps, renderFps };
}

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
validateFFmpegOrDie('Compositor');

// ============================================================
// MAIN COMPOSITOR ENDPOINT
// ============================================================

// Start server immediately for health checks
const server = app.listen(PORT, () => {
  console.log(`[Compositor] Server listening on port ${PORT}`);
});

app.get('/health', (req, res) => {
  res.json({ 
    status: 'healthy', 
    worker: WORKER_ID,
    version: '3.5-hybrid-fps',
    gitSha: process.env.GIT_SHA || 'unknown',
    revision: process.env.K_REVISION || 'unknown',
    ffmpegPath: FFMPEG_PATH,
    ffmpegVersionLine: FFMPEG_VERSION_LINE,
    playwrightAvailable: !!playwrightModule,
    instanceAge: getInstanceAge(),
    isWarm: isWarmInstance(),
    compositionCount: compositionCount,
    compositionTimeouts: {
      short_videos_under_1min_ms: COMPOSITION_TIMEOUT_SHORT_MS,
      medium_videos_1_to_10min_ms: COMPOSITION_TIMEOUT_MEDIUM_MS,
      long_videos_over_10min_ms: COMPOSITION_TIMEOUT_LONG_MS
    },
    safeMode: {
      maxParallelSegments: MAX_PARALLEL_SEGMENTS,
      watchdogTimeoutMs: STAGE3_WATCHDOG_TIMEOUT_MS,
      ffprobeCliTimeoutMs: FFPROBE_CLI_TIMEOUT_BASE_MS,
      ffmpegFlags: ['-threads 1', '-nostdin', '-hide_banner']
    },
    optimizations: [
      'parallel_tts_downloads',
      'sequential_segments_safe', 
      'ultrafast_intermediates',
      'stream_copy_concat',
      'png_direct_overlay',
      'hybrid_fps_subtitle', // 30fps transitions, 15fps static
      'batch_html_pregeneration',
      'per_frame_timing_telemetry',
      'smart_frame_skip',
      'stage3_watchdog',
      'ffprobe_cli_spawn',
      'noaudio_fallback',
      'composition_timeout',
      'critical_logging'
    ]
  });
});

// ============================================================
// WARMUP ENDPOINT - Proactive instance warming
// Called by Cloud Scheduler to keep instances warm during business hours
// ============================================================
app.post('/warmup', async (req, res) => {
  const warmupId = uuidv4().substring(0, 8);
  const warmupStartTime = Date.now();
  
  console.log(`[Warmup] Starting warmup ${warmupId}...`);
  
  // If we're already processing a composition, skip warmup
  if (activeComposition) {
    console.log(`[Warmup] Skipping - already processing ${activeComposition}`);
    return res.json({ 
      success: true, 
      skipped: true, 
      reason: 'busy',
      activeComposition,
      warmupId 
    });
  }
  
  let browser = null;
  try {
    if (!playwrightModule) {
      throw new Error('Playwright not available');
    }
    
    const { chromium } = playwrightModule;
    
    // Launch browser to warm up Chrome
    browser = await chromium.launch({
      args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'],
    });
    
    const context = await browser.newContext({
      viewport: { width: 1080, height: 1920 },
    });
    
    const page = await context.newPage();
    
    // Render a test frame
    const testHtml = `<!DOCTYPE html><html><head><style>* { margin: 0; padding: 0; } body { background: transparent; display: flex; align-items: center; justify-content: center; height: 100vh; } h1 { color: white; font-size: 72px; font-family: sans-serif; text-shadow: 2px 2px 4px rgba(0,0,0,0.5); }</style></head><body><h1>Warmup ${warmupId}</h1></body></html>`;
    await page.setContent(testHtml, { waitUntil: 'domcontentloaded' });
    await page.screenshot({ path: '/tmp/warmup.png', omitBackground: true });
    
    await browser.close();
    browser = null;
    
    const elapsed = Date.now() - warmupStartTime;
    console.log(`[Warmup] Complete in ${elapsed}ms`);
    
    // Emit warmup telemetry
    emitLifecycleEvent('compositor_warmup', {
      warmup_id: warmupId,
      duration_ms: elapsed,
      success: true,
      k_revision: process.env.K_REVISION || 'unknown',
      worker_id: WORKER_ID,
      instance_age_ms: getInstanceAge(),
      was_already_warm: isWarmInstance(),
    });
    
    // Mark instance as warm (if not already)
    if (!firstCompositionTime) {
      firstCompositionTime = Date.now();
    }
    
    res.json({ 
      success: true, 
      warmupId, 
      durationMs: elapsed,
      instanceAgeMs: getInstanceAge(),
      wasAlreadyWarm: isWarmInstance()
    });
    
  } catch (error) {
    console.error(`[Warmup] Failed: ${error.message}`);
    
    if (browser) {
      try { await browser.close(); } catch (e) { /* ignore */ }
    }
    
    emitLifecycleEvent('compositor_warmup', {
      warmup_id: warmupId,
      duration_ms: Date.now() - warmupStartTime,
      success: false,
      error: error.message,
      k_revision: process.env.K_REVISION || 'unknown',
      worker_id: WORKER_ID,
    });
    
    res.status(500).json({ 
      success: false, 
      error: error.message, 
      warmupId 
    });
  }
});

app.post('/compose', async (req, res) => {
  const requestId = uuidv4().substring(0, 8);
  const startTime = Date.now();
  
  const { outputId, userId, projectId, editPlanId, clips, timelineSegments, subtitleSettings, targetWidth = 1080, targetHeight = 1920, targetFps = 30 } = req.body;
  
  const context = { projectId };
  
  criticalLog('compose_request_received', `Request received for output ${outputId}`, {
    request_id: requestId,
    output_id: outputId,
    clip_count: clips?.length || 0,
    segment_count: timelineSegments?.length || 0,
    active_composition: activeComposition
  });
  
  // ============================================================
  // CONCURRENCY GUARD - Immediate 503 for Cloud Run proper routing
  // 
  // With --concurrency=1, Cloud Run handles request routing automatically.
  // Returning 503 immediately allows Cloud Run to route to another instance
  // or spin up a new one. Holding requests here defeats Cloud Run's auto-scaling.
  // ============================================================
  if (activeComposition) {
    console.log(`[CONCURRENCY GUARD] Request ${requestId} for ${outputId} - busy with ${activeComposition}, returning 503 immediately`);
    await cloudLog('warn', 'concurrency_guard_reject', `Instance busy - returning 503 for Cloud Run routing`, {
      requestId,
      rejectedOutputId: outputId,
      activeComposition
    }, context);
    
    return res.status(503).json({ 
      error: 'Instance busy', 
      message: 'This instance is already processing a composition. Cloud Run will route to another instance.',
      currentlyProcessing: activeComposition,
      retryAfter: 30
    });
  }
  
  // PHASE 1: Track instance state for cold start detection
  const instanceWasWarm = isWarmInstance();
  const instanceAgeMs = getInstanceAge();
  if (!firstCompositionTime) {
    firstCompositionTime = Date.now();
  }
  compositionCount++;
  
  // Emit instance state telemetry for warm instance analysis
  emitLifecycleEvent('composition_instance_state', {
    correlation_id: outputId,
    correlation_type: 'render',
    output_id: outputId,
    project_id: projectId,
    instance_age_ms: instanceAgeMs,
    was_warm: instanceWasWarm,
    composition_count: compositionCount,
    k_revision: process.env.K_REVISION || 'unknown',
    worker_id: WORKER_ID,
  });
  
  await cloudLog('info', 'compose_start', `========== OPTIMIZED COMPOSITION v3.5 ${requestId} (${instanceWasWarm ? 'WARM' : 'COLD'} instance, age=${Math.round(instanceAgeMs/1000)}s) ==========`, {
    requestId, outputId, clipCount: clips?.length || 0, segmentCount: timelineSegments?.length || 0,
    instanceWasWarm, instanceAgeMs, compositionCount,
    optimizations: 'hybrid_fps, batch_html, parallel_tts+downloads, noaudio_fallback, composition_timeout, critical_logging'
  }, context);
  
  if (!outputId || !clips || !timelineSegments) {
    await cloudLog('error', 'compose_validation', 'Missing required fields', { outputId, hasClips: !!clips, hasSegments: !!timelineSegments }, context);
    return res.status(400).json({ error: 'Missing required fields: outputId, clips, timelineSegments' });
  }

  // Check idempotency
  if (supabase) {
    const { data: existingOutput } = await supabase
      .from('outputs')
      .select('status')
      .eq('id', outputId)
      .single();
    
    if (existingOutput && ['ready', 'failed'].includes(existingOutput.status)) {
      await cloudLog('info', 'compose_skip', `Output ${outputId} already in terminal state: ${existingOutput.status}`, { outputId, status: existingOutput.status }, context);
      return res.json({ success: true, outputId, status: existingOutput.status, message: 'Already processed' });
    }
  }

  // SET CONCURRENCY GUARD - Mark this instance as busy
  activeComposition = outputId;
  console.log(`[CONCURRENCY GUARD] Set active composition: ${outputId}`);

  // Respond immediately
  res.json({ success: true, requestId, outputId, message: 'Optimized composition v3.5 started', instanceWasWarm });

  // Process in background with composition-level timeout
  processComposition(requestId, {
    outputId, userId, projectId, editPlanId, clips, timelineSegments, 
    subtitleSettings: { ...DEFAULT_SETTINGS, ...subtitleSettings },
    targetWidth, targetHeight, targetFps
  }).catch(async (err) => {
    criticalLog('compose_background_error', `Background composition error: ${err.message}`, {
      request_id: requestId,
      output_id: outputId,
      error: err.message
    });
    await cloudLog('error', 'compose_background', `Background composition failed: ${err.message}`, { requestId, error: err.message, stack: err.stack }, context);
  });
});

// ============================================================
// /composeTask - SYNCHRONOUS endpoint for Cloud Tasks
// 
// Unlike /compose which returns immediately and processes in background,
// this endpoint runs synchronously and returns only when complete.
// Designed for Cloud Tasks with automatic retries.
// 
// Response codes:
// - 200: Success, already complete, already rendering, cancelled, or permanent failure
// - 5xx: Transient failure that should be retried
// ============================================================

// Cloud Tasks has a 30-minute deadline - we enforce 25 min safety limit
const CLOUD_TASKS_DEADLINE_MINUTES = 25;

/**
 * Calculate estimated render duration based on timeline segments and clip sizes
 * Returns estimated minutes for the render to complete
 */
function calculateEstimatedRenderDuration(timelineSegments, clips) {
  let totalDurationSeconds = 0;
  
  // Sum up segment durations
  for (const seg of timelineSegments) {
    if (seg.duration) {
      totalDurationSeconds += seg.duration;
    } else if (seg.end_time !== undefined && seg.start_time !== undefined) {
      totalDurationSeconds += (seg.end_time - seg.start_time);
    } else if (seg.use_from_clip_end !== undefined && seg.use_from_clip_start !== undefined) {
      totalDurationSeconds += (seg.use_from_clip_end - seg.use_from_clip_start);
    }
  }
  
  // Calculate total file size
  let totalFileSizeBytes = 0;
  for (const clip of clips) {
    totalFileSizeBytes += clip.file_size_bytes || 0;
  }
  const totalFileSizeGB = totalFileSizeBytes / (1024 * 1024 * 1024);
  
  // Estimation formula:
  // - Base: 2 minutes per minute of video (download + process + encode)
  // - Size factor: +1 minute per GB of source files
  // - Overhead: +3 minutes for TTS, upload, subtitle rendering
  const videoDurationMinutes = totalDurationSeconds / 60;
  const estimatedMinutes = (videoDurationMinutes * 2) + (totalFileSizeGB * 1) + 3;
  
  return Math.ceil(estimatedMinutes);
}

app.post('/composeTask', async (req, res) => {
  const requestId = uuidv4().substring(0, 8);
  const startTime = Date.now();
  
  const { outputId, userId, projectId, editPlanId, clips, timelineSegments, subtitleSettings, targetWidth = 1080, targetHeight = 1920, targetFps = 30 } = req.body;
  
  const context = { projectId };
  
  criticalLog('compose_task_received', `Cloud Tasks request received for output ${outputId}`, {
    request_id: requestId,
    output_id: outputId,
    clip_count: clips?.length || 0,
    segment_count: timelineSegments?.length || 0
  });
  
  // Validate required fields
  if (!outputId || !clips || !timelineSegments) {
    await cloudLog('error', 'compose_task_validation', 'Missing required fields', { outputId, hasClips: !!clips, hasSegments: !!timelineSegments }, context);
    return res.status(400).json({ error: 'Missing required fields: outputId, clips, timelineSegments' });
  }
  
  // ============================================================
  // STALE-SAFE IDEMPOTENCY CHECK
  // - Terminal states (ready, cancelled) → 200 (don't retry)
  // - Rendering with FRESH heartbeat → 200 (another instance active)
  // - Rendering with STALE/NULL heartbeat → RESET + 503 (Cloud Tasks retry)
  // ============================================================
  if (supabase) {
    const { data: existingOutput, error: fetchError } = await supabase
      .from('outputs')
      .select('status, rendered_url, compositor_heartbeat_at, updated_at')
      .eq('id', outputId)
      .single();
    
    if (fetchError) {
      console.error(`[composeTask] Failed to fetch output ${outputId}: ${fetchError.message}`);
      // Continue anyway - we'll try to process
    }
    
    if (existingOutput) {
      const nowMs = Date.now();
      const heartbeatAt = existingOutput.compositor_heartbeat_at 
        ? new Date(existingOutput.compositor_heartbeat_at).getTime() 
        : null;
      const isFreshHeartbeat = heartbeatAt && (nowMs - heartbeatAt < HEARTBEAT_STALE_MS);
      const isStaleOrNullHeartbeat = !heartbeatAt || (nowMs - heartbeatAt >= HEARTBEAT_STALE_MS);
      
      // 1. Already complete → 200 (terminal success)
      if (existingOutput.status === 'ready' && existingOutput.rendered_url) {
        criticalLog('compose_task_skip_ready', `Output ${outputId} already ready`, { output_id: outputId });
        return res.status(200).json({ 
          success: true, 
          outputId, 
          already: 'ready',
          message: 'Output already rendered' 
        });
      }
      
      // 2. Cancelled by user → 200 (terminal, never reset)
      if (existingOutput.status === 'cancelled') {
        criticalLog('compose_task_skip_cancelled', `Output ${outputId} was cancelled`, { output_id: outputId });
        return res.status(200).json({ 
          success: true, 
          outputId, 
          already: 'cancelled',
          message: 'Output was cancelled by user' 
        });
      }
      
      // 3. Rendering with FRESH heartbeat → 200 (another instance is actively processing)
      if (existingOutput.status === 'rendering' && isFreshHeartbeat) {
        criticalLog('compose_task_skip_fresh', `Output ${outputId} rendering with fresh heartbeat`, { 
          output_id: outputId,
          heartbeat_age_ms: nowMs - heartbeatAt
        });
        return res.status(200).json({ 
          success: true, 
          outputId, 
          already: 'rendering_fresh',
          message: 'Output actively being rendered by another instance' 
        });
      }
      
      // 4. Rendering with STALE/NULL heartbeat → STALE RESET + 503 (Cloud Tasks will retry)
      if (existingOutput.status === 'rendering' && isStaleOrNullHeartbeat) {
        const heartbeatAgeMs = heartbeatAt ? (nowMs - heartbeatAt) : null;
        criticalLog('compose_task_stale_reset', `Output ${outputId} has stale/null heartbeat, resetting for retry`, { 
          output_id: outputId,
          heartbeat_at: existingOutput.compositor_heartbeat_at,
          heartbeat_age_ms: heartbeatAgeMs
        });
        
        // Reset outputs table
        const { error: outputResetError } = await supabase
          .from('outputs')
          .update({ 
            status: 'pending',
            compositor_heartbeat_at: null,
            error_message: null,
            updated_at: new Date().toISOString()
          })
          .eq('id', outputId);
        
        if (outputResetError) {
          console.error(`[composeTask] Failed to reset output ${outputId}: ${outputResetError.message}`);
        }
        
        // Reset render_queue with 30s throttle to prevent rapid thrash
        const retryAt = new Date(Date.now() + 30 * 1000).toISOString();
        const { error: queueResetError } = await supabase
          .from('render_queue')
          .update({
            status: 'pending',
            claimed_at: null,
            started_at: null,
            next_retry_at: retryAt,
            last_error: 'stale render reset'
          })
          .eq('output_id', outputId);
        
        if (queueResetError) {
          console.error(`[composeTask] Failed to reset render_queue for output ${outputId}: ${queueResetError.message}`);
        }
        
        // Return 503 so Cloud Tasks will retry after backoff
        return res.status(503).json({ 
          retry: true,
          reason: 'stale_render_reset',
          outputId,
          heartbeatAgeMs,
          nextRetryAt: retryAt,
          message: 'Reset stale render - Cloud Tasks will retry'
        });
      }
    }
  }
  
  // ============================================================
  // DEADLINE GUARD - Reject jobs that would exceed Cloud Tasks timeout
  // Mark as permanent failure (200 response) to prevent infinite retries
  // ============================================================
  const estimatedDuration = calculateEstimatedRenderDuration(timelineSegments, clips);
  
  if (estimatedDuration > CLOUD_TASKS_DEADLINE_MINUTES) {
    const errorMessage = `Exceeds Cloud Tasks deadline: estimated ${estimatedDuration} minutes > ${CLOUD_TASKS_DEADLINE_MINUTES} minute limit. Job too large for Cloud Tasks.`;
    
    criticalLog('compose_task_deadline_exceeded', errorMessage, {
      output_id: outputId,
      request_id: requestId,
      estimated_minutes: estimatedDuration,
      deadline_minutes: CLOUD_TASKS_DEADLINE_MINUTES
    });
    
    // Mark BOTH output AND render_queue as failed via updateOutputStatus
    // updateOutputStatus calls updateRenderQueueStatus internally
    await updateOutputStatus(outputId, 'failed', { error_message: errorMessage });
    await flushLogs();
    
    // Return 200 to Cloud Tasks - this is a permanent failure, don't retry
    return res.status(200).json({ 
      success: false, 
      outputId, 
      permanentFailure: true,
      error: errorMessage,
      estimatedMinutes: estimatedDuration,
      deadlineMinutes: CLOUD_TASKS_DEADLINE_MINUTES
    });
  }
  
  // ============================================================
  // CLAIM WORK: Set status to 'rendering' + immediate heartbeat
  // Only do this after all skip/validation checks pass
  // This ensures we have a valid heartbeat from the start
  // ============================================================
  const nowIso = new Date().toISOString();
  let claimSucceeded = false;
  
  if (supabase) {
    // Claim outputs - set to rendering with immediate heartbeat
    const { error: claimError } = await supabase
      .from('outputs')
      .update({
        status: 'rendering',
        compositor_heartbeat_at: nowIso,
        error_message: null,
        updated_at: nowIso
      })
      .eq('id', outputId);
    
    if (claimError) {
      console.error(`[composeTask] Failed to claim output ${outputId}: ${claimError.message}`);
      // Return 500 to retry
      return res.status(500).json({ success: false, outputId, error: 'Failed to claim output' });
    }
    
    // Also set render_queue to 'processing' to reflect real execution state
    const { error: queueClaimError } = await supabase
      .from('render_queue')
      .update({
        status: 'processing',
        started_at: nowIso
      })
      .eq('output_id', outputId);
    
    if (queueClaimError) {
      console.error(`[composeTask] Failed to update render_queue for ${outputId}: ${queueClaimError.message}`);
      // Log but don't fail - outputs is the source of truth
    }
    
    claimSucceeded = true;
    criticalLog('compose_task_claimed', `Claimed output ${outputId} and set initial heartbeat`, {
      output_id: outputId,
      request_id: requestId
    });
    
    // LIFECYCLE TELEMETRY: Emit non-terminal 'started' event
    emitLifecycleEvent('render.started', {
      correlation_id: outputId,
      correlation_type: 'render',
      project_id: projectId,
      output_id: outputId,
      edit_plan_id: editPlanId,
      user_id: userId,
      stage: 'composition',
      clip_count: clips?.length || 0,
      segment_count: timelineSegments?.length || 0,
    });
  }
  
  await cloudLog('info', 'compose_task_start', `Starting synchronous composition for ${outputId}`, {
    requestId, 
    outputId, 
    clipCount: clips?.length || 0, 
    segmentCount: timelineSegments?.length || 0,
    estimatedMinutes: estimatedDuration
  }, context);
  
  // ============================================================
  // SYNCHRONOUS PROCESSING WITH EARLY FAILURE GUARD
  // If anything throws before heartbeat interval starts, reset to pending
  // This prevents "rendering + null heartbeat" deadlocks
  // ============================================================
  try {
    await processComposition(requestId, {
      outputId, userId, projectId, editPlanId, clips, timelineSegments,
      subtitleSettings: { ...DEFAULT_SETTINGS, ...subtitleSettings },
      targetWidth, targetHeight, targetFps
    });
    
    const elapsedMs = Date.now() - startTime;
    criticalLog('compose_task_success', `Cloud Tasks composition completed for ${outputId}`, {
      output_id: outputId,
      request_id: requestId,
      elapsed_ms: elapsedMs
    });
    
    await flushLogs();
    
    return res.status(200).json({ 
      success: true, 
      outputId, 
      requestId,
      elapsedMs,
      message: 'Composition completed successfully' 
    });
    
  } catch (err) {
    const elapsedMs = Date.now() - startTime;
    const errorMessage = err.message || 'Unknown error';
    
    criticalLog('compose_task_fail', `Cloud Tasks composition failed for ${outputId}: ${errorMessage}`, {
      output_id: outputId,
      request_id: requestId,
      elapsed_ms: elapsedMs,
      error: errorMessage
    });
    
    // ============================================================
    // EARLY FAILURE GUARD: Reset to pending if we claimed but crashed early
    // This prevents "rendering + null/stale heartbeat" deadlocks
    // ============================================================
    if (claimSucceeded && supabase) {
      try {
        // Reset outputs to pending
        const { error: outputResetError } = await supabase
          .from('outputs')
          .update({
            status: 'pending',
            compositor_heartbeat_at: null,
            error_message: `Early failure: ${errorMessage}`,
            updated_at: new Date().toISOString()
          })
          .eq('id', outputId);
        
        if (outputResetError) {
          console.error(`[composeTask] CRITICAL: Failed to reset output ${outputId} after early failure: ${outputResetError.message}`);
        }
        
        // Reset render_queue with all fields cleared (including claimed_at and next_retry_at)
        const { error: queueResetError } = await supabase
          .from('render_queue')
          .update({
            status: 'pending',
            started_at: null,
            claimed_at: null,
            next_retry_at: null,
            last_error: `Early failure: ${errorMessage}`
          })
          .eq('output_id', outputId);
        
        if (queueResetError) {
          console.error(`[composeTask] CRITICAL: Failed to reset render_queue for ${outputId} after early failure: ${queueResetError.message}`);
        }
        
        console.log(`[composeTask] Reset output ${outputId} to pending after early failure`);
      } catch (resetErr) {
        console.error(`[composeTask] CRITICAL: Failed to reset output ${outputId} after failure: ${resetErr.message}`);
      }
    }
    
    await flushLogs();
    
    // Return 500 to trigger Cloud Tasks retry
    return res.status(500).json({ 
      success: false, 
      outputId,
      requestId,
      elapsedMs,
      error: errorMessage 
    });
  }
});

async function processComposition(requestId, config) {
  const { outputId, userId, projectId, editPlanId, clips, timelineSegments, subtitleSettings, targetWidth, targetHeight, targetFps } = config;
  const startTime = Date.now();
  const context = { projectId };
  
  const workDir = `/tmp/compose_${requestId}`;
  const clipsDir = `${workDir}/clips`;
  const framesDir = `${workDir}/frames`;
  
  // Track current stage for defensive logging
  let currentStage = 'init';
  
  // ============================================================
  // BACKGROUND HEARTBEAT INTERVAL - Sends heartbeat every 30 seconds
  // This ensures the Reaper can detect stuck jobs quickly, even during
  // long-running operations like subtitle rendering that can take 10+ minutes
  // ============================================================
  const HEARTBEAT_INTERVAL_MS = 30 * 1000; // 30 seconds
  let lastHeartbeatTime = Date.now();
  let heartbeatCount = 0;
  
  const heartbeatInterval = setInterval(async () => {
    heartbeatCount++;
    const elapsed = Date.now() - startTime;
    const mem = process.memoryUsage();
    
    console.log(JSON.stringify({
      event: 'background_heartbeat',
      output_id: outputId,
      request_id: requestId,
      heartbeat_num: heartbeatCount,
      elapsed_ms: elapsed,
      current_stage: currentStage,
      heap_mb: Math.round(mem.heapUsed / 1024 / 1024),
      rss_mb: Math.round(mem.rss / 1024 / 1024),
      worker_id: WORKER_ID
    }));
    
    try {
      await updateOutputHeartbeat(outputId);
      lastHeartbeatTime = Date.now();
    } catch (hbErr) {
      console.error(`[Background Heartbeat] Failed for ${outputId}: ${hbErr.message}`);
      // Don't throw - heartbeat failures should not crash the composition
    }
  }, HEARTBEAT_INTERVAL_MS);
  
  // Helper function to clean up the heartbeat interval
  const stopHeartbeat = () => {
    if (heartbeatInterval) {
      clearInterval(heartbeatInterval);
      console.log(`[Compositor] Stopped background heartbeat after ${heartbeatCount} beats`);
    }
  };
  
  // ============================================================
  // DYNAMIC COMPOSITION TIMEOUT based on estimated video duration
  // Use timeline segments to estimate total duration upfront
  // ============================================================
  let estimatedDurationSeconds = 0;
  for (const segment of timelineSegments) {
    if (segment.duration) {
      estimatedDurationSeconds += segment.duration;
    } else if (segment.end_time && segment.start_time) {
      estimatedDurationSeconds += (segment.end_time - segment.start_time);
    }
  }
  // Add buffer for processing overhead
  estimatedDurationSeconds = Math.max(estimatedDurationSeconds, 30); // Minimum 30s estimate
  
  const dynamicTimeoutMs = getCompositionTimeout(estimatedDurationSeconds);
  console.log(`[Compositor] Dynamic timeout: ${dynamicTimeoutMs / 60000} minutes for estimated ${estimatedDurationSeconds}s video`);
  
  let compositionTimeoutTriggered = false;
  const compositionTimeout = setTimeout(async () => {
    compositionTimeoutTriggered = true;
    stopHeartbeat(); // Stop heartbeat on timeout
    const elapsed = Date.now() - startTime;
    const errorMsg = `COMPOSITION TIMEOUT: exceeded ${dynamicTimeoutMs}ms limit (elapsed=${elapsed}ms, stage=${currentStage}, estimated_duration=${estimatedDurationSeconds}s)`;
    
    criticalLog('composition_timeout', errorMsg, {
      output_id: outputId,
      request_id: requestId,
      elapsed_ms: elapsed,
      max_ms: dynamicTimeoutMs,
      estimated_duration_s: estimatedDurationSeconds,
      stage: currentStage
    });
    
    await markFailed(outputId, errorMsg, context);
    
    // RELEASE CONCURRENCY GUARD before exit
    console.log(`[CONCURRENCY GUARD] Releasing active composition: ${outputId} (timeout)`);
    activeComposition = null;
    
    // Force exit after marking failed - this will restart the instance
    console.error(`[FATAL] ${errorMsg} - forcing process exit`);
    process.exit(1);
  }, dynamicTimeoutMs);
  
  // ============================================================
  // STRUCTURED TIMING ACCUMULATOR
  // ============================================================
  const timings = {
    output_id: outputId,
    request_id: requestId,
    tts_ms: 0,
    download_ms_per_clip: {},
    download_total_ms: 0,
    stage_1_2_parallel_ms: 0,
    stage_3_total_ms: 0,
    per_segment_ms: [],
    concat_ms: 0,
    stage_4_subtitles_ms: 0,
    subtitle_frames_rendered: 0,
    subtitle_frames_copied: 0,
    subtitle_total_frames: 0,
    stage_5_composite_ms: 0,
    stage_6_upload_ms: 0,
    total_ms: 0
  };
  
  try {
    criticalLog('composition_start', `Starting composition for ${outputId}`, {
      output_id: outputId,
      request_id: requestId,
      clip_count: clips.length,
      segment_count: timelineSegments.length,
      max_timeout_ms: dynamicTimeoutMs,
      estimated_duration_s: estimatedDurationSeconds
    });
    
    await fs.mkdir(workDir, { recursive: true });
    await fs.mkdir(clipsDir, { recursive: true });
    await fs.mkdir(framesDir, { recursive: true });

    const clipPaths = {};
    const clipInfoMap = {};  // Map of clip_id -> { gcsUri, noaudioPath, noaudioGcsUri }
    let voiceoverPath, voiceoverDuration, wordTimings;
    let baseVideoPath, baseVideoDuration;
    let browser = null;
    let subtitleActualFps = SUBTITLE_FPS; // Default, will be set by generateSubtitleFrames
    
    // ============================================================
    // STAGE 1+2: PARALLEL TTS Generation + Clip Downloads
    // This is the key optimization - don't wait for TTS before downloading
    // ============================================================
    currentStage = 'stage_1_2_parallel';
    try {
      criticalLog('stage_1_2_start', 'Starting Stage 1+2: Parallel TTS + Downloads', {
        output_id: outputId,
        request_id: requestId
      });
      
      console.log(JSON.stringify({
        event: 'stage_progress',
        output_id: outputId,
        request_id: requestId,
        stage: 'stage_1_2_parallel',
        status: 'start'
      }));
      
      // Note: status already set to 'rendering' in /composeTask claim block
      await cloudLog('info', 'stage_1_2', 'Stage 1+2: PARALLEL TTS generation + clip downloads...', { requestId }, context);
      await flushLogs();
      
      // Prepare TTS text
      const allSpokenText = timelineSegments
        .filter(seg => seg.script?.spoken_text)
        .map(seg => seg.script.spoken_text.trim())
        .join(' ');
      
      if (!allSpokenText) {
        throw new Error('No spoken text found in timeline segments');
      }
      
      // Prepare download list (main clips + noaudio fallbacks)
      const downloads = [];
      for (const clip of clips) {
        // Main clip
        downloads.push({
          id: clip.id,
          gcsUri: clip.gcs_uri,
          localPath: `${clipsDir}/${clip.id}.mp4`,
          isNoaudio: false
        });
        
        // Noaudio fallback (if available and successful)
        if (clip.gcs_uri_noaudio && clip.noaudio_status === 'success') {
          downloads.push({
            id: `${clip.id}_noaudio`,
            gcsUri: clip.gcs_uri_noaudio,
            localPath: `${clipsDir}/${clip.id}_noaudio.mp4`,
            isNoaudio: true,
            originalClipId: clip.id
          });
        }
      }
      
      await cloudLog('info', 'stage_1_2_downloads', `Downloading ${downloads.length} files (${clips.length} main + ${downloads.length - clips.length} noaudio fallbacks)`, {}, context);
      
      // Run TTS and downloads in parallel (with integrity checking)
      const parallelStartTime = Date.now();
      const [ttsResult, downloadResult] = await Promise.all([
        synthesizeVoiceover(allSpokenText, `${projectId}_${outputId}`, context),
        downloadFilesParallel(downloads, MAX_PARALLEL_DOWNLOADS, context, outputId, requestId)
      ]);
      timings.stage_1_2_parallel_ms = Date.now() - parallelStartTime;
      
      // Process TTS result
      if (!ttsResult.audioBuffer || ttsResult.audioBuffer.length === 0) {
        throw new Error('TTS returned empty audio');
      }
      
      voiceoverPath = `${workDir}/voiceover.mp3`;
      await fs.writeFile(voiceoverPath, ttsResult.audioBuffer);
      wordTimings = ttsResult.wordTimings;
      voiceoverDuration = await getVideoDuration(voiceoverPath);
      
      // Build clip paths map and clipInfoMap with noaudio fallback info
      for (const clip of clips) {
        clipPaths[clip.id] = `${clipsDir}/${clip.id}.mp4`;
        clipInfoMap[clip.id] = {
          gcsUri: clip.gcs_uri,
          noaudioPath: (clip.gcs_uri_noaudio && clip.noaudio_status === 'success') 
            ? `${clipsDir}/${clip.id}_noaudio.mp4` 
            : null,
          noaudioGcsUri: (clip.gcs_uri_noaudio && clip.noaudio_status === 'success')
            ? clip.gcs_uri_noaudio
            : null
        };
      }
      
      criticalLog('stage_1_2_complete', `Stage 1+2 complete in ${timings.stage_1_2_parallel_ms}ms`, {
        output_id: outputId,
        request_id: requestId,
        duration_ms: timings.stage_1_2_parallel_ms
      });
      
      console.log(JSON.stringify({
        event: 'stage_progress',
        output_id: outputId,
        request_id: requestId,
        stage: 'stage_1_2_parallel',
        status: 'complete',
        duration_ms: timings.stage_1_2_parallel_ms
      }));
      
      await cloudLog('info', 'stage_1_2_complete', `TTS + Downloads complete in ${timings.stage_1_2_parallel_ms}ms`, { 
        duration_ms: timings.stage_1_2_parallel_ms, 
        voiceoverDuration: voiceoverDuration.toFixed(2),
        wordCount: wordTimings.length,
        clipCount: clips.length,
        noaudioCount: Object.values(clipInfoMap).filter(c => c.noaudioPath).length
      }, context);
      
      // ============================================================
      // CALCULATE SEGMENT-WORD BOUNDARIES FOR PER-SEGMENT SYNC
      // This maps TTS word timings back to their source segments
      // ============================================================
      const segmentBoundaries = calculateSegmentWordBoundaries(timelineSegments, wordTimings);
      
      // Log sync quality analysis for telemetry
      const { stats: syncStats, syncGrade } = logSyncQualityAnalysis(
        segmentBoundaries, 
        outputId, 
        requestId, 
        voiceoverDuration, 
        0 // baseVideoDuration not known yet, will be calculated after Stage 3
      );
      
      // Store segmentBoundaries and syncGrade for later stages
      config.segmentBoundaries = segmentBoundaries;
      config.syncGrade = syncGrade;
      
      await cloudLog('info', 'segment_sync_calculated', `Per-segment sync boundaries calculated: grade=${syncGrade}, segments=${segmentBoundaries.length}`, {
        sync_grade: syncGrade,
        total_segments: segmentBoundaries.length,
        segments_with_adjustment: segmentBoundaries.filter(s => Math.abs(s.speedAdjustment - 1.0) > 0.01).length,
        max_drift: syncStats.max_drift_seconds
      }, context);
      
    } catch (stageError) {
      await cloudLog('error', 'stage_1_2_failed', `STAGE 1+2 FAILED: ${stageError.message}`, { error: stageError.message, stack: stageError.stack?.substring(0, 500) }, context);
      throw stageError;
    }

    // === CANCELLATION CHECKPOINT: Before Stage 3 ===
    if (await isOutputCancelled(outputId)) {
      criticalLog('cancellation_detected', 'Output cancelled by user before Stage 3', { output_id: outputId, stage: 'pre_stage_3' });
      await cloudLog('info', 'cancellation', 'Composition cancelled by user before Stage 3', { outputId }, context);
      try { await fs.rm(workDir, { recursive: true, force: true }); } catch (e) { /* ignore cleanup errors */ }
      clearTimeout(compositionTimeout);
      stopHeartbeat();
      activeComposition = null;
      await flushLogs();
      return; // Exit early - status already 'cancelled' in DB
    }

    // ============================================================
    // STAGE 3: Process Segments (PARALLEL with 4x concurrency)
    // ============================================================
    currentStage = 'stage_3_segments';
    await flushLogs(); // Flush before potentially long-running stage
    await updateOutputHeartbeat(outputId); // Signal still alive
    try {
      criticalLog('stage_3_start', 'Starting Stage 3: Segment Processing', {
        output_id: outputId,
        request_id: requestId,
        segment_count: timelineSegments.length
      });
      
      console.log(JSON.stringify({
        event: 'stage_progress',
        output_id: outputId,
        request_id: requestId,
        stage: 'stage_3_segments',
        status: 'start'
      }));
      
      await cloudLog('info', 'stage_3', `Stage 3: Processing ${timelineSegments.length} segments (max ${MAX_PARALLEL_SEGMENTS} parallel) with per-segment sync...`, { segmentCount: timelineSegments.length }, context);
      await flushLogs(); // Ensure this log is persisted before processing
      
      // Get segment boundaries for per-segment sync (calculated in Stage 1+2)
      const segmentBoundaries = config.segmentBoundaries || null;
      
      const segmentResult = await processSegmentsParallel(
        timelineSegments, clipPaths, clipInfoMap, workDir, targetWidth, targetHeight, targetFps, context, outputId, requestId, segmentBoundaries
      );
      
      // Update timing with segment results
      timings.stage_3_total_ms = segmentResult.stage3TotalMs;
      timings.per_segment_ms = segmentResult.perSegmentMs;
      
      criticalLog('stage_3_segments_done', 'Segment processing complete, starting concat', {
        output_id: outputId,
        request_id: requestId,
        segment_count: segmentResult.segmentPaths.length,
        duration_ms: timings.stage_3_total_ms
      });
      
      // OPTIMIZED: Concat with stream copy (no re-encoding!)
      // All segments are now in the same format, so we can use -c copy
      const concatListPath = `${workDir}/concat_list.txt`;
      const concatContent = segmentResult.segmentPaths.map(p => `file '${p}'`).join('\n');
      await fs.writeFile(concatListPath, concatContent);
      
      const concatStartTime = Date.now();
      baseVideoPath = `${workDir}/base_video.mp4`;
      
      await cloudLog('info', 'concat_start', 'Starting segment concatenation (stream copy)', {}, context);
      await flushLogs();
      
      await runFFmpeg([
        '-y',
        '-f', 'concat',
        '-safe', '0',
        '-i', concatListPath,
        '-c', 'copy',  // OPTIMIZED: Stream copy - no re-encoding!
        baseVideoPath
      ], 'Concat segments (stream copy)', context);
      timings.concat_ms = Date.now() - concatStartTime;
      
      baseVideoDuration = await getVideoDuration(baseVideoPath);
      
      criticalLog('stage_3_complete', `Stage 3 fully complete`, {
        output_id: outputId,
        request_id: requestId,
        total_ms: timings.stage_3_total_ms + timings.concat_ms,
        base_duration: baseVideoDuration
      });
      
      console.log(JSON.stringify({
        event: 'stage_progress',
        output_id: outputId,
        request_id: requestId,
        stage: 'stage_3_segments',
        status: 'complete',
        duration_ms: timings.stage_3_total_ms + timings.concat_ms
      }));
      
      // Check for duration mismatch between video and voiceover
      const durationDiff = voiceoverDuration - baseVideoDuration;
      if (durationDiff > 0.5) {
        // Video is shorter than voiceover - last frame will be held
        await cloudLog('warn', 'duration_mismatch', 
          `Base video (${baseVideoDuration.toFixed(2)}s) is shorter than voiceover (${voiceoverDuration.toFixed(2)}s) by ${durationDiff.toFixed(2)}s - last frame will be held`, 
          { baseVideoDuration, voiceoverDuration, durationDiff }, context);
      }
      
      await cloudLog('info', 'stage_3_complete', `Base video: ${baseVideoDuration.toFixed(2)}s (stream copy concat)`, { baseVideoDuration, voiceoverDuration }, context);
      await flushLogs(); // Flush after segment processing
    } catch (stageError) {
      await cloudLog('error', 'stage_3_failed', `STAGE 3 FAILED: ${stageError.message}`, { error: stageError.message, stack: stageError.stack?.substring(0, 500) }, context);
      throw stageError;
    }

    // === CANCELLATION CHECKPOINT: Before Stage 4 ===
    if (await isOutputCancelled(outputId)) {
      criticalLog('cancellation_detected', 'Output cancelled by user before Stage 4', { output_id: outputId, stage: 'pre_stage_4' });
      await cloudLog('info', 'cancellation', 'Composition cancelled by user before Stage 4', { outputId }, context);
      try { await fs.rm(workDir, { recursive: true, force: true }); } catch (e) { /* ignore cleanup errors */ }
      clearTimeout(compositionTimeout);
      stopHeartbeat();
      activeComposition = null;
      await flushLogs();
      return; // Exit early - status already 'cancelled' in DB
    }

    // ============================================================
    // STAGE 4: Render Subtitle Frames (Playwright PNG sequence)
    // OPTIMIZED: 15fps with smart skipping
    // ============================================================
    currentStage = 'stage_4_subtitles';
    await flushLogs();
    await updateOutputHeartbeat(outputId); // Signal still alive
    try {
      const stage4StartTime = Date.now();
      
      criticalLog('stage_4_start', 'Starting Stage 4: Subtitle Rendering', {
        output_id: outputId,
        request_id: requestId
      });
      
      console.log(JSON.stringify({
        event: 'stage_progress',
        output_id: outputId,
        request_id: requestId,
        stage: 'stage_4_subtitles',
        status: 'start'
      }));
      
      await cloudLog('info', 'stage_4', 'Stage 4: Rendering subtitle frames (15fps with smart skipping)...', {}, context);
      
      if (!playwrightModule) {
        throw new Error(`Playwright not available: ${playwrightError || 'unknown error'}`);
      }
      
      const targetWordsPerPhrase = getTargetWordsPerPhrase(subtitleSettings.words_per_screen);
      const phrases = groupWordsIntoPhrases(wordTimings, targetWordsPerPhrase);
      const styling = getSubtitleStyling(subtitleSettings, 1);
      const bottomPosition = calculateBottomPosition(subtitleSettings.position_offset || 10);
      
      browser = await playwrightModule.chromium.launch({
        headless: true,
        args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage']
      });
      
      // Add crash listeners to capture Playwright failures
      browser.on('disconnected', () => {
        console.error(JSON.stringify({
          event: 'BROWSER_DISCONNECTED',
          output_id: outputId,
          worker_id: WORKER_ID,
          timestamp: new Date().toISOString()
        }));
      });
      
      const pageContext = await browser.newContext({
        viewport: { width: targetWidth, height: targetHeight },
        deviceScaleFactor: 1
      });
      const page = await pageContext.newPage();
      
      // Listen for page crashes
      page.on('crash', () => {
        console.error(JSON.stringify({
          event: 'PAGE_CRASH',
          output_id: outputId,
          worker_id: WORKER_ID,
          timestamp: new Date().toISOString()
        }));
      });
      
      // Generate subtitle frames for the full voiceover duration + buffer
      // This ensures subtitles cover the entire narration smoothly to the end
      // Add 0.5s extra to ensure frames exist for the ending buffer in Stage 5
      const SUBTITLE_BUFFER_SECONDS = 0.5;
      const subtitleDuration = voiceoverDuration + SUBTITLE_BUFFER_SECONDS;
      const subtitleResult = await generateSubtitleFrames(
        page, framesDir, subtitleDuration, SUBTITLE_FPS,
        phrases, subtitleSettings, styling, bottomPosition,
        targetWidth, targetHeight, context
      );
      
      // CRITICAL FIX: Use outputFps (totalFrames/duration) for FFmpeg, NOT renderFps (performance)
      // The outputFps tells FFmpeg the correct rate to read the PNG sequence
      // so that frame 0 = 0s, frame 100 = 100/outputFps seconds, etc.
      subtitleActualFps = subtitleResult.outputFps;
      
      timings.stage_4_subtitles_ms = Date.now() - stage4StartTime;
      timings.subtitle_frames_rendered = subtitleResult.framesRendered;
      timings.subtitle_frames_copied = subtitleResult.framesCopied;
      timings.subtitle_total_frames = subtitleResult.totalFrames;
      timings.subtitle_output_fps = subtitleActualFps;
      timings.subtitle_render_fps = subtitleResult.renderFps;
      
      await browser.close();
      browser = null;
      
      criticalLog('stage_4_complete', `Stage 4 complete`, {
        output_id: outputId,
        request_id: requestId,
        duration_ms: timings.stage_4_subtitles_ms,
        frames_rendered: subtitleResult.framesRendered,
        frames_copied: subtitleResult.framesCopied
      });
      
      console.log(JSON.stringify({
        event: 'stage_progress',
        output_id: outputId,
        request_id: requestId,
        stage: 'stage_4_subtitles',
        status: 'complete',
        duration_ms: timings.stage_4_subtitles_ms
      }));
      
      await cloudLog('info', 'stage_4_complete', `Subtitle frames: ${subtitleResult.framesRendered} rendered, ${subtitleResult.framesCopied} copied. Output FPS: ${subtitleResult.outputFps.toFixed(1)}`, { 
        duration_ms: timings.stage_4_subtitles_ms,
        framesRendered: subtitleResult.framesRendered,
        framesCopied: subtitleResult.framesCopied,
        outputFps: subtitleResult.outputFps,
        renderFps: subtitleResult.renderFps
      }, context);
    } catch (stageError) {
      if (browser) {
        try { await browser.close(); } catch (e) { /* ignore */ }
      }
      await cloudLog('error', 'stage_4_failed', `STAGE 4 FAILED: ${stageError.message}`, { error: stageError.message, stack: stageError.stack?.substring(0, 500) }, context);
      throw stageError;
    }

    // === CANCELLATION CHECKPOINT: Before Stage 5 ===
    if (await isOutputCancelled(outputId)) {
      criticalLog('cancellation_detected', 'Output cancelled by user before Stage 5', { output_id: outputId, stage: 'pre_stage_5' });
      await cloudLog('info', 'cancellation', 'Composition cancelled by user before Stage 5', { outputId }, context);
      try { await fs.rm(workDir, { recursive: true, force: true }); } catch (e) { /* ignore cleanup errors */ }
      clearTimeout(compositionTimeout);
      stopHeartbeat();
      activeComposition = null;
      await flushLogs();
      return; // Exit early - status already 'cancelled' in DB
    }

    // ============================================================
    // STAGE 5: Final Composite (PNG overlay directly - skip WebM encoding!)
    // This is a major optimization - no intermediate VP9 encoding
    // ============================================================
    currentStage = 'stage_5_composite';
    await updateOutputHeartbeat(outputId); // Signal still alive
    let finalVideoPath;
    try {
      const stage5StartTime = Date.now();
      
      criticalLog('stage_5_start', 'Starting Stage 5: Final Composite', {
        output_id: outputId,
        request_id: requestId
      });
      
      console.log(JSON.stringify({
        event: 'stage_progress',
        output_id: outputId,
        request_id: requestId,
        stage: 'stage_5_composite',
        status: 'start'
      }));
      
      await cloudLog('info', 'stage_5', 'Stage 5: Final composite with PNG overlay (skip WebM encoding)...', {}, context);
      await flushLogs();
      
      finalVideoPath = `${workDir}/final_video.mp4`;
      
      // ============================================================
      // SEAMLESS VIDEO-VOICEOVER SYNC: Speed Adjustment Only
      // ============================================================
      // The AI prompt now ensures voiceover is always SHORTER than video content.
      // We only need minor speed adjustments (±5%) for fine-tuning sync.
      // If there's still a gap (shouldn't happen with new prompt), we log a warning
      // but DO NOT use amateur tricks like looping or freezing.
      
      const ENDING_BUFFER_SECONDS = 0.3;
      const targetDuration = voiceoverDuration + ENDING_BUFFER_SECONDS;
      const durationDiff = targetDuration - baseVideoDuration;
      
      // Calculate speed adjustment factor
      // If voiceover is longer, we slow down video (factor < 1)
      // If voiceover is shorter, we speed up video (factor > 1)
      const rawSpeedFactor = baseVideoDuration / targetDuration;
      
      // STRICT LIMIT: Max 5% speed distortion to preserve natural feel
      const MIN_SPEED_FACTOR = 0.95;  // 5% slower max
      const MAX_SPEED_FACTOR = 1.05;  // 5% faster max
      const clampedSpeedFactor = Math.max(MIN_SPEED_FACTOR, Math.min(MAX_SPEED_FACTOR, rawSpeedFactor));
      
      // After clamped speed adjustment, calculate if video still falls short
      const adjustedVideoDuration = baseVideoDuration / clampedSpeedFactor;
      const remainingGap = Math.max(0, targetDuration - adjustedVideoDuration);
      
      // Determine if speed adjustment is meaningful
      const needsSpeedAdjustment = Math.abs(1 - clampedSpeedFactor) > 0.001;
      
      // Log warning if there's still a gap (indicates AI prompt not followed)
      if (remainingGap > 0.5) {
        await cloudLog('warn', 'stage_5_content_gap', 
          `VIDEO CONTENT GAP: Video is ${remainingGap.toFixed(2)}s shorter than voiceover. AI should generate shorter scripts.`, {
          voiceoverDuration,
          baseVideoDuration,
          targetDuration,
          remainingGap,
          recommendation: 'Review Stage 2 AI prompt - voiceover should be shorter than video content'
        }, context);
      }
      
      await cloudLog('info', 'stage_5_sync_calc', 'Video-voiceover sync calculation (video-first v4)', {
        voiceoverDuration,
        baseVideoDuration,
        targetDuration,
        durationDiff: durationDiff.toFixed(3),
        rawSpeedFactor: rawSpeedFactor.toFixed(4),
        clampedSpeedFactor: clampedSpeedFactor.toFixed(4),
        speedChangePercent: ((1 - clampedSpeedFactor) * 100).toFixed(2) + '%',
        adjustedVideoDuration: adjustedVideoDuration.toFixed(3),
        remainingGap: remainingGap.toFixed(3),
        needsSpeedAdjustment,
        status: remainingGap > 0.5 ? 'WARNING_GAP' : 'OK'
      }, context);
      
      // Build filter complex - speed adjustment only
      const setptsMultiplier = (1 / clampedSpeedFactor).toFixed(6);
      
      // CRITICAL: Check if per-segment sync was applied in Stage 3
      // If so, skip Stage 5 speed adjustment to prevent cumulative distortion
      const perSegmentSyncApplied = config.segmentBoundaries && 
        config.segmentBoundaries.some(s => Math.abs(s.speedAdjustment - 1.0) > 0.01);

      let filterComplex;
      if (perSegmentSyncApplied) {
        // Per-segment sync already handled in Stage 3 - use passthrough
        await cloudLog('info', 'stage_5_sync_skip', 'Skipping Stage 5 speed adjustment - per-segment sync already applied in Stage 3', {
          segments_with_adjustment: config.segmentBoundaries.filter(s => Math.abs(s.speedAdjustment - 1.0) > 0.01).length,
          total_segments: config.segmentBoundaries.length,
          voiceover_duration: voiceoverDuration,
          base_video_duration: baseVideoDuration,
          note: 'Stage 5 speed adjustment skipped to prevent cumulative distortion'
        }, context);
        
        filterComplex = [
          `[1:v]fps=${targetFps},setpts=PTS-STARTPTS[sub]`,
          `[0:v][sub]overlay=0:0:eof_action=pass:shortest=0[vid]`
        ].join(';');
      } else if (needsSpeedAdjustment) {
        // No per-segment sync - apply Stage 5 speed adjustment as fallback
        await cloudLog('info', 'stage_5_sync_fallback', 'Applying Stage 5 speed adjustment (per-segment sync was not applied)', {
          setptsMultiplier,
          clampedSpeedFactor,
          note: 'Stage 5 speed adjustment used as fallback'
        }, context);
        
        filterComplex = [
          `[0:v]setpts=PTS*${setptsMultiplier}[adjv]`,
          `[1:v]fps=${targetFps},setpts=PTS-STARTPTS[sub]`,
          `[adjv][sub]overlay=0:0:eof_action=pass:shortest=0[vid]`
        ].join(';');
      } else {
        // No adjustment needed - video and voiceover already match closely
        filterComplex = [
          `[1:v]fps=${targetFps},setpts=PTS-STARTPTS[sub]`,
          `[0:v][sub]overlay=0:0:eof_action=pass:shortest=0[vid]`
        ].join(';');
      }
      
      await cloudLog('info', 'stage_5_config', 'FFmpeg filter configuration (video-first v4 - no loop/freeze)', {
        targetDuration,
        filterStrategy: needsSpeedAdjustment ? 'speed_adjust' : 'passthrough',
        setptsMultiplier: needsSpeedAdjustment ? setptsMultiplier : '1.0',
        clampedSpeedFactor,
        baseVideoDuration,
        voiceoverDuration,
        note: 'AI ensures video > voiceover, speed adjust for fine-tuning only'
      }, context);
      
      await runFFmpeg([
        '-y',
        '-i', baseVideoPath,
        '-framerate', String(subtitleActualFps),
        '-i', `${framesDir}/frame_%06d.png`,
        '-i', voiceoverPath,
        '-filter_complex', filterComplex,
        '-map', '[vid]',
        '-map', '2:a',
        '-t', String(targetDuration),
        '-c:v', 'libx264',
        '-preset', 'medium',
        '-crf', '22',
        '-c:a', 'aac',
        '-b:a', '192k',
        '-movflags', '+faststart',
        '-pix_fmt', 'yuv420p',
        finalVideoPath
      ], 'Final composite with video-first sync', context);
      
      timings.stage_5_composite_ms = Date.now() - stage5StartTime;
      
      criticalLog('stage_5_complete', `Stage 5 complete`, {
        output_id: outputId,
        request_id: requestId,
        duration_ms: timings.stage_5_composite_ms
      });
      
      console.log(JSON.stringify({
        event: 'stage_progress',
        output_id: outputId,
        request_id: requestId,
        stage: 'stage_5_composite',
        status: 'complete',
        duration_ms: timings.stage_5_composite_ms
      }));
      
      await cloudLog('info', 'stage_5_complete', `Final composite complete`, { duration_ms: timings.stage_5_composite_ms }, context);
    } catch (stageError) {
      await cloudLog('error', 'stage_5_failed', `STAGE 5 FAILED: ${stageError.message}`, { error: stageError.message, stack: stageError.stack?.substring(0, 500) }, context);
      throw stageError;
    }

    // === CANCELLATION CHECKPOINT: Before Stage 6 ===
    if (await isOutputCancelled(outputId)) {
      criticalLog('cancellation_detected', 'Output cancelled by user before Stage 6 (upload)', { output_id: outputId, stage: 'pre_stage_6' });
      await cloudLog('info', 'cancellation', 'Composition cancelled by user before Stage 6 (upload skipped)', { outputId }, context);
      
      // LIFECYCLE TELEMETRY: Emit terminal 'cancelled' event
      emitTerminalEvent('render.cancelled', {
        correlation_id: outputId,
        correlation_type: 'render',
        project_id: projectId,
        output_id: outputId,
        user_id: userId,
        terminal_reason: 'cancelled',
        stage: 'pre_stage_6',
      });
      
      try { await fs.rm(workDir, { recursive: true, force: true }); } catch (e) { /* ignore cleanup errors */ }
      clearTimeout(compositionTimeout);
      stopHeartbeat();
      activeComposition = null;
      await flushLogs();
      return; // Exit early - status already 'cancelled' in DB
    }

    // ============================================================
    // STAGE 6: Upload to GCS
    // ============================================================
    currentStage = 'stage_6_upload';
    await updateOutputHeartbeat(outputId); // Signal still alive
    try {
      const stage6StartTime = Date.now();
      
      criticalLog('stage_6_start', 'Starting Stage 6: Upload', {
        output_id: outputId,
        request_id: requestId
      });
      
      console.log(JSON.stringify({
        event: 'stage_progress',
        output_id: outputId,
        request_id: requestId,
        stage: 'stage_6_upload',
        status: 'start'
      }));
      
      await cloudLog('info', 'stage_6', 'Stage 6: Uploading final video to GCS...', {}, context);
      
      const renderGcsPath = `${RENDERS_PREFIX}/${userId}/${projectId}/${outputId}/final.mp4`;
      const thumbnailGcsPath = `${RENDERS_PREFIX}/${userId}/${projectId}/${outputId}/thumbnail.jpg`;
      
      // Upload video to public renders bucket (no signed URLs needed - permanent public access)
      await uploadToGcs(finalVideoPath, renderGcsPath, 'video/mp4', context, RENDERS_BUCKET);
      
      // Generate thumbnail from final video (extract frame at 0.5s)
      const thumbnailPath = path.join(workDir, 'thumbnail.jpg');
      let thumbnailUrl = null;
      try {
        await cloudLog('info', 'stage_6_thumbnail', 'Generating thumbnail from final video...', {}, context);
        await new Promise((resolve, reject) => {
          const ffmpegProcess = spawn('ffmpeg', [
            '-y',
            '-ss', '0.5',              // Seek to 0.5 seconds
            '-i', finalVideoPath,
            '-vframes', '1',           // Extract 1 frame
            '-q:v', '2',               // High quality JPEG
            '-vf', 'scale=360:-1',     // Scale to 360px width (maintains aspect ratio)
            thumbnailPath
          ], { stdio: ['pipe', 'pipe', 'pipe'] });
          
          let stderr = '';
          ffmpegProcess.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
          
          ffmpegProcess.on('close', (code) => {
            if (code === 0) resolve();
            else reject(new Error(`FFmpeg thumbnail extraction failed (code ${code}): ${stderr.slice(-500)}`));
          });
          
          ffmpegProcess.on('error', reject);
          
          // 30 second timeout for thumbnail extraction
          setTimeout(() => {
            ffmpegProcess.kill('SIGKILL');
            reject(new Error('Thumbnail extraction timeout'));
          }, 30000);
        });
        
        // Upload thumbnail to GCS
        await uploadToGcs(thumbnailPath, thumbnailGcsPath, 'image/jpeg', context, RENDERS_BUCKET);
        thumbnailUrl = `https://storage.googleapis.com/${RENDERS_BUCKET}/${thumbnailGcsPath}`;
        await cloudLog('info', 'stage_6_thumbnail', 'Thumbnail generated and uploaded successfully', { thumbnailUrl }, context);
      } catch (thumbErr) {
        // Thumbnail generation is non-critical - log but don't fail the render
        await cloudLog('warn', 'stage_6_thumbnail', `Thumbnail generation failed (non-critical): ${thumbErr.message}`, { error: thumbErr.message }, context);
      }
      
      // Generate permanent public URL (never expires)
      // Security: Path contains userId/projectId/outputId - all UUIDs (practically unguessable)
      // Access control: Database RLS controls who can see rendered_url values
      const publicUrl = `https://storage.googleapis.com/${RENDERS_BUCKET}/${renderGcsPath}`;
      
      timings.stage_6_upload_ms = Date.now() - stage6StartTime;
      timings.total_ms = Date.now() - startTime;
      
      // CANCEL-BEFORE-SUCCESS GUARD
      // Check cancelled_at field before writing success to prevent race condition
      if (await isOutputCancelledAt(outputId)) {
        criticalLog('cancel_before_success', `Output cancelled before success - emitting terminal cancelled`, {
          output_id: outputId,
          request_id: requestId
        });
        
        // Emit terminal cancelled event
        emitTerminalEvent('render.cancelled', {
          correlation_id: outputId,
          correlation_type: 'render',
          project_id: projectId,
          output_id: outputId,
          user_id: userId,
          terminal_reason: 'cancelled',
          stage: 'composition',
          duration_ms: timings.total_ms,
        });
        
        // Clean up and exit without updating to ready
        clearTimeout(compositionTimeout);
        stopHeartbeat();
        activeComposition = null;
        try { await fs.rm(workDir, { recursive: true, force: true }); } catch (e) { /* ignore */ }
        await flushLogs();
        return; // Exit - status already 'cancelled' in DB
      }
      
      // Update output status to ready (include thumbnail URL if generated)
      await updateOutputStatus(outputId, 'ready', { 
        rendered_url: publicUrl,
        thumbnail_url: thumbnailUrl,
        error_message: null
      });
      
      // LIFECYCLE TELEMETRY: Emit terminal 'complete' event
      emitTerminalEvent('render.complete', {
        correlation_id: outputId,
        correlation_type: 'render',
        project_id: projectId,
        output_id: outputId,
        user_id: userId,
        terminal_reason: 'complete',
        stage: 'composition',
        duration_ms: timings.total_ms,
        segment_count: timelineSegments?.length || 0,
        sync_grade: config.syncGrade || null,
      });
      
      // Clear the composition timeout since we succeeded
      clearTimeout(compositionTimeout);
      
      criticalLog('stage_6_complete', `Stage 6 complete - COMPOSITION SUCCESS`, {
        output_id: outputId,
        request_id: requestId,
        duration_ms: timings.stage_6_upload_ms,
        total_ms: timings.total_ms,
        public_url: publicUrl
      });
      
      console.log(JSON.stringify({
        event: 'stage_progress',
        output_id: outputId,
        request_id: requestId,
        stage: 'stage_6_upload',
        status: 'complete',
        duration_ms: timings.stage_6_upload_ms
      }));
      
      // Emit final timing summary
      console.log(JSON.stringify({
        event: 'composition_complete',
        ...timings
      }));
      
      await cloudLog('info', 'composition_complete', `========== COMPOSITION COMPLETE ${requestId} ==========`, {
        outputId,
        totalDuration_ms: timings.total_ms,
        renderedUrl: publicUrl
      }, context);
      
    } catch (stageError) {
      await cloudLog('error', 'stage_6_failed', `STAGE 6 FAILED: ${stageError.message}`, { error: stageError.message, stack: stageError.stack?.substring(0, 500) }, context);
      throw stageError;
    }

    // Clear composition timeout on success
    clearTimeout(compositionTimeout);
    stopHeartbeat(); // Stop background heartbeat
    
    // RELEASE CONCURRENCY GUARD on success
    console.log(`[CONCURRENCY GUARD] Releasing active composition: ${outputId} (success)`);
    activeComposition = null;

    // Cleanup
    try {
      await fs.rm(workDir, { recursive: true, force: true });
      await cloudLog('info', 'cleanup', 'Cleaned up temp files', {}, context);
    } catch (cleanupErr) {
      console.warn(`[Cleanup] Failed to clean ${workDir}: ${cleanupErr.message}`);
    }
    
    await flushLogs();
    
  } catch (error) {
    // Clear composition timeout on error (we're handling it)
    clearTimeout(compositionTimeout);
    stopHeartbeat(); // Stop background heartbeat
    
    // RELEASE CONCURRENCY GUARD on failure
    console.log(`[CONCURRENCY GUARD] Releasing active composition: ${outputId} (failure)`);
    activeComposition = null;
    
    // Top-level error handler - GUARANTEED to mark as failed
    criticalLog('composition_error', `COMPOSITION ERROR at stage ${currentStage}: ${error.message}`, {
      output_id: outputId,
      request_id: requestId,
      stage: currentStage,
      error: error.message
    });
    
    await cloudLog('error', 'composition_failed', `Composition failed at stage ${currentStage}: ${error.message}`, {
      outputId,
      requestId,
      stage: currentStage,
      error: error.message,
      stack: error.stack?.substring(0, 500)
    }, context);
    
    await markFailed(outputId, error.message, context);
    
    // Cleanup on failure
    try {
      await fs.rm(workDir, { recursive: true, force: true });
    } catch (cleanupErr) {
      // Ignore cleanup errors
    }
    
    await flushLogs();
  }
}

// Graceful shutdown
process.on('SIGTERM', async () => {
  console.log('[Compositor] Received SIGTERM, shutting down...');
  await flushLogs();
  server.close(() => {
    console.log('[Compositor] Server closed');
    process.exit(0);
  });
});
