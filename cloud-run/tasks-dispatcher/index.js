/**
 * CLOUD TASKS DISPATCHER
 * 
 * Creates Cloud Tasks for video rendering jobs with idempotent task names.
 * Receives requests from queue-processor and creates tasks that target
 * the video-compositor's /composeTask endpoint.
 * 
 * Key behaviors:
 * - Idempotent task creation (task name = render-{outputId})
 * - Handles ALREADY_EXISTS as success (idempotent)
 * - Protected by x-dispatcher-secret header
 * - Returns 200 on success or already exists
 * - Returns 5xx on failure (queue-processor falls back to direct)
 */

const express = require('express');
const { CloudTasksClient } = require('@google-cloud/tasks');

const app = express();
app.use(express.json({ limit: '10mb' }));

const PORT = process.env.PORT || 8080;

// Required environment variables - FAIL FAST if missing
const QUEUE_NAME = process.env.QUEUE_NAME;
const DISPATCHER_SECRET = process.env.DISPATCHER_SECRET;
const VIDEO_COMPOSITOR_URL = process.env.VIDEO_COMPOSITOR_URL;
const GCP_PROJECT_ID = process.env.GCP_PROJECT_ID;
const CLOUD_TASKS_LOCATION = process.env.CLOUD_TASKS_LOCATION;
const TASKS_INVOKER_SA_EMAIL = process.env.TASKS_INVOKER_SA_EMAIL;

// Validate required env vars on startup
const missingEnvVars = [];
if (!QUEUE_NAME) missingEnvVars.push('QUEUE_NAME');
if (!DISPATCHER_SECRET) missingEnvVars.push('DISPATCHER_SECRET');
if (!VIDEO_COMPOSITOR_URL) missingEnvVars.push('VIDEO_COMPOSITOR_URL');
if (!GCP_PROJECT_ID) missingEnvVars.push('GCP_PROJECT_ID');
if (!CLOUD_TASKS_LOCATION) missingEnvVars.push('CLOUD_TASKS_LOCATION');
if (!TASKS_INVOKER_SA_EMAIL) missingEnvVars.push('TASKS_INVOKER_SA_EMAIL');

if (missingEnvVars.length > 0) {
  console.error(`[FATAL] Missing required environment variables: ${missingEnvVars.join(', ')}`);
  process.exit(1);
}

console.log(`[Dispatcher] Starting with config:`, {
  queue: QUEUE_NAME,
  location: CLOUD_TASKS_LOCATION,
  project: GCP_PROJECT_ID,
  compositorUrl: VIDEO_COMPOSITOR_URL.substring(0, 50) + '...'
});

// Initialize Cloud Tasks client
let tasksClient;
try {
  tasksClient = new CloudTasksClient();
  console.log('[Dispatcher] Cloud Tasks client initialized');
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
    hasCompositorUrl: !!VIDEO_COMPOSITOR_URL
  });
});

/**
 * POST /dispatch
 * 
 * Creates a Cloud Task for a render job.
 * Request body should contain the same payload as /compose endpoint.
 * 
 * Returns:
 * - 200: Task created or already exists
 * - 401: Invalid or missing secret
 * - 500: Task creation failed
 */
app.post('/dispatch', async (req, res) => {
  const startTime = Date.now();
  
  // ============================================================
  // AUTHENTICATION - Validate x-dispatcher-secret header
  // ============================================================
  const providedSecret = req.headers['x-dispatcher-secret'];
  if (!providedSecret || providedSecret !== DISPATCHER_SECRET) {
    console.warn('[Dispatcher] Unauthorized request - invalid or missing secret');
    return res.status(401).json({ error: 'Unauthorized - invalid dispatcher secret' });
  }
  
  const { outputId, userId, projectId, editPlanId, clips, timelineSegments, subtitleSettings, targetWidth, targetHeight, targetFps } = req.body;
  
  // Validate ALL required fields before creating task
  const validationErrors = [];
  if (!outputId) validationErrors.push('outputId');
  if (!clips || !Array.isArray(clips) || clips.length === 0) validationErrors.push('clips (non-empty array)');
  if (!timelineSegments || !Array.isArray(timelineSegments) || timelineSegments.length === 0) validationErrors.push('timelineSegments (non-empty array)');
  
  if (validationErrors.length > 0) {
    console.warn(`[Dispatcher] Validation failed for output ${outputId || 'unknown'}: missing ${validationErrors.join(', ')}`);
    return res.status(400).json({ 
      error: `Missing required fields: ${validationErrors.join(', ')}`,
      outputId: outputId || null
    });
  }
  
  console.log(`[Dispatcher] Creating task for output ${outputId}`);
  
  try {
    // Build the queue path
    const queuePath = tasksClient.queuePath(GCP_PROJECT_ID, CLOUD_TASKS_LOCATION, QUEUE_NAME);
    
    // Idempotent task name - prevents duplicate tasks for same output
    const taskName = `${queuePath}/tasks/render-${outputId}`;
    
    // Build the task payload
    const taskPayload = {
      outputId,
      userId,
      projectId,
      editPlanId,
      clips,
      timelineSegments,
      subtitleSettings,
      targetWidth: targetWidth || 1080,
      targetHeight: targetHeight || 1920,
      targetFps: targetFps || 30
    };
    
    // Create the task request
    const task = {
      name: taskName,
      httpRequest: {
        httpMethod: 'POST',
        url: `${VIDEO_COMPOSITOR_URL}/composeTask`,
        headers: {
          'Content-Type': 'application/json'
        },
        body: Buffer.from(JSON.stringify(taskPayload)).toString('base64'),
        // Use OIDC token for Cloud Run authentication
        // Must use the dedicated invoker SA with roles/run.invoker on video-compositor
        oidcToken: {
          serviceAccountEmail: TASKS_INVOKER_SA_EMAIL,
          audience: VIDEO_COMPOSITOR_URL
        }
      },
      // 30-minute dispatch deadline (Cloud Tasks maximum for HTTP tasks)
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
    console.log(`[Dispatcher] Task created for ${outputId} in ${elapsed}ms: ${createdTask.name}`);
    
    return res.status(200).json({
      success: true,
      outputId,
      taskName: createdTask.name,
      elapsedMs: elapsed,
      message: 'Task created successfully'
    });
    
  } catch (err) {
    const elapsed = Date.now() - startTime;
    
    // Handle ALREADY_EXISTS as success (idempotent)
    if (err.code === 6 || err.message?.includes('ALREADY_EXISTS')) {
      console.log(`[Dispatcher] Task already exists for ${outputId} (idempotent success)`);
      return res.status(200).json({
        success: true,
        outputId,
        alreadyExists: true,
        elapsedMs: elapsed,
        message: 'Task already exists'
      });
    }
    
    // Log and return error for other failures
    console.error(`[Dispatcher] Failed to create task for ${outputId}: ${err.message}`);
    return res.status(500).json({
      success: false,
      outputId,
      error: err.message,
      elapsedMs: elapsed
    });
  }
});

// Start server
const server = app.listen(PORT, () => {
  console.log(`[Dispatcher] Server listening on port ${PORT}`);
  console.log(`[Dispatcher] Queue: ${QUEUE_NAME}`);
  console.log(`[Dispatcher] Compositor URL: ${VIDEO_COMPOSITOR_URL}`);
});

// Graceful shutdown
process.on('SIGTERM', () => {
  console.log('[Dispatcher] Received SIGTERM, shutting down...');
  server.close(() => {
    console.log('[Dispatcher] Server closed');
    process.exit(0);
  });
});
