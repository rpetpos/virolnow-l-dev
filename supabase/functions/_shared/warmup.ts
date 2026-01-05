/**
 * Enterprise-Level Service Warm-up Utilities
 * 
 * Provides fire-and-forget warm-up functions for Cloud Run services.
 * Key features:
 * - Cooldown tracking to prevent 429 spam
 * - Multi-instance parallel warming for high-variant projects
 * - GCP identity token generation for Cloud Run auth
 * - Enhanced telemetry emission with response times and trigger context
 * - Never blocks pipeline, never throws errors
 */

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";

// Cooldown tracking per service (global across requests in same isolate)
const warmupCooldowns: Map<string, number> = new Map();
const DEFAULT_COOLDOWN_MS = 30000; // 30 seconds between warm-ups per service
const COMPOSITOR_COOLDOWN_MS = 15000; // 15 seconds for compositor (called at multiple stages)

/**
 * Get GCP Identity Token for Cloud Run authentication
 */
async function getGCPIdentityToken(serviceAccountJson: string, targetAudience: string): Promise<string> {
  const sa = JSON.parse(serviceAccountJson);
  
  const header = { alg: 'RS256', typ: 'JWT' };
  const now = Math.floor(Date.now() / 1000);
  const claims = {
    iss: sa.client_email,
    sub: sa.client_email,
    aud: 'https://oauth2.googleapis.com/token',
    iat: now,
    exp: now + 3600,
    target_audience: targetAudience,
  };
  
  const base64UrlEncode = (obj: object) => {
    const json = JSON.stringify(obj);
    const base64 = btoa(json);
    return base64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '');
  };
  
  const headerB64 = base64UrlEncode(header);
  const claimsB64 = base64UrlEncode(claims);
  const signatureInput = `${headerB64}.${claimsB64}`;
  
  const privateKey = sa.private_key;
  const pemHeader = '-----BEGIN PRIVATE KEY-----';
  const pemFooter = '-----END PRIVATE KEY-----';
  const pemContents = privateKey.replace(pemHeader, '').replace(pemFooter, '').replace(/\s/g, '');
  const binaryKey = Uint8Array.from(atob(pemContents), c => c.charCodeAt(0));
  
  const cryptoKey = await crypto.subtle.importKey(
    'pkcs8',
    binaryKey,
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign']
  );
  
  const signatureBuffer = await crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',
    cryptoKey,
    new TextEncoder().encode(signatureInput)
  );
  
  const signatureB64 = btoa(String.fromCharCode(...new Uint8Array(signatureBuffer)))
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '');
  
  const jwt = `${signatureInput}.${signatureB64}`;
  
  const tokenResponse = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: `grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer&assertion=${jwt}`,
  });
  
  if (!tokenResponse.ok) {
    const errorText = await tokenResponse.text();
    throw new Error(`Failed to get identity token: ${tokenResponse.status} - ${errorText}`);
  }
  
  const tokenData = await tokenResponse.json();
  return tokenData.id_token;
}

/**
 * Fire-and-forget single instance warm-up with response time tracking
 * Returns immediately, never throws
 */
async function warmSingleInstance(
  serviceUrl: string,
  identityToken: string,
  instanceIndex: number
): Promise<{ success: boolean; status?: number; error?: string; response_time_ms?: number }> {
  const startTime = Date.now();
  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 2000); // 2s timeout
    
    const response = await fetch(`${serviceUrl}/health`, {
      method: 'GET',
      headers: { 'Authorization': `Bearer ${identityToken}` },
      signal: controller.signal,
    });
    
    clearTimeout(timeoutId);
    const elapsed = Date.now() - startTime;
    return { success: true, status: response.status, response_time_ms: elapsed };
  } catch (error) {
    const elapsed = Date.now() - startTime;
    if (error instanceof Error && error.name === 'AbortError') {
      // Timeout is OK - service is waking up (cold start)
      return { success: true, status: 0, response_time_ms: elapsed };
    }
    return { success: false, error: error instanceof Error ? error.message : 'unknown', response_time_ms: elapsed };
  }
}

export interface WarmupResult {
  triggered: boolean;
  reason?: string;
  instancesWarmed?: number;
  errors?: number;
  response_times_ms?: number[];
}

/**
 * Warm a Cloud Run service with optional multi-instance support
 * 
 * @param serviceName - Identifier for cooldown tracking (e.g., 'compositor', 'analyzer')
 * @param serviceUrl - Full Cloud Run service URL
 * @param instanceCount - Number of instances to warm in parallel (default: 1)
 * @param cooldownMs - Cooldown period in ms (default: 30000)
 * @param triggerStage - Optional: which pipeline stage triggered this warmup
 * @param projectId - Optional: which project triggered this warmup
 * @returns WarmupResult with status
 * 
 * Features:
 * - Fire-and-forget: never blocks, never throws
 * - Cooldown tracking: prevents 429 spam
 * - Multi-instance: warms multiple instances in parallel for high-variant projects
 * - Enhanced telemetry: tracks response times for cold start detection
 */
export async function warmService(
  serviceName: string,
  serviceUrl: string | undefined,
  instanceCount: number = 1,
  cooldownMs: number = DEFAULT_COOLDOWN_MS,
  triggerStage?: string,
  projectId?: string
): Promise<WarmupResult> {
  // Check if service URL is configured
  if (!serviceUrl) {
    console.log(`[Warmup] ${serviceName}_skipped: URL not configured`);
    // Emit skip telemetry for visibility
    emitWarmupTelemetry(serviceName, 0, 0, 0, cooldownMs, {
      triggered: false,
      skip_reason: 'url_not_configured',
      trigger_stage: triggerStage,
      project_id: projectId,
    });
    return { triggered: false, reason: 'url_not_configured' };
  }
  
  // Get GCP credentials
  const gcpServiceAccountJson = Deno.env.get('GCP_SERVICE_ACCOUNT_JSON');
  if (!gcpServiceAccountJson) {
    console.log(`[Warmup] ${serviceName}_skipped: GCP_SERVICE_ACCOUNT_JSON not configured`);
    emitWarmupTelemetry(serviceName, 0, 0, 0, cooldownMs, {
      triggered: false,
      skip_reason: 'credentials_not_configured',
      trigger_stage: triggerStage,
      project_id: projectId,
    });
    return { triggered: false, reason: 'credentials_not_configured' };
  }
  
  // Check cooldown
  const now = Date.now();
  const lastWarmup = warmupCooldowns.get(serviceName) || 0;
  if (now - lastWarmup < cooldownMs) {
    const remainingMs = cooldownMs - (now - lastWarmup);
    console.log(`[Warmup] ${serviceName}_skipped: cooldown active (${Math.round(remainingMs / 1000)}s remaining)`);
    emitWarmupTelemetry(serviceName, 0, 0, 0, cooldownMs, {
      triggered: false,
      skip_reason: 'cooldown_active',
      cooldown_remaining_ms: remainingMs,
      trigger_stage: triggerStage,
      project_id: projectId,
    });
    return { triggered: false, reason: 'cooldown_active' };
  }
  
  // Update cooldown immediately to prevent concurrent warm-ups
  warmupCooldowns.set(serviceName, now);
  
  try {
    // Get identity token
    const identityToken = await getGCPIdentityToken(gcpServiceAccountJson, serviceUrl);
    
    // Clamp instance count to reasonable limits
    const clampedCount = Math.min(Math.max(1, instanceCount), 15);
    
    // Warm instances in parallel
    const warmupPromises = Array.from({ length: clampedCount }, (_, i) => 
      warmSingleInstance(serviceUrl, identityToken, i)
    );
    
    const results = await Promise.all(warmupPromises);
    const successCount = results.filter(r => r.success).length;
    const errorCount = results.filter(r => !r.success).length;
    const responseTimes = results
      .filter(r => r.response_time_ms !== undefined)
      .map(r => r.response_time_ms!);
    
    console.log(`[Warmup] ${serviceName}_triggered: ${successCount}/${clampedCount} instances warmed${errorCount > 0 ? `, ${errorCount} errors` : ''}`);
    
    // Emit enhanced telemetry for permanent audit trail (fire-and-forget)
    emitWarmupTelemetry(serviceName, clampedCount, successCount, errorCount, cooldownMs, {
      triggered: true,
      trigger_stage: triggerStage,
      project_id: projectId,
      response_times_ms: responseTimes,
      avg_response_ms: responseTimes.length > 0 
        ? Math.round(responseTimes.reduce((a, b) => a + b, 0) / responseTimes.length)
        : null,
      max_response_ms: responseTimes.length > 0 
        ? Math.max(...responseTimes)
        : null,
    });
    
    return { 
      triggered: true, 
      instancesWarmed: successCount,
      errors: errorCount,
      response_times_ms: responseTimes,
    };
  } catch (error) {
    // Never throw - just log and return
    const errorMsg = error instanceof Error ? error.message : 'unknown';
    console.log(`[Warmup] ${serviceName}_error: ${errorMsg}`);
    emitWarmupTelemetry(serviceName, 0, 0, 1, cooldownMs, {
      triggered: false,
      skip_reason: `error: ${errorMsg}`,
      trigger_stage: triggerStage,
      project_id: projectId,
    });
    return { triggered: false, reason: `error: ${errorMsg}` };
  }
}

/**
 * Enhanced telemetry data for warmup events
 */
interface WarmupTelemetryData {
  triggered: boolean;
  skip_reason?: string;
  cooldown_remaining_ms?: number;
  trigger_stage?: string;
  project_id?: string;
  response_times_ms?: number[];
  avg_response_ms?: number | null;
  max_response_ms?: number | null;
}

/**
 * Fire-and-forget telemetry emission for warm-up events
 * Creates permanent audit trail in telemetry_events table
 * Enhanced with response times and trigger context for dashboard
 */
function emitWarmupTelemetry(
  serviceName: string,
  instancesRequested: number,
  instancesWarmed: number,
  errors: number,
  cooldownMs: number,
  extraData: WarmupTelemetryData = { triggered: true }
): void {
  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL');
    const supabaseKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
    if (!supabaseUrl || !supabaseKey) return;
    
    const supabase = createClient(supabaseUrl, supabaseKey);
    supabase.from('telemetry_events').insert({
      event_type: 'warmup',
      event_name: `warmup.${serviceName}`,
      event_data: {
        service: serviceName,
        instances_requested: instancesRequested,
        instances_warmed: instancesWarmed,
        errors: errors,
        cooldown_ms: cooldownMs,
        timestamp: new Date().toISOString(),
        // Enhanced fields for dashboard
        triggered: extraData.triggered,
        skip_reason: extraData.skip_reason || null,
        cooldown_remaining_ms: extraData.cooldown_remaining_ms || null,
        trigger_stage: extraData.trigger_stage || null,
        project_id: extraData.project_id || null,
        response_times_ms: extraData.response_times_ms || null,
        avg_response_ms: extraData.avg_response_ms ?? null,
        max_response_ms: extraData.max_response_ms ?? null,
      }
    }).then(({ error }) => {
      if (!error) {
        console.log(`[Warmup] Telemetry emitted for ${serviceName}`);
      }
    });
  } catch {
    // Silent fail - telemetry should never block
  }
}

/**
 * Convenience function: Warm the video compositor service
 * Uses reduced cooldown (15s) since it's called at multiple stages
 */
export async function warmCompositor(
  instanceCount: number = 1,
  triggerStage?: string,
  projectId?: string
): Promise<WarmupResult> {
  const compositorUrl = Deno.env.get('CLOUD_RUN_COMPOSITOR_URL');
  return warmService('compositor', compositorUrl, instanceCount, COMPOSITOR_COOLDOWN_MS, triggerStage, projectId);
}

/**
 * Convenience function: Warm the video analyzer service
 */
export async function warmAnalyzer(
  instanceCount: number = 1,
  triggerStage?: string,
  projectId?: string
): Promise<WarmupResult> {
  const analyzerUrl = Deno.env.get('CLOUD_RUN_ANALYZER_URL');
  return warmService('analyzer', analyzerUrl, instanceCount, DEFAULT_COOLDOWN_MS, triggerStage, projectId);
}

/**
 * Warm both services in parallel (useful at project creation/upload start)
 */
export async function warmAllServices(
  compositorInstances: number = 1,
  analyzerInstances: number = 1,
  triggerStage?: string,
  projectId?: string
): Promise<{
  compositor: WarmupResult;
  analyzer: WarmupResult;
}> {
  const [compositor, analyzer] = await Promise.all([
    warmCompositor(compositorInstances, triggerStage, projectId),
    warmAnalyzer(analyzerInstances, triggerStage, projectId),
  ]);
  
  return { compositor, analyzer };
}
