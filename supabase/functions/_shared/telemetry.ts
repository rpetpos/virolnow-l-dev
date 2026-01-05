/**
 * Telemetry Helper
 * 
 * Fire-and-forget telemetry emission for pipeline events.
 * NEVER blocks the pipeline. Catches all errors silently.
 * 
 * Event Types:
 * - 'pipeline' for processing events (clip.queued, plan.generate_complete, render.queued)
 * - 'error' for failure events
 * - 'metric' for performance measurements
 * 
 * LIFECYCLE TELEMETRY:
 * - Non-terminal events (started, progress, queued): terminal_key = NULL
 * - Terminal events (complete, failed, cancelled, killed): terminal_key = '{type}:{id}:terminal'
 * - Terminal events use upsert with ignoreDuplicates for exactly-one guarantee
 */

// deno-lint-ignore no-explicit-any
type SupabaseClient = any;

export interface TelemetryEventData {
  // Common fields
  project_id?: string;
  user_id?: string;
  
  // Entity IDs
  clip_id?: string;
  output_id?: string;
  edit_plan_id?: string;
  job_id?: string;
  
  // Metrics
  duration_ms?: number;
  success?: boolean;
  
  // Additional context
  variants?: number;
  error_message?: string;
  dispatch_mode?: string;
  render_engine?: string;
  
  // Allow additional fields
  [key: string]: unknown;
}

/**
 * Lifecycle event data with correlation fields
 */
export interface LifecycleEventData {
  // Required for lifecycle tracking
  correlation_id: string;
  correlation_type: 'clip' | 'render' | 'plan' | 'job';
  
  // Context
  project_id?: string;
  user_id?: string;
  
  // Entity IDs (for linking)
  clip_id?: string;
  output_id?: string;
  edit_plan_id?: string;
  job_id?: string;
  
  // Metrics
  duration_ms?: number;
  stage?: string;
  
  // Terminal event fields
  is_terminal?: boolean;
  terminal_reason?: 'complete' | 'failed' | 'cancelled' | 'killed' | 'orphaned' | 'max_attempts' | 'timeout';
  
  // Kill switch info
  kill_switch_key?: string;
  
  // Error details
  error_message?: string;
  
  // Allow additional fields
  [key: string]: unknown;
}

/**
 * Emit a telemetry event (fire-and-forget).
 * 
 * CRITICAL: This function NEVER blocks and NEVER throws.
 * All errors are caught and logged silently.
 * 
 * @param supabase - Supabase admin client
 * @param eventType - Category: 'pipeline', 'error', 'metric'
 * @param eventName - Specific event: 'clip.queued', 'plan.generate_complete', etc.
 * @param eventData - Event payload with IDs, metrics, and context
 */
export function emitTelemetry(
  supabase: SupabaseClient,
  eventType: string,
  eventName: string,
  eventData: TelemetryEventData
): void {
  // Fire-and-forget - never blocks, never throws
  supabase
    .from('telemetry_events')
    .insert({
      event_type: eventType,
      event_name: eventName,
      event_data: eventData,
      severity: eventData.success === false ? 'error' : 'info',
      user_id: eventData.user_id || null,
      terminal_key: null, // Legacy events are never terminal
    })
    .then(() => {
      // Silent success - telemetry should never be noisy
    })
    .catch((err: Error) => {
      // Log warning but NEVER throw - telemetry must not break pipeline
      console.warn('[telemetry] emit failed (non-blocking):', err.message);
    });
}

/**
 * Emit a pipeline event with standardized fields.
 */
export function emitPipelineEvent(
  supabase: SupabaseClient,
  eventName: string,
  data: TelemetryEventData
): void {
  emitTelemetry(supabase, 'pipeline', eventName, {
    ...data,
    timestamp: new Date().toISOString(),
  });
}

/**
 * Emit a failure event with error details.
 */
export function emitFailureEvent(
  supabase: SupabaseClient,
  eventName: string,
  data: TelemetryEventData & { error_message: string }
): void {
  emitTelemetry(supabase, 'error', eventName, {
    ...data,
    success: false,
    timestamp: new Date().toISOString(),
  });
}

/**
 * Emit a NON-TERMINAL lifecycle event (started, progress, queued).
 * 
 * CRITICAL: terminal_key is ALWAYS NULL for non-terminal events.
 * This ensures non-terminal events can be emitted multiple times.
 * 
 * @param supabase - Supabase admin client
 * @param eventName - Event name like 'clip.started', 'render.progress'
 * @param data - Lifecycle event data with correlation fields
 */
export function emitLifecycleEvent(
  supabase: SupabaseClient,
  eventName: string,
  data: LifecycleEventData
): void {
  const timestamp = new Date().toISOString();
  
  // Fire-and-forget INSERT - non-terminal events never need upsert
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
    .then(() => {
      // Silent success
    })
    .catch((err: Error) => {
      console.warn('[telemetry] lifecycle emit failed (non-blocking):', err.message);
    });
}

/**
 * Emit a TERMINAL lifecycle event (complete, failed, cancelled, killed).
 * 
 * CRITICAL: Uses upsert with terminal_key for exactly-one guarantee.
 * terminal_key = '{correlation_type}:{correlation_id}:terminal'
 * 
 * If a terminal event already exists for this correlation_id, the insert is ignored.
 * This prevents duplicate terminal events even with retries or race conditions.
 * 
 * @param supabase - Supabase admin client
 * @param eventName - Terminal event name like 'clip.complete', 'render.failed'
 * @param data - Lifecycle event data with correlation fields and terminal_reason
 */
export function emitTerminalEvent(
  supabase: SupabaseClient,
  eventName: string,
  data: LifecycleEventData & { terminal_reason: string }
): void {
  const timestamp = new Date().toISOString();
  
  // Generate deterministic terminal_key
  const terminalKey = `${data.correlation_type}:${data.correlation_id}:terminal`;
  
  // Fire-and-forget UPSERT - ignore duplicates via onConflict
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
      ignoreDuplicates: true, // CRITICAL: Don't overwrite existing terminal
    })
    .then(() => {
      // Silent success - may be a no-op if terminal already exists
    })
    .catch((err: Error) => {
      console.warn('[telemetry] terminal emit failed (non-blocking):', err.message);
    });
}
