/**
 * ANALYSIS DISPATCHER - Cloud Tasks dispatcher for video analysis
 * 
 * Creates Cloud Tasks for video analysis jobs with idempotent task names.
 * Receives requests from analyze-clips edge function and creates tasks that
 * target the video-analyzer's /analyzeTask endpoint.
 * 
 * Key behaviors:
 * - Idempotent task creation (task name = analyze-{clipId})
 * - Handles ALREADY_EXISTS as success (idempotent)
 * - Protected by x-analysis-dispatcher-secret header
 * - Returns 200 on success or already exists
 * - Returns 5xx on failure (analyze-clips falls back to direct)
 */

const express = require('express');
const { CloudTasksClient } = require('@google-cloud/tasks');

const app = express();
app.use(express.json({ limit: '1mb' }));

const PORT = process.env.PORT || 8080;

// Required environment variables - FAIL FAST if missing
const QUEUE_NAME = process.env.QUEUE_NAME || 'analysis-default';
const DISPATCHER_SECRET = process.env.ANALYSIS_DISPATCHER_SECRET;
const VIDEO_ANALYZER_URL = process.env.VIDEO_ANALYZER_URL;
const GCP_PROJECT_ID = process.env.GCP_PROJECT_ID;
const CLOUD_TASKS_LOCATION = process.env.CLOUD_TASKS_LOCATION;
const ANALYZER_SECRET_TOKEN = process.env.ANALYZER_SECRET_TOKEN;

// Validate required env vars on startup
const missingEnvVars = [];
if (!DISPATCHER_SECRET) missingEnvVars.push('ANALYSIS_DISPATCHER_SECRET');
if (!VIDEO_ANALYZER_URL) missingEnvVars.push('VIDEO_ANALYZER_URL');
if (!GCP_PROJECT_ID) missingEnvVars.push('GCP_PROJECT_ID');
if (!CLOUD_TASKS_LOCATION) missingEnvVars.push('CLOUD_TASKS_LOCATION');
if (!ANALYZER_SECRET_TOKEN) missingEnvVars.push('ANALYZER_SECRET_TOKEN');

if (missingEnvVars.length > 0) {
  console.error(`[FATAL] Missing required environment variables: ${missingEnvVars.join(', ')}`);
  process.exit(1);
}

console.log(`[Analysis Dispatcher] Starting with config:`, {
  queue: QUEUE_NAME,
  location: CLOUD_TASKS_LOCATION,
  project: GCP_PROJECT_ID,
  analyzerUrl: VIDEO_ANALYZER_URL.substring(0, 50) + '...'
});

// Initialize Cloud Tasks client
let tasksClient;
try {
  tasksClient = new CloudTasksClient();
  console.log('[Analysis Dispatcher] Cloud Tasks client initialized');
} catch (err) {
  console.error(`[FATAL] Failed to initialize Cloud Tasks client: ${err.message}`);
  process.exit(1);
}

// Health check endpoint
app.get('/health', (req, res) => {
  res.json({ 
    status: 'healthy',
    queue: QUEUE_NAME,
    hasSecret: !!DISPATCHER_SECRET,
    hasAnalyzerUrl: !!VIDEO_ANALYZER_URL,
    hasAnalyzerToken: !!ANALYZER_SECRET_TOKEN
  });
});

/**
 * POST /dispatch
 * 
 * Creates a Cloud Task for an analysis job.
 * Request body should contain: { clipId, projectId, gcsUri, forceReanalyze }
 * 
 * Returns:
 * - 200: Task created or already exists
 * - 401: Invalid or missing secret
 * - 400: Missing required fields
 * - 500: Task creation failed
 */
app.post('/dispatch', async (req, res) => {
  const startTime = Date.now();
  
  // ============================================================
  // AUTHENTICATION - Validate x-analysis-dispatcher-secret header
  // ============================================================
  const providedSecret = req.headers['x-analysis-dispatcher-secret'];
  if (!providedSecret || providedSecret !== DISPATCHER_SECRET) {
    console.warn('[Analysis Dispatcher] Unauthorized request - invalid or missing secret');
    return res.status(401).json({ error: 'Unauthorized - invalid dispatcher secret' });
  }
  
  const { clipId, projectId, gcsUri, forceReanalyze } = req.body;
  
  // Validate required fields
  if (!clipId) {
    console.warn('[Analysis Dispatcher] Missing clipId');
    return res.status(400).json({ error: 'Missing required field: clipId' });
  }
  
  if (!projectId) {
    console.warn('[Analysis Dispatcher] Missing projectId');
    return res.status(400).json({ error: 'Missing required field: projectId' });
  }
  
  console.log(`[Analysis Dispatcher] Creating task for clip ${clipId}`);
  
  try {
    // Build the queue path
    const queuePath = tasksClient.queuePath(GCP_PROJECT_ID, CLOUD_TASKS_LOCATION, QUEUE_NAME);
    
    // Idempotent task name - prevents duplicate tasks for same clip
    const taskName = `${queuePath}/tasks/analyze-${clipId}`;
    
    // Build the task payload
    const taskPayload = {
      clipId,
      projectId,
      gcsUri: gcsUri || null,
      forceReanalyze: !!forceReanalyze
    };
    
    // Create the task request
    // Uses Bearer token auth (same as existing analyzer endpoint)
    const task = {
      name: taskName,
      httpRequest: {
        httpMethod: 'POST',
        url: `${VIDEO_ANALYZER_URL}/analyzeTask`,
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${ANALYZER_SECRET_TOKEN}`
        },
        body: Buffer.from(JSON.stringify(taskPayload)).toString('base64')
      },
      // 30-minute dispatch deadline (Cloud Tasks maximum for HTTP tasks)
      // Note: Long-running analysis (up to 45min) is handled by video-analyzer's own timeout
      // Cloud Tasks handles durable dispatch + retries; reaper handles long-running recovery
      dispatchDeadline: {
        seconds: 1800
      }
    };
    
    // Create the task
    const [createdTask] = await tasksClient.createTask({
      parent: queuePath,
      task
    });
    
    const elapsed = Date.now() - startTime;
    console.log(`[Analysis Dispatcher] Task created for ${clipId} in ${elapsed}ms: ${createdTask.name}`);
    
    return res.status(200).json({
      success: true,
      clipId,
      taskName: createdTask.name,
      elapsedMs: elapsed,
      message: 'Task created successfully'
    });
    
  } catch (err) {
    const elapsed = Date.now() - startTime;
    
    // Handle ALREADY_EXISTS as success (idempotent)
    if (err.code === 6 || err.message?.includes('ALREADY_EXISTS')) {
      console.log(`[Analysis Dispatcher] Task already exists for ${clipId} (idempotent success)`);
      return res.status(200).json({
        success: true,
        clipId,
        alreadyExists: true,
        elapsedMs: elapsed,
        message: 'Task already exists'
      });
    }
    
    // Log and return error for other failures
    console.error(`[Analysis Dispatcher] Failed to create task for ${clipId}: ${err.message}`);
    return res.status(500).json({
      success: false,
      clipId,
      error: err.message,
      elapsedMs: elapsed
    });
  }
});

// Start server
const server = app.listen(PORT, () => {
  console.log(`[Analysis Dispatcher] Server listening on port ${PORT}`);
  console.log(`[Analysis Dispatcher] Queue: ${QUEUE_NAME}`);
  console.log(`[Analysis Dispatcher] Analyzer URL: ${VIDEO_ANALYZER_URL}`);
});

// Graceful shutdown
process.on('SIGTERM', () => {
  console.log('[Analysis Dispatcher] Received SIGTERM, shutting down...');
  server.close(() => {
    console.log('[Analysis Dispatcher] Server closed');
    process.exit(0);
  });
});
