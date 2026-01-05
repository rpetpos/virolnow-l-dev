import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

// Allowed origins for CORS
const ALLOWED_ORIGINS = [
  "https://brudehyljuveopcugwxm.lovableproject.com",
  "https://e5e7bbcd-d307-4be3-a53c-b718473cf646.lovableproject.com",
  "https://id-preview--e5e7bbcd-d307-4be3-a53c-b718473cf646.lovable.app",
  "http://localhost:5173",
  "http://localhost:3000",
  "https://viralnow.ai",
  "https://www.viralnow.ai",
  "https://dev.viralnow.ai",
];

function getCorsHeaders(origin: string | null): Record<string, string> {
  const allowedOrigin = origin && ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0];
  return {
    "Access-Control-Allow-Origin": allowedOrigin,
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
  };
}

// Parse IP address from headers, return null if invalid for inet type
function parseIpAddress(req: Request): string | null {
  const forwarded = req.headers.get("x-forwarded-for");
  const cfIp = req.headers.get("cf-connecting-ip");
  
  let ip = cfIp || (forwarded ? forwarded.split(",")[0].trim() : null);
  
  if (!ip) return null;
  
  // Basic validation for IPv4 or IPv6
  const ipv4Regex = /^(\d{1,3}\.){3}\d{1,3}$/;
  const ipv6Regex = /^([0-9a-fA-F]{0,4}:){2,7}[0-9a-fA-F]{0,4}$/;
  
  if (ipv4Regex.test(ip) || ipv6Regex.test(ip)) {
    return ip;
  }
  
  return null;
}

// Non-blocking audit log write
// deno-lint-ignore no-explicit-any
async function writeAuditLog(
  supabase: any,
  params: {
    admin_user_id: string;
    admin_email: string;
    action: string;
    target_type?: string | null;
    target_id?: string | null;
    before_value?: unknown;
    after_value?: unknown;
    reason?: string | null;
    ip_address?: string | null;
    user_agent?: string | null;
  }
): Promise<void> {
  try {
    const { error } = await supabase
      .from("admin_audit")
      .insert({
        admin_user_id: params.admin_user_id,
        admin_email: params.admin_email,
        action: params.action,
        target_type: params.target_type ?? null,
        target_id: params.target_id ?? null,
        before_value: params.before_value ?? null,
        after_value: params.after_value ?? null,
        reason: params.reason ?? null,
        ip_address: params.ip_address ?? null,
        user_agent: params.user_agent ?? null,
      });
    
    if (error) {
      console.error("[admin-api] Audit log insert error:", error);
    }
  } catch (err) {
    console.error("[admin-api] Audit log write failed (non-blocking):", err);
  }
}

// ============================================================================
// PHASE 2: GCP & SCALING ADVISOR HELPERS
// ============================================================================

interface GCPServiceAccount {
  client_email: string;
  private_key: string;
  private_key_id?: string;
  token_uri?: string;
}

// Get GCP identity token for Cloud Run service-to-service auth
async function getGCPIdentityToken(sa: GCPServiceAccount, targetAudience: string): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const header = { alg: "RS256", typ: "JWT", kid: sa.private_key_id };
  const payload = {
    iss: sa.client_email,
    sub: sa.client_email,
    aud: "https://oauth2.googleapis.com/token",
    iat: now,
    exp: now + 3600,
    target_audience: targetAudience,
  };

  // Base64URL encode
  const b64url = (obj: unknown) => {
    const json = JSON.stringify(obj);
    const b64 = btoa(String.fromCharCode(...new TextEncoder().encode(json)));
    return b64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  };

  const headerB64 = b64url(header);
  const payloadB64 = b64url(payload);
  const signingInput = `${headerB64}.${payloadB64}`;

  // Import private key and sign
  const pemContents = sa.private_key
    .replace(/-----BEGIN PRIVATE KEY-----/g, "")
    .replace(/-----END PRIVATE KEY-----/g, "")
    .replace(/\s/g, "");
  const binaryDer = Uint8Array.from(atob(pemContents), (c) => c.charCodeAt(0));

  const privateKey = await crypto.subtle.importKey(
    "pkcs8",
    binaryDer,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"]
  );

  const signature = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    privateKey,
    new TextEncoder().encode(signingInput)
  );

  const sigB64 = btoa(String.fromCharCode(...new Uint8Array(signature)))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");

  const jwt = `${signingInput}.${sigB64}`;

  // Exchange JWT for identity token
  const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: `grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer&assertion=${jwt}`,
  });

  if (!tokenRes.ok) {
    const errText = await tokenRes.text();
    throw new Error(`GCP identity token exchange failed (${tokenRes.status}): ${errText}`);
  }

  const tokenData = await tokenRes.json();
  return tokenData.id_token;
}

// Get GCP access token using service account JWT
async function getGCPAccessToken(sa: GCPServiceAccount): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const header = { alg: "RS256", typ: "JWT" };
  const payload = {
    iss: sa.client_email,
    scope: "https://www.googleapis.com/auth/monitoring.read",
    aud: sa.token_uri || "https://oauth2.googleapis.com/token",
    iat: now,
    exp: now + 3600,
  };

  // Base64URL encode
  const b64url = (obj: unknown) => {
    const json = JSON.stringify(obj);
    const b64 = btoa(String.fromCharCode(...new TextEncoder().encode(json)));
    return b64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  };

  const headerB64 = b64url(header);
  const payloadB64 = b64url(payload);
  const signingInput = `${headerB64}.${payloadB64}`;

  // Import private key and sign
  const pemContents = sa.private_key
    .replace(/-----BEGIN PRIVATE KEY-----/g, "")
    .replace(/-----END PRIVATE KEY-----/g, "")
    .replace(/\s/g, "");
  const binaryDer = Uint8Array.from(atob(pemContents), (c) => c.charCodeAt(0));

  const privateKey = await crypto.subtle.importKey(
    "pkcs8",
    binaryDer,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"]
  );

  const signature = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    privateKey,
    new TextEncoder().encode(signingInput)
  );

  const sigB64 = btoa(String.fromCharCode(...new Uint8Array(signature)))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");

  const jwt = `${signingInput}.${sigB64}`;

  // Exchange JWT for access token
  const tokenRes = await fetch(sa.token_uri || "https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: `grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer&assertion=${jwt}`,
  });

  if (!tokenRes.ok) {
    const errText = await tokenRes.text();
    throw new Error(`GCP token exchange failed (${tokenRes.status}): ${errText}`);
  }

  const tokenData = await tokenRes.json();
  return tokenData.access_token;
}

interface CloudTasksMetrics {
  queue_id: string;
  depth: number | null;
  delay_p99_seconds: number | null;
  error?: string;
}

// Fetch Cloud Monitoring metrics for a Cloud Tasks queue
async function fetchCloudMonitoringMetrics(
  accessToken: string,
  projectId: string,
  location: string,
  queueId: string
): Promise<CloudTasksMetrics> {
  const result: CloudTasksMetrics = {
    queue_id: queueId,
    depth: null,
    delay_p99_seconds: null,
  };

  const now = new Date();
  const fiveMinAgo = new Date(now.getTime() - 5 * 60 * 1000);
  const endTime = now.toISOString();
  const startTime = fiveMinAgo.toISOString();

  const baseUrl = "https://monitoring.googleapis.com/v3";

  try {
    // Fetch queue depth (project_id not needed - scoped in URL path)
    const depthFilter = encodeURIComponent(
      `metric.type="cloudtasks.googleapis.com/queue/depth" ` +
      `AND resource.type="cloud_tasks_queue" ` +
      `AND resource.labels.queue_id="${queueId}" ` +
      `AND resource.labels.location="${location}"`
    );

    const depthUrl = `${baseUrl}/projects/${projectId}/timeSeries?filter=${depthFilter}&interval.startTime=${startTime}&interval.endTime=${endTime}`;

    const depthRes = await fetch(depthUrl, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });

    if (depthRes.ok) {
      const depthData = await depthRes.json();
      if (depthData.timeSeries?.[0]?.points?.[0]?.value?.int64Value !== undefined) {
        result.depth = parseInt(depthData.timeSeries[0].points[0].value.int64Value, 10);
      }
    } else if (depthRes.status === 401 || depthRes.status === 403) {
      result.error = "Permission denied - check monitoring.viewer role";
      return result;
    }

    // Fetch task delay p99 (project_id not needed - scoped in URL path)
    const delayFilter = encodeURIComponent(
      `metric.type="cloudtasks.googleapis.com/queue/task_attempt_delays" ` +
      `AND resource.type="cloud_tasks_queue" ` +
      `AND resource.labels.queue_id="${queueId}" ` +
      `AND resource.labels.location="${location}"`
    );

    const delayUrl = 
      `${baseUrl}/projects/${projectId}/timeSeries?filter=${delayFilter}` +
      `&interval.startTime=${startTime}&interval.endTime=${endTime}` +
      `&aggregation.alignmentPeriod=300s` +
      `&aggregation.perSeriesAligner=ALIGN_PERCENTILE_99`;

    const delayRes = await fetch(delayUrl, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });

    if (delayRes.ok) {
      const delayData = await delayRes.json();
      // Distribution bucket boundaries are in seconds (the metric is in ms)
      if (delayData.timeSeries?.[0]?.points?.[0]?.value?.doubleValue !== undefined) {
        // Value is already aligned to p99, convert from ms to seconds
        result.delay_p99_seconds = delayData.timeSeries[0].points[0].value.doubleValue / 1000;
      } else if (delayData.timeSeries?.[0]?.points?.[0]?.value?.distributionValue) {
        // If we get a distribution, calculate p99 from bucket boundaries
        const dist = delayData.timeSeries[0].points[0].value.distributionValue;
        const p99 = calculateP99FromDistribution(dist);
        result.delay_p99_seconds = p99 !== null ? p99 / 1000 : null;
      }
    }
  } catch (err) {
    console.error(`[fetchCloudMonitoringMetrics] Error for ${queueId}:`, err);
    result.error = err instanceof Error ? err.message : "Unknown error";
  }

  return result;
}

// Calculate p99 from a Cloud Monitoring distribution
function calculateP99FromDistribution(dist: {
  count?: string;
  bucketCounts?: string[];
  bucketOptions?: { exponentialBuckets?: { numFiniteBuckets: number; growthFactor: number; scale: number } };
}): number | null {
  if (!dist.bucketCounts || !dist.count) return null;
  
  const totalCount = parseInt(dist.count, 10);
  if (totalCount === 0) return null;
  
  const p99Index = Math.ceil(totalCount * 0.99);
  let cumulative = 0;
  
  const buckets = dist.bucketCounts.map((c) => parseInt(c, 10));
  
  for (let i = 0; i < buckets.length; i++) {
    cumulative += buckets[i];
    if (cumulative >= p99Index) {
      // Return the bucket boundary (approximate)
      if (dist.bucketOptions?.exponentialBuckets) {
        const { scale, growthFactor } = dist.bucketOptions.exponentialBuckets;
        return scale * Math.pow(growthFactor, i);
      }
      return i * 1000; // Fallback: assume 1s buckets
    }
  }
  
  return null;
}

interface DbSignals {
  oldest_pending_minutes: number | null;
  stuck_total: number;
}

// Get DB signals for the scaling advisor
// deno-lint-ignore no-explicit-any
async function getDbSignalsForAdvisor(supabase: any): Promise<DbSignals> {
  const now = new Date();
  const heartbeatThresholdMinutes = 5;
  const stuckThresholdMinutes = 15;

  // Oldest pending from render_queue
  const { data: oldestPending } = await supabase
    .from("render_queue")
    .select("created_at")
    .eq("status", "pending")
    .order("created_at", { ascending: true })
    .limit(1)
    .maybeSingle();

  const oldest_pending_minutes = oldestPending?.created_at
    ? Math.floor((now.getTime() - new Date(oldestPending.created_at as string).getTime()) / 60000)
    : null;

  // Count stuck jobs (clips + renders with stale heartbeat)
  let stuck_total = 0;

  const { data: stuckClips } = await supabase
    .from("clips")
    .select("id, processing_started_at, created_at, processing_heartbeat_at")
    .in("status", ["analyzing", "processing"])
    .is("cancelled_at", null);

  if (stuckClips) {
    for (const clip of stuckClips as Array<{ id: string; processing_started_at: string | null; created_at: string; processing_heartbeat_at: string | null }>) {
      const startedAt = clip.processing_started_at || clip.created_at;
      const ageMinutes = Math.floor((now.getTime() - new Date(startedAt).getTime()) / 60000);
      if (ageMinutes >= stuckThresholdMinutes) {
        const heartbeatStale = !clip.processing_heartbeat_at ||
          (now.getTime() - new Date(clip.processing_heartbeat_at).getTime()) / 60000 >= heartbeatThresholdMinutes;
        if (heartbeatStale) stuck_total++;
      }
    }
  }

  const { data: stuckRenders } = await supabase
    .from("outputs")
    .select("id, created_at, compositor_heartbeat_at")
    .in("status", ["rendering", "processing"])
    .is("cancelled_at", null);

  if (stuckRenders) {
    for (const render of stuckRenders as Array<{ id: string; created_at: string; compositor_heartbeat_at: string | null }>) {
      const ageMinutes = Math.floor((now.getTime() - new Date(render.created_at).getTime()) / 60000);
      if (ageMinutes >= stuckThresholdMinutes) {
        const heartbeatStale = !render.compositor_heartbeat_at ||
          (now.getTime() - new Date(render.compositor_heartbeat_at).getTime()) / 60000 >= heartbeatThresholdMinutes;
        if (heartbeatStale) stuck_total++;
      }
    }
  }

  return { oldest_pending_minutes, stuck_total };
}

interface ScalingRecommendation {
  id: string;
  title: string;
  why: string;
  when: string;
  severity: "info" | "warn" | "critical";
  hasCommands: boolean;
}

interface AdvisorResult {
  severity: "healthy" | "degraded" | "critical";
  explanation: string;
  recommendations: ScalingRecommendation[];
}

interface AdvisorInput {
  renders_delay_p99_seconds: number | null;
  analysis_delay_p99_seconds: number | null;
  renders_queue_depth: number | null;
  analysis_queue_depth: number | null;
  oldest_pending_minutes: number | null;
  stuck_total: number;
}

// Scaling Advisor: deterministic rules engine
function runScalingAdvisor(input: AdvisorInput): AdvisorResult {
  const recommendations: ScalingRecommendation[] = [];
  // Use string initially then cast at end
  let severityLevel = 0; // 0=healthy, 1=degraded, 2=critical
  const issues: string[] = [];

  // Thresholds from spec
  const RENDERS_WARN = 60;
  const RENDERS_CRITICAL = 180;
  const ANALYSIS_WARN = 120;
  const ANALYSIS_CRITICAL = 300;
  const DB_PENDING_WARN = 20;
  const DB_PENDING_CRITICAL = 45;
  const STUCK_WARN = 1;
  const STUCK_CRITICAL = 3;

  // Check renders queue delay
  if (input.renders_delay_p99_seconds !== null) {
    if (input.renders_delay_p99_seconds >= RENDERS_CRITICAL) {
      severityLevel = 2;
      issues.push(`Renders delay p99 ${Math.round(input.renders_delay_p99_seconds)}s (critical >180s)`);
      recommendations.push({
        id: "warm_compositor",
        title: "Enable warm instances for video-compositor",
        why: `Queue delay at ${Math.round(input.renders_delay_p99_seconds)}s exceeds critical threshold`,
        when: "Immediately - users are experiencing significant delays",
        severity: "critical",
        hasCommands: true,
      });
    } else if (input.renders_delay_p99_seconds >= RENDERS_WARN) {
      if (severityLevel < 1) severityLevel = 1;
      issues.push(`Renders delay p99 ${Math.round(input.renders_delay_p99_seconds)}s (warn >60s)`);
    }
  }

  // Check analysis queue delay
  if (input.analysis_delay_p99_seconds !== null) {
    if (input.analysis_delay_p99_seconds >= ANALYSIS_CRITICAL) {
      severityLevel = 2;
      issues.push(`Analysis delay p99 ${Math.round(input.analysis_delay_p99_seconds)}s (critical >300s)`);
      recommendations.push({
        id: "warm_analyzer",
        title: "Enable warm instances for video-analyzer",
        why: `Queue delay at ${Math.round(input.analysis_delay_p99_seconds)}s exceeds critical threshold`,
        when: "Immediately - clip analysis is backing up",
        severity: "critical",
        hasCommands: true,
      });
    } else if (input.analysis_delay_p99_seconds >= ANALYSIS_WARN) {
      if (severityLevel < 1) severityLevel = 1;
      issues.push(`Analysis delay p99 ${Math.round(input.analysis_delay_p99_seconds)}s (warn >120s)`);
    }
  }

  // Check DB oldest pending
  if (input.oldest_pending_minutes !== null) {
    if (input.oldest_pending_minutes >= DB_PENDING_CRITICAL) {
      severityLevel = 2;
      issues.push(`Oldest pending ${input.oldest_pending_minutes}m (critical >45m)`);
    } else if (input.oldest_pending_minutes >= DB_PENDING_WARN) {
      if (severityLevel < 1) severityLevel = 1;
      issues.push(`Oldest pending ${input.oldest_pending_minutes}m (warn >20m)`);
    }
  }

  // Check stuck jobs
  if (input.stuck_total >= STUCK_CRITICAL) {
    severityLevel = 2;
    issues.push(`${input.stuck_total} stuck jobs (critical >=3)`);
    recommendations.push({
      id: "investigate_stuck",
      title: "Investigate stuck jobs",
      why: `${input.stuck_total} jobs are stuck with stale heartbeats`,
      when: "Immediately - jobs are blocking the queue",
      severity: "critical",
      hasCommands: false,
    });
  } else if (input.stuck_total >= STUCK_WARN) {
    if (severityLevel < 1) severityLevel = 1;
    issues.push(`${input.stuck_total} stuck job(s) (warn >=1)`);
  }

  // Convert level to string
  const severity: "healthy" | "degraded" | "critical" = 
    severityLevel === 2 ? "critical" : severityLevel === 1 ? "degraded" : "healthy";

  // Generate explanation
  let explanation: string;
  if (severity === "healthy") {
    explanation = "All infrastructure metrics within normal parameters.";
  } else if (severity === "degraded") {
    explanation = `Monitoring: ${issues.join(", ")}.`;
  } else {
    explanation = `Action required: ${issues.join(", ")}.`;
  }

  // Add quota recommendation if at scale limits
  if (severity === "critical" && recommendations.some((r) => r.id.startsWith("warm_"))) {
    recommendations.push({
      id: "quota_review",
      title: "Review regional quota",
      why: "Warm instances may hit quota limits if sustained",
      when: "Within 24 hours if situation persists",
      severity: "info",
      hasCommands: false,
    });
  }

  // Add multi-region advisory (informational only)
  if (severity === "critical" && issues.some((i) => i.includes("delay"))) {
    recommendations.push({
      id: "multiregion_advisory",
      title: "Consider multi-region deployment",
      why: "Distributing load across regions can improve resilience",
      when: "Future planning if queue delays persist after scaling",
      severity: "info",
      hasCommands: false,
    });
  }

  return { severity, explanation, recommendations };
}

interface ScalingCommand {
  id: string;
  category: "warm" | "scale" | "quota" | "emergency";
  title: string;
  description: string;
  command: string;
  rollbackCommand?: string;
  warning?: string;
  externalLink?: string;
}

// Generate scaling commands based on advisor recommendations
function generateScalingCommands(
  advisor: AdvisorResult,
  projectId: string,
  location: string
): ScalingCommand[] {
  const commands: ScalingCommand[] = [];

  for (const rec of advisor.recommendations) {
    if (rec.id === "warm_compositor") {
      commands.push({
        id: "warm_compositor",
        category: "warm",
        title: "Enable compositor warm instances",
        description: "Set minimum instances to reduce cold start latency",
        command: `gcloud run services update video-compositor --min-instances=3 --region=${location} --project=${projectId}`,
        rollbackCommand: `gcloud run services update video-compositor --min-instances=0 --region=${location} --project=${projectId}`,
        warning: "Warm instances incur cost even when idle. Remember to rollback after queue normalizes.",
      });
    }

    if (rec.id === "warm_analyzer") {
      commands.push({
        id: "warm_analyzer",
        category: "warm",
        title: "Enable analyzer warm instances",
        description: "Set minimum instances to reduce cold start latency",
        command: `gcloud run services update video-analyzer --min-instances=2 --region=${location} --project=${projectId}`,
        rollbackCommand: `gcloud run services update video-analyzer --min-instances=0 --region=${location} --project=${projectId}`,
        warning: "Warm instances incur cost even when idle. Remember to rollback after queue normalizes.",
      });
    }

    if (rec.id === "quota_review") {
      commands.push({
        id: "quota_review",
        category: "quota",
        title: "Check Cloud Run quota",
        description: "Review current CPU allocation vs limits in us-central1",
        command: `gcloud compute regions describe ${location} --project=${projectId} --format="value(quotas)"`,
        externalLink: `https://console.cloud.google.com/iam-admin/quotas?project=${projectId}&pageState=("allQuotasTable":("f":"%255B%257B_22k_22_3A_22Metric_22_2C_22t_22_3A10_2C_22v_22_3A_22_5C_22cloud_run_5C_22_22%257D%255D"))`,
      });
    }
  }

  return commands;
}

Deno.serve(async (req) => {
  const origin = req.headers.get("origin");
  const corsHeaders = getCorsHeaders(origin);

  // Handle CORS preflight
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  // Only accept POST
  if (req.method !== "POST") {
    return new Response(JSON.stringify({ error: "Method not allowed" }), {
      status: 404,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
  const supabaseServiceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

  // Create service role client for admin operations
  const supabaseAdmin = createClient(supabaseUrl, supabaseServiceKey);

  // Extract JWT from Authorization header
  const authHeader = req.headers.get("authorization");
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    // Return 200 with error flag to avoid triggering error modals in preview
    return new Response(JSON.stringify({ error: "not_authorized", role: null }), {
      status: 200,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  const jwt = authHeader.replace("Bearer ", "");

  // Validate JWT and get user
  const { data: userData, error: userError } = await supabaseAdmin.auth.getUser(jwt);
  if (userError || !userData?.user) {
    console.log("[admin-api] JWT validation failed:", userError?.message);
    // Return 200 with error flag to avoid triggering error modals in preview
    return new Response(JSON.stringify({ error: "not_authorized", role: null }), {
      status: 200,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  const userId = userData.user.id;

  // Check if user has admin role using RPC
  const { data: hasRole, error: roleCheckError } = await supabaseAdmin.rpc("has_admin_role", {
    _user_id: userId,
    _min_role: "viewer",
  });

  if (roleCheckError || !hasRole) {
    console.log("[admin-api] User not admin:", userId, roleCheckError?.message);
    // Return 200 with error flag to avoid triggering error modals in preview
    return new Response(JSON.stringify({ error: "not_admin", role: null }), {
      status: 200,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  // Get the admin's actual role and email from admin_roles
  const { data: adminData, error: adminError } = await supabaseAdmin
    .from("admin_roles")
    .select("role, email")
    .eq("user_id", userId)
    .single();

  if (adminError || !adminData) {
    console.log("[admin-api] Failed to fetch admin role:", adminError?.message);
    return new Response(JSON.stringify({ error: "Not found" }), {
      status: 404,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  const adminRole = adminData.role as "viewer" | "admin" | "super_admin";
  const adminEmail = adminData.email;

  // Parse request body
  let body: { action: string; [key: string]: unknown };
  try {
    body = await req.json();
  } catch {
    return new Response(JSON.stringify({ error: "Invalid JSON" }), {
      status: 400,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  const { action } = body;
  const ipAddress = parseIpAddress(req);
  const userAgent = req.headers.get("user-agent");

  // Audit log helper for this request
  const audit = (params: Omit<Parameters<typeof writeAuditLog>[1], "admin_user_id" | "admin_email" | "ip_address" | "user_agent">) =>
    writeAuditLog(supabaseAdmin, {
      ...params,
      admin_user_id: userId,
      admin_email: adminEmail,
      ip_address: ipAddress,
      user_agent: userAgent,
    });

  try {
    switch (action) {
      case "get_my_role": {
        await audit({ action: "get_my_role" });
        return new Response(JSON.stringify({ role: adminRole, email: adminEmail }), {
          status: 200,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      case "get_flags": {
        const { data: flags, error: flagsError } = await supabaseAdmin
          .from("feature_flags")
          .select("*")
          .order("key", { ascending: true });

        if (flagsError) {
          console.error("[admin-api] get_flags error:", flagsError);
          return new Response(JSON.stringify({ error: "Failed to fetch flags" }), {
            status: 500,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }

        await audit({ action: "get_flags" });
        return new Response(JSON.stringify({ flags }), {
          status: 200,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      case "update_flag": {
        // Only admin or super_admin can update flags
        if (adminRole !== "admin" && adminRole !== "super_admin") {
          return new Response(JSON.stringify({ error: "Insufficient permissions" }), {
            status: 403,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }

        const { flag_key, value, reason } = body as { flag_key?: string; value?: unknown; reason?: string };

        if (!flag_key || typeof flag_key !== "string") {
          return new Response(JSON.stringify({ error: "flag_key is required" }), {
            status: 400,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }

        if (!reason || typeof reason !== "string" || reason.trim() === "") {
          return new Response(JSON.stringify({ error: "reason is required and must be non-empty" }), {
            status: 400,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }

        // Get current flag value (only global flags)
        const { data: currentFlag, error: fetchError } = await supabaseAdmin
          .from("feature_flags")
          .select("*")
          .eq("key", flag_key)
          .eq("scope", "global")
          .is("scope_id", null)
          .single();

        if (fetchError || !currentFlag) {
          return new Response(JSON.stringify({ error: "Flag not found or not a global flag" }), {
            status: 404,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }

        // Update the flag
        const { data: updatedFlag, error: updateError } = await supabaseAdmin
          .from("feature_flags")
          .update({ value, updated_at: new Date().toISOString() })
          .eq("id", currentFlag.id)
          .select()
          .single();

        if (updateError) {
          console.error("[admin-api] update_flag error:", updateError);
          return new Response(JSON.stringify({ error: "Failed to update flag" }), {
            status: 500,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }

        await audit({
          action: "update_flag",
          target_type: "feature_flag",
          target_id: currentFlag.id,
          before_value: currentFlag,
          after_value: updatedFlag,
          reason: reason.trim(),
        });

        return new Response(JSON.stringify({ flag: updatedFlag }), {
          status: 200,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      case "get_prompts": {
        const { data: prompts, error: promptsError } = await supabaseAdmin
          .from("prompt_registry")
          .select("*")
          .order("key", { ascending: true });

        if (promptsError) {
          console.error("[admin-api] get_prompts error:", promptsError);
          return new Response(JSON.stringify({ error: "Failed to fetch prompts" }), {
            status: 500,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }

        await audit({ action: "get_prompts" });
        return new Response(JSON.stringify({ prompts }), {
          status: 200,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      case "get_audit": {
        const limit = typeof body.limit === "number" ? Math.min(body.limit, 1000) : 100;
        const offset = typeof body.offset === "number" ? body.offset : 0;

        const { data: auditLogs, error: auditError } = await supabaseAdmin
          .from("admin_audit")
          .select("*")
          .order("created_at", { ascending: false })
          .range(offset, offset + limit - 1);

        if (auditError) {
          console.error("[admin-api] get_audit error:", auditError);
          return new Response(JSON.stringify({ error: "Failed to fetch audit logs" }), {
            status: 500,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }

        await audit({ action: "get_audit" });
        return new Response(JSON.stringify({ audit: auditLogs }), {
          status: 200,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      case "get_telemetry": {
        const limit = typeof body.limit === "number" ? Math.min(body.limit, 1000) : 100;
        const since = body.since as string | undefined;

        let query = supabaseAdmin
          .from("telemetry_events")
          .select("*")
          .order("created_at", { ascending: false })
          .limit(limit);

        if (since) {
          query = query.gte("created_at", since);
        }

        const { data: telemetry, error: telemetryError } = await query;

        if (telemetryError) {
          console.error("[admin-api] get_telemetry error:", telemetryError);
          return new Response(JSON.stringify({ error: "Failed to fetch telemetry" }), {
            status: 500,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }

        await audit({ action: "get_telemetry" });
        return new Response(JSON.stringify({ telemetry }), {
          status: 200,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      case "get_overview": {
        // Get clip counts by status
        const { data: clipCounts, error: clipError } = await supabaseAdmin
          .from("clips")
          .select("status");

        // Get output counts by status
        const { data: outputCounts, error: outputError } = await supabaseAdmin
          .from("outputs")
          .select("status");

        if (clipError || outputError) {
          console.error("[admin-api] get_overview error:", clipError || outputError);
          return new Response(JSON.stringify({ error: "Failed to fetch overview" }), {
            status: 500,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }

        // Aggregate counts
        const clips = {
          pending: 0,
          analyzing: 0,
          analyzed: 0,
          failed: 0,
          total: clipCounts?.length || 0,
        };
        for (const c of clipCounts || []) {
          if (c.status === "pending" || c.status === "uploaded" || c.status === "queued") clips.pending++;
          else if (c.status === "analyzing" || c.status === "processing") clips.analyzing++;
          else if (c.status === "analyzed" || c.status === "ready") clips.analyzed++;
          else if (c.status === "failed" || c.status === "error") clips.failed++;
        }

        const renders = {
          pending: 0,
          processing: 0,
          ready: 0,
          failed: 0,
          total: outputCounts?.length || 0,
        };
        for (const o of outputCounts || []) {
          if (o.status === "pending" || o.status === "queued") renders.pending++;
          else if (o.status === "rendering" || o.status === "processing") renders.processing++;
          else if (o.status === "ready") renders.ready++;
          else if (o.status === "failed" || o.status === "error" || o.status === "cancelled") renders.failed++;
        }

        await audit({ action: "get_overview" });
        return new Response(JSON.stringify({ clips, renders }), {
          status: 200,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      case "get_users": {
        // Only super_admin can view users
        if (adminRole !== "super_admin") {
          return new Response(JSON.stringify({ error: "Insufficient permissions" }), {
            status: 403,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }

        const { data: users, error: usersError } = await supabaseAdmin
          .from("admin_roles")
          .select("*")
          .order("created_at", { ascending: false });

        if (usersError) {
          console.error("[admin-api] get_users error:", usersError);
          return new Response(JSON.stringify({ error: "Failed to fetch users" }), {
            status: 500,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }

        await audit({ action: "get_users" });
        return new Response(JSON.stringify({ users }), {
          status: 200,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      case "get_live_health": {
        // READ-ONLY: Returns DB-truth health metrics for the dashboard
        const now = new Date();
        const fiveMinutesAgo = new Date(now.getTime() - 5 * 60 * 1000).toISOString();
        const heartbeatThresholdMinutes = 5;
        const stuckThresholdMinutes = 15;

        try {
          // Active clips: in-progress + fresh heartbeat within 5 min
          // NULL heartbeats do NOT count as active
          const { count: activeClips, error: activeClipsError } = await supabaseAdmin
            .from("clips")
            .select("*", { count: "exact", head: true })
            .in("status", ["analyzing", "processing"])
            .is("cancelled_at", null)
            .not("processing_heartbeat_at", "is", null)
            .gte("processing_heartbeat_at", fiveMinutesAgo);

          if (activeClipsError) {
            console.error("[admin-api] get_live_health activeClips error:", activeClipsError);
          }

          // Active renders: in-progress + fresh heartbeat within 5 min
          // NULL heartbeats do NOT count as active
          const { count: activeRenders, error: activeRendersError } = await supabaseAdmin
            .from("outputs")
            .select("*", { count: "exact", head: true })
            .in("status", ["rendering", "processing"])
            .is("cancelled_at", null)
            .not("compositor_heartbeat_at", "is", null)
            .gte("compositor_heartbeat_at", fiveMinutesAgo);

          if (activeRendersError) {
            console.error("[admin-api] get_live_health activeRenders error:", activeRendersError);
          }

          // Queued renders from render_queue (authoritative)
          const { count: queuedRenders, error: queuedRendersError } = await supabaseAdmin
            .from("render_queue")
            .select("*", { count: "exact", head: true })
            .eq("status", "pending");

          if (queuedRendersError) {
            console.error("[admin-api] get_live_health queuedRenders error:", queuedRendersError);
          }

          // Shared constant for orphan threshold (1 hour)
          const ORPHAN_THRESHOLD_HOURS = 1;
          const orphanThresholdCutoff = new Date(now.getTime() - ORPHAN_THRESHOLD_HOURS * 60 * 60 * 1000).toISOString();
          
          // Parse include_orphans param (default true for backward compat)
          const includeOrphans = body.include_orphans !== false;

          // Queued clips: pending/queued (any age) + uploaded that are FRESH (< 1 hour)
          // This EXCLUDES orphaned uploads by definition
          const { count: pendingQueuedClips, error: pendingQueuedError } = await supabaseAdmin
            .from("clips")
            .select("*", { count: "exact", head: true })
            .in("status", ["pending", "queued"])
            .is("cancelled_at", null);

          if (pendingQueuedError) {
            console.error("[admin-api] get_live_health pendingQueuedClips error:", pendingQueuedError);
          }

          // Fresh uploaded clips (less than 1 hour old) - still waiting to start
          const { count: freshUploadedClips, error: freshUploadedError } = await supabaseAdmin
            .from("clips")
            .select("*", { count: "exact", head: true })
            .eq("status", "uploaded")
            .is("cancelled_at", null)
            .gte("created_at", orphanThresholdCutoff);

          if (freshUploadedError) {
            console.error("[admin-api] get_live_health freshUploadedClips error:", freshUploadedError);
          }

          // Corrected queued_clips: excludes orphaned by definition
          const queuedClipsCount = (pendingQueuedClips ?? 0) + (freshUploadedClips ?? 0);

          // Oldest pending from render_queue
          const { data: oldestPending, error: oldestPendingError } = await supabaseAdmin
            .from("render_queue")
            .select("created_at")
            .eq("status", "pending")
            .order("created_at", { ascending: true })
            .limit(1)
            .maybeSingle();

          if (oldestPendingError) {
            console.error("[admin-api] get_live_health oldestPending error:", oldestPendingError);
          }

          // Stuck clips: in-progress + age > 15m + (no heartbeat OR stale heartbeat)
          let stuckClipsCount = 0;
          const { data: potentialStuckClips, error: stuckClipsError } = await supabaseAdmin
            .from("clips")
            .select("id, processing_started_at, created_at, processing_heartbeat_at")
            .in("status", ["analyzing", "processing"])
            .is("cancelled_at", null);

          if (!stuckClipsError && potentialStuckClips) {
            for (const clip of potentialStuckClips) {
              const startedAt = clip.processing_started_at || clip.created_at;
              const startedDate = new Date(startedAt);
              const ageMinutes = Math.floor((now.getTime() - startedDate.getTime()) / 60000);
              
              if (ageMinutes >= stuckThresholdMinutes) {
                const heartbeatStale = !clip.processing_heartbeat_at || 
                  (now.getTime() - new Date(clip.processing_heartbeat_at).getTime()) / 60000 >= heartbeatThresholdMinutes;
                
                if (heartbeatStale) {
                  stuckClipsCount++;
                }
              }
            }
          }

          // Stuck renders: in-progress + age > 15m + (no heartbeat OR stale heartbeat)
          let stuckRendersCount = 0;
          const { data: potentialStuckRenders, error: stuckRendersError } = await supabaseAdmin
            .from("outputs")
            .select("id, created_at, compositor_heartbeat_at")
            .in("status", ["rendering", "processing"])
            .is("cancelled_at", null);

          if (!stuckRendersError && potentialStuckRenders) {
            for (const render of potentialStuckRenders) {
              const startedDate = new Date(render.created_at);
              const ageMinutes = Math.floor((now.getTime() - startedDate.getTime()) / 60000);
              
              if (ageMinutes >= stuckThresholdMinutes) {
                const heartbeatStale = !render.compositor_heartbeat_at || 
                  (now.getTime() - new Date(render.compositor_heartbeat_at).getTime()) / 60000 >= heartbeatThresholdMinutes;
                
                if (heartbeatStale) {
                  stuckRendersCount++;
                }
              }
            }
          }

          // Orphaned uploads: computed only when includeOrphans is true
          // Using the same orphanThresholdCutoff for zero overlap guarantee
          let orphanedUploadsCount: number | null = null;
          if (includeOrphans) {
            const { data: uploadedClips, error: uploadedClipsError } = await supabaseAdmin
              .from("clips")
              .select("id")
              .eq("status", "uploaded")
              .is("cancelled_at", null)
              .lt("created_at", orphanThresholdCutoff);

            if (!uploadedClipsError && uploadedClips && uploadedClips.length > 0) {
              // Check which of these have NO analysis record
              const clipIds = uploadedClips.map(c => c.id);
              const { data: analysisRecords, error: analysisError } = await supabaseAdmin
                .from("clip_analysis")
                .select("clip_id")
                .in("clip_id", clipIds);

              if (!analysisError) {
                const analyzedIds = new Set((analysisRecords || []).map(a => a.clip_id));
                orphanedUploadsCount = clipIds.filter(id => !analyzedIds.has(id)).length;
              } else {
                orphanedUploadsCount = 0;
              }
            } else {
              orphanedUploadsCount = 0;
            }
          }

          const oldestPendingMinutes = oldestPending?.created_at
            ? Math.floor((now.getTime() - new Date(oldestPending.created_at).getTime()) / 60000)
            : null;

          await audit({ action: "get_live_health" });
          return new Response(JSON.stringify({
            as_of: now.toISOString(),
            active_clips: activeClips ?? 0,
            active_renders: activeRenders ?? 0,
            queued_clips: queuedClipsCount,
            queued_renders: queuedRenders ?? 0,
            queued_total: queuedClipsCount + (queuedRenders ?? 0),
            oldest_pending_minutes: oldestPendingMinutes,
            stuck_clips: stuckClipsCount,
            stuck_renders: stuckRendersCount,
            stuck_total: stuckClipsCount + stuckRendersCount,
            orphaned_uploads: orphanedUploadsCount,
          }), {
            status: 200,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        } catch (err) {
          console.error("[admin-api] get_live_health unexpected error:", err);
          return new Response(JSON.stringify({ error: "Failed to fetch live health" }), {
            status: 500,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }
      }

      case "get_stuck_jobs": {
        // Read-only: Find jobs stuck in progress states with stale timestamps
        const stuckThresholdMinutes = 15;
        const heartbeatThresholdMinutes = 5;
        const now = new Date();
        
        const stuckJobs: Array<{
          id: string;
          project_id: string;
          status: string;
          started_at: string;
          heartbeat_at: string | null;
          age_minutes: number;
          type: "clip" | "render";
        }> = [];

        // Find stuck clips: in-progress status + stale timestamps
        const { data: stuckClips, error: clipError } = await supabaseAdmin
          .from("clips")
          .select("id, project_id, status, processing_started_at, processing_heartbeat_at, created_at")
          .in("status", ["analyzing", "processing"])
          .is("cancelled_at", null);

        if (!clipError && stuckClips) {
          for (const clip of stuckClips) {
            const startedAt = clip.processing_started_at || clip.created_at;
            const heartbeatAt = clip.processing_heartbeat_at;
            const startedDate = new Date(startedAt);
            const ageMinutes = Math.floor((now.getTime() - startedDate.getTime()) / 60000);
            
            // Stuck if: started > threshold AND (no heartbeat OR stale heartbeat)
            if (ageMinutes >= stuckThresholdMinutes) {
              const heartbeatStale = !heartbeatAt || 
                (now.getTime() - new Date(heartbeatAt).getTime()) / 60000 >= heartbeatThresholdMinutes;
              
              if (heartbeatStale) {
                stuckJobs.push({
                  id: clip.id,
                  project_id: clip.project_id,
                  status: clip.status,
                  started_at: startedAt,
                  heartbeat_at: heartbeatAt,
                  age_minutes: ageMinutes,
                  type: "clip",
                });
              }
            }
          }
        }

        // Find stuck renders: in-progress status + stale timestamps
        const { data: stuckRenders, error: renderError } = await supabaseAdmin
          .from("outputs")
          .select("id, edit_plan_id, status, created_at, compositor_heartbeat_at")
          .in("status", ["rendering", "processing"])
          .is("cancelled_at", null);

        if (!renderError && stuckRenders) {
          for (const render of stuckRenders) {
            const startedAt = render.created_at;
            const heartbeatAt = render.compositor_heartbeat_at;
            const startedDate = new Date(startedAt);
            const ageMinutes = Math.floor((now.getTime() - startedDate.getTime()) / 60000);
            
            if (ageMinutes >= stuckThresholdMinutes) {
              const heartbeatStale = !heartbeatAt || 
                (now.getTime() - new Date(heartbeatAt).getTime()) / 60000 >= heartbeatThresholdMinutes;
              
              if (heartbeatStale) {
                // Need to get project_id via edit_plan
                const { data: editPlan } = await supabaseAdmin
                  .from("edit_plans")
                  .select("project_id")
                  .eq("id", render.edit_plan_id)
                  .single();
                
                stuckJobs.push({
                  id: render.id,
                  project_id: editPlan?.project_id || "",
                  status: render.status,
                  started_at: startedAt,
                  heartbeat_at: heartbeatAt,
                  age_minutes: ageMinutes,
                  type: "render",
                });
              }
            }
          }
        }

        // Sort by age descending (oldest first)
        stuckJobs.sort((a, b) => b.age_minutes - a.age_minutes);

        await audit({ action: "get_stuck_jobs" });
        return new Response(JSON.stringify({ stuck_jobs: stuckJobs }), {
          status: 200,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      case "get_orphaned_uploads": {
        // Read-only: Fetch orphaned uploads for drilldown view
        const ORPHAN_THRESHOLD_HOURS = 1;
        const CANDIDATE_CAP = 500;
        const now = new Date();
        const orphanThresholdCutoff = new Date(now.getTime() - ORPHAN_THRESHOLD_HOURS * 60 * 60 * 1000).toISOString();

        // Fetch oldest candidates up to cap
        const { data: candidates, error: candidatesError } = await supabaseAdmin
          .from("clips")
          .select("id, project_id, original_filename, created_at")
          .eq("status", "uploaded")
          .is("cancelled_at", null)
          .lt("created_at", orphanThresholdCutoff)
          .order("created_at", { ascending: true })
          .limit(CANDIDATE_CAP);

        if (candidatesError) {
          console.error("[admin-api] get_orphaned_uploads candidates error:", candidatesError);
          return new Response(JSON.stringify({ error: "Failed to fetch orphaned uploads" }), {
            status: 500,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }

        if (!candidates || candidates.length === 0) {
          await audit({ action: "get_orphaned_uploads" });
          return new Response(JSON.stringify({
            orphaned_uploads: [],
            candidate_count: 0,
            returned_count: 0,
            has_more_candidates: false,
          }), {
            status: 200,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }

        // Check which have NO analysis record
        const clipIds = candidates.map(c => c.id);
        const { data: analysisRecords, error: analysisError } = await supabaseAdmin
          .from("clip_analysis")
          .select("clip_id")
          .in("clip_id", clipIds);

        if (analysisError) {
          console.error("[admin-api] get_orphaned_uploads analysis error:", analysisError);
          return new Response(JSON.stringify({ error: "Failed to check analysis records" }), {
            status: 500,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }

        const analyzedIds = new Set((analysisRecords || []).map(a => a.clip_id));
        const orphaned = candidates
          .filter(c => !analyzedIds.has(c.id))
          .map(c => ({
            id: c.id,
            project_id: c.project_id,
            original_filename: c.original_filename || c.id,
            created_at: c.created_at,
            age_hours: Math.floor((now.getTime() - new Date(c.created_at).getTime()) / (60 * 60 * 1000)),
          }));

        await audit({ action: "get_orphaned_uploads" });
        return new Response(JSON.stringify({
          orphaned_uploads: orphaned,
          candidate_count: candidates.length,
          returned_count: orphaned.length,
          has_more_candidates: candidates.length === CANDIDATE_CAP,
        }), {
          status: 200,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      case "get_telemetry_gaps": {
        // Redesigned: Returns only TRULY STUCK items (15+ minutes in-progress status)
        // with human-readable context (project name, user email, filename/variant label)
        const twentyFourHoursAgo = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
        const stuckThresholdMinutes = 15;
        const now = Date.now();
        
        // Get all lifecycle events from last 24h
        const { data: lifecycleEvents, error: lifecycleError } = await supabaseAdmin
          .from("telemetry_events")
          .select("id, created_at, event_name, event_data, terminal_key")
          .eq("event_type", "lifecycle")
          .gte("created_at", twentyFourHoursAgo)
          .order("created_at", { ascending: true });

        if (lifecycleError) {
          console.error("[admin-api] get_telemetry_gaps lifecycle error:", lifecycleError);
          return new Response(JSON.stringify({ error: "Failed to fetch lifecycle events" }), {
            status: 500,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }

        // Build maps of started jobs and terminal jobs
        interface StartedJob {
          correlation_id: string;
          correlation_type: string;
          started_at: string;
          project_id?: string;
        }
        
        const startedJobs = new Map<string, StartedJob>();
        const terminalJobs = new Set<string>();

        for (const evt of lifecycleEvents || []) {
          const data = evt.event_data as {
            correlation_id?: string;
            correlation_type?: string;
            is_terminal?: boolean;
            project_id?: string;
          } | null;

          if (!data?.correlation_id || !data?.correlation_type) continue;
          
          const key = `${data.correlation_type}:${data.correlation_id}`;
          
          if (evt.event_name.endsWith('.started')) {
            startedJobs.set(key, {
              correlation_id: data.correlation_id,
              correlation_type: data.correlation_type,
              started_at: evt.created_at,
              project_id: data.project_id,
            });
          }
          
          if (data.is_terminal || evt.terminal_key) {
            terminalJobs.add(key);
          }
        }

        // Find jobs that started but have no terminal event
        const missingTerminal: StartedJob[] = [];
        for (const [key, job] of startedJobs) {
          if (!terminalJobs.has(key)) {
            missingTerminal.push(job);
          }
        }

        // Define in-progress statuses for each type
        const clipInProgressStatuses = ['analyzing', 'processing', 'queued', 'pending', 'uploaded'];
        const renderInProgressStatuses = ['rendering', 'processing', 'pending', 'queued'];
        const jobInProgressStatuses = ['pending', 'processing', 'running'];

        // Batch lookup by type for efficiency
        const clipIds = missingTerminal.filter(j => j.correlation_type === 'clip').map(j => j.correlation_id);
        const renderIds = missingTerminal.filter(j => j.correlation_type === 'render').map(j => j.correlation_id);

        // Fetch clips with full details for human-readable display
        interface ClipInfo { 
          id: string; 
          status: string; 
          project_id: string; 
          original_filename: string;
        }
        let clipData: Record<string, ClipInfo> = {};
        if (clipIds.length > 0) {
          const { data: clips } = await supabaseAdmin
            .from("clips")
            .select("id, status, project_id, original_filename")
            .in("id", clipIds);
          for (const c of clips || []) {
            clipData[c.id] = { 
              id: c.id, 
              status: c.status, 
              project_id: c.project_id,
              original_filename: c.original_filename || c.id,
            };
          }
        }

        // Fetch renders with full details
        interface RenderInfo { 
          id: string; 
          status: string; 
          project_id: string | null;
          variant_label: string | null;
        }
        let renderData: Record<string, RenderInfo> = {};
        if (renderIds.length > 0) {
          const { data: outputs } = await supabaseAdmin
            .from("outputs")
            .select("id, status, edit_plan_id")
            .in("id", renderIds);
          
          const editPlanIds = (outputs || []).map(o => o.edit_plan_id);
          let editPlanInfo: Record<string, { project_id: string; variant_label: string | null }> = {};
          if (editPlanIds.length > 0) {
            const { data: editPlans } = await supabaseAdmin
              .from("edit_plans")
              .select("id, project_id, variant_label")
              .in("id", editPlanIds);
            for (const ep of editPlans || []) {
              editPlanInfo[ep.id] = { 
                project_id: ep.project_id, 
                variant_label: ep.variant_label 
              };
            }
          }
          for (const o of outputs || []) {
            const planInfo = editPlanInfo[o.edit_plan_id];
            renderData[o.id] = { 
              id: o.id,
              status: o.status, 
              project_id: planInfo?.project_id || null,
              variant_label: planInfo?.variant_label || null,
            };
          }
        }

        // Collect all project IDs we need to look up
        const allProjectIds = new Set<string>();
        for (const clip of Object.values(clipData)) {
          if (clip.project_id) allProjectIds.add(clip.project_id);
        }
        for (const render of Object.values(renderData)) {
          if (render.project_id) allProjectIds.add(render.project_id);
        }

        // Fetch project names and user_ids
        interface ProjectInfo { name: string; user_id: string }
        let projectInfo: Record<string, ProjectInfo> = {};
        if (allProjectIds.size > 0) {
          const { data: projects } = await supabaseAdmin
            .from("projects")
            .select("id, name, user_id")
            .in("id", Array.from(allProjectIds));
          for (const p of projects || []) {
            projectInfo[p.id] = { name: p.name, user_id: p.user_id };
          }
        }

        // Collect all user_ids we need to look up
        const allUserIds = new Set<string>();
        for (const proj of Object.values(projectInfo)) {
          allUserIds.add(proj.user_id);
        }

        // Fetch user emails
        let userEmails: Record<string, string> = {};
        for (const userId of allUserIds) {
          try {
            const { data: userData } = await supabaseAdmin.auth.admin.getUserById(userId);
            if (userData?.user?.email) {
              userEmails[userId] = userData.user.email;
            }
          } catch (e) {
            console.error("[admin-api] get_telemetry_gaps user lookup error:", e);
          }
        }

        // Build stuck items with full human-readable context
        interface StuckItem {
          type: 'clip' | 'render';
          id: string;
          display_name: string;
          project_name: string;
          project_id: string;
          user_email: string;
          status: string;
          stuck_for_minutes: number;
          stuck_for_display: string;
          started_at: string;
        }

        const stuckItems: StuckItem[] = [];

        // Helper to format stuck time
        const formatStuckTime = (minutes: number): string => {
          if (minutes < 60) return `${minutes}m`;
          const hours = Math.floor(minutes / 60);
          const mins = minutes % 60;
          if (hours < 24) return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
          const days = Math.floor(hours / 24);
          return `${days}d ${hours % 24}h`;
        };

        for (const job of missingTerminal) {
          const ageMinutes = Math.floor((now - new Date(job.started_at).getTime()) / (60 * 1000));
          
          // Only include items that are 15+ minutes old
          if (ageMinutes < stuckThresholdMinutes) continue;

          if (job.correlation_type === 'clip') {
            const clip = clipData[job.correlation_id];
            if (!clip) continue;
            
            // Only include if still in-progress status
            if (!clipInProgressStatuses.includes(clip.status)) continue;
            
            const proj = projectInfo[clip.project_id];
            const userEmail = proj ? (userEmails[proj.user_id] || 'Unknown user') : 'Unknown user';
            
            stuckItems.push({
              type: 'clip',
              id: clip.id,
              display_name: clip.original_filename,
              project_name: proj?.name || 'Unknown project',
              project_id: clip.project_id,
              user_email: userEmail,
              status: clip.status,
              stuck_for_minutes: ageMinutes,
              stuck_for_display: formatStuckTime(ageMinutes),
              started_at: job.started_at,
            });
          } else if (job.correlation_type === 'render') {
            const render = renderData[job.correlation_id];
            if (!render || !render.project_id) continue;
            
            // Only include if still in-progress status
            if (!renderInProgressStatuses.includes(render.status)) continue;
            
            const proj = projectInfo[render.project_id];
            const userEmail = proj ? (userEmails[proj.user_id] || 'Unknown user') : 'Unknown user';
            
            stuckItems.push({
              type: 'render',
              id: render.id,
              display_name: render.variant_label || 'Render',
              project_name: proj?.name || 'Unknown project',
              project_id: render.project_id,
              user_email: userEmail,
              status: render.status,
              stuck_for_minutes: ageMinutes,
              stuck_for_display: formatStuckTime(ageMinutes),
              started_at: job.started_at,
            });
          }
          // Skip 'job' and 'plan' types as they're internal and not user-facing
        }

        // Sort by age descending (oldest/most critical first)
        stuckItems.sort((a, b) => b.stuck_for_minutes - a.stuck_for_minutes);

        // Build summary
        const summary = {
          total: stuckItems.length,
          clips: stuckItems.filter(s => s.type === 'clip').length,
          renders: stuckItems.filter(s => s.type === 'render').length,
        };

        await audit({ action: "get_telemetry_gaps" });
        return new Response(JSON.stringify({ stuck_items: stuckItems, summary }), {
          status: 200,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      case "lookup_user": {
        const { email } = body as { email?: string };
        
        if (!email || typeof email !== "string" || !email.includes("@")) {
          return new Response(JSON.stringify({ error: "Valid email is required" }), {
            status: 400,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }

        // Find user by email using admin API
        const { data: authUsers, error: authError } = await supabaseAdmin.auth.admin.listUsers({
          page: 1,
          perPage: 50,
        });

        if (authError) {
          console.error("[admin-api] lookup_user auth error:", authError);
          return new Response(JSON.stringify({ error: "Failed to search users" }), {
            status: 500,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }

        // Filter by email (case-insensitive)
        const matchedUser = authUsers.users.find(
          (u) => u.email?.toLowerCase() === email.toLowerCase()
        );

        if (!matchedUser) {
          await audit({ action: "lookup_user", target_type: "user", target_id: email });
          return new Response(JSON.stringify({ user: null, projects: [] }), {
            status: 200,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }

        // Get all projects for this user
        const { data: projects, error: projectsError } = await supabaseAdmin
          .from("projects")
          .select("id, name, created_at, updated_at")
          .eq("user_id", matchedUser.id)
          .order("created_at", { ascending: false });

        if (projectsError) {
          console.error("[admin-api] lookup_user projects error:", projectsError);
          return new Response(JSON.stringify({ error: "Failed to fetch projects" }), {
            status: 500,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }

        // Get clips for all projects
        const projectIds = projects?.map((p) => p.id) || [];
        
        const { data: allClips } = projectIds.length > 0
          ? await supabaseAdmin.from("clips").select("project_id, status").in("project_id", projectIds)
          : { data: [] };

        // Get outputs via edit_plans
        const { data: editPlans } = projectIds.length > 0
          ? await supabaseAdmin.from("edit_plans").select("id, project_id").in("project_id", projectIds)
          : { data: [] };
        
        const editPlanIds = editPlans?.map((ep) => ep.id) || [];
        const editPlanToProject = new Map(editPlans?.map((ep) => [ep.id, ep.project_id]) || []);

        const { data: allOutputs } = editPlanIds.length > 0
          ? await supabaseAdmin.from("outputs").select("edit_plan_id, status").in("edit_plan_id", editPlanIds)
          : { data: [] };

        // Get jobs for all projects
        const { data: allJobs } = projectIds.length > 0
          ? await supabaseAdmin.from("jobs").select("project_id, status").in("project_id", projectIds)
          : { data: [] };

        // Build per-project summaries
        const projectSummaries = (projects || []).map((project) => {
          const clips = (allClips || []).filter((c) => c.project_id === project.id);
          const outputs = (allOutputs || []).filter((o) => editPlanToProject.get(o.edit_plan_id) === project.id);
          const jobs = (allJobs || []).filter((j) => j.project_id === project.id);

          const clipsByStatus: Record<string, number> = {};
          for (const c of clips) {
            clipsByStatus[c.status] = (clipsByStatus[c.status] || 0) + 1;
          }

          const rendersByStatus: Record<string, number> = {};
          for (const o of outputs) {
            rendersByStatus[o.status] = (rendersByStatus[o.status] || 0) + 1;
          }

          const jobsByStatus: Record<string, number> = {};
          for (const j of jobs) {
            jobsByStatus[j.status] = (jobsByStatus[j.status] || 0) + 1;
          }

          return {
            id: project.id,
            name: project.name,
            created_at: project.created_at,
            updated_at: project.updated_at,
            clips: { total: clips.length, by_status: clipsByStatus },
            renders: { total: outputs.length, by_status: rendersByStatus },
            jobs: { total: jobs.length, by_status: jobsByStatus },
          };
        });

        await audit({ action: "lookup_user", target_type: "user", target_id: matchedUser.id });
        return new Response(JSON.stringify({
          user: {
            id: matchedUser.id,
            email: matchedUser.email,
            created_at: matchedUser.created_at,
            last_sign_in_at: matchedUser.last_sign_in_at,
          },
          projects: projectSummaries,
        }), {
          status: 200,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      case "get_user_experience_db": {
        // DATABASE-TRUTH User Experience Metrics
        // Queries actual clips and outputs tables instead of telemetry events
        const timeRangeHours = typeof body.hours === 'number' ? body.hours : 24;
        const now = new Date();
        const cutoff = new Date(now.getTime() - timeRangeHours * 60 * 60 * 1000).toISOString();

        try {
          // Query clips created in time range
          const { data: clips, error: clipsError } = await supabaseAdmin
            .from("clips")
            .select("id, status, processing_attempt, created_at, updated_at")
            .gte("created_at", cutoff);

          if (clipsError) {
            console.error("[admin-api] get_user_experience_db clips error:", clipsError);
          }

          // Query outputs created in time range
          const { data: outputs, error: outputsError } = await supabaseAdmin
            .from("outputs")
            .select("id, status, created_at, updated_at, cancelled_at")
            .gte("created_at", cutoff);

          if (outputsError) {
            console.error("[admin-api] get_user_experience_db outputs error:", outputsError);
          }

          // Calculate clip stats from DB truth
          const clipStats = {
            total: clips?.length || 0,
            analyzed: clips?.filter(c => c.status === 'analyzed').length || 0,
            failed: clips?.filter(c => c.status === 'failed').length || 0,
            in_progress: clips?.filter(c => ['analyzing', 'processing', 'queued', 'pending', 'uploaded'].includes(c.status)).length || 0,
            retried: clips?.filter(c => (c.processing_attempt || 0) > 1).length || 0,
          };

          // Calculate render stats from DB truth
          const renderStats = {
            total: outputs?.length || 0,
            ready: outputs?.filter(o => o.status === 'ready').length || 0,
            failed: outputs?.filter(o => o.status === 'failed').length || 0,
            cancelled: outputs?.filter(o => o.status === 'cancelled' || o.cancelled_at).length || 0,
            in_progress: outputs?.filter(o => ['rendering', 'processing', 'pending', 'queued'].includes(o.status)).length || 0,
          };

          // Calculate combined metrics
          const clipCompleted = clipStats.analyzed + clipStats.failed;
          const renderCompleted = renderStats.ready + renderStats.failed + renderStats.cancelled;
          const totalCompleted = clipCompleted + renderCompleted;
          const totalSuccess = clipStats.analyzed + renderStats.ready;
          const totalFailed = clipStats.failed + renderStats.failed;

          // ===== TIMING METRICS (P50/P95 from actual DB timestamps) =====
          const clipTimes: number[] = [];
          const renderTimes: number[] = [];
          
          for (const c of clips || []) {
            if (c.status === 'analyzed' && c.updated_at && c.created_at) {
              const duration = new Date(c.updated_at).getTime() - new Date(c.created_at).getTime();
              if (duration > 0) clipTimes.push(duration);
            }
          }
          for (const o of outputs || []) {
            if (o.status === 'ready' && o.updated_at && o.created_at) {
              const duration = new Date(o.updated_at).getTime() - new Date(o.created_at).getTime();
              if (duration > 0) renderTimes.push(duration);
            }
          }

          // Combined processing times for overall median
          const allTimes = [...clipTimes, ...renderTimes].sort((a, b) => a - b);
          const medianMs = allTimes.length > 0 ? allTimes[Math.floor(allTimes.length / 2)] : null;

          // Calculate P50/P95 for clips
          clipTimes.sort((a, b) => a - b);
          const clipP50 = clipTimes.length > 0 ? clipTimes[Math.floor(clipTimes.length * 0.5)] : null;
          const clipP95 = clipTimes.length > 0 ? clipTimes[Math.floor(clipTimes.length * 0.95)] : null;

          // Calculate P50/P95 for renders
          renderTimes.sort((a, b) => a - b);
          const renderP50 = renderTimes.length > 0 ? renderTimes[Math.floor(renderTimes.length * 0.5)] : null;
          const renderP95 = renderTimes.length > 0 ? renderTimes[Math.floor(renderTimes.length * 0.95)] : null;

          // ===== COST METRICS (from actual DB timestamps) =====
          let wastedComputeMs = 0;
          let successfulComputeMs = 0;

          // Failed/cancelled clips = wasted compute
          for (const c of clips || []) {
            if (c.updated_at && c.created_at) {
              const duration = new Date(c.updated_at).getTime() - new Date(c.created_at).getTime();
              if (duration > 0) {
                if (c.status === 'failed') {
                  wastedComputeMs += duration;
                } else if (c.status === 'analyzed') {
                  successfulComputeMs += duration;
                }
              }
            }
          }

          // Failed/cancelled outputs = wasted compute
          for (const o of outputs || []) {
            if (o.updated_at && o.created_at) {
              const duration = new Date(o.updated_at).getTime() - new Date(o.created_at).getTime();
              if (duration > 0) {
                if (o.status === 'failed' || o.status === 'cancelled' || o.cancelled_at) {
                  wastedComputeMs += duration;
                } else if (o.status === 'ready') {
                  successfulComputeMs += duration;
                }
              }
            }
          }

          const totalComputeMs = wastedComputeMs + successfulComputeMs;
          const efficiencyPercent = totalComputeMs > 0
            ? Math.round((successfulComputeMs / totalComputeMs) * 100)
            : null;

          // Calculate rates (avoid division by zero)
          const successRate = totalCompleted > 0
            ? Math.round((totalSuccess / totalCompleted) * 1000) / 10
            : null;
          const failureRate = totalCompleted > 0
            ? Math.round((totalFailed / totalCompleted) * 1000) / 10
            : null;
          // Retry rate based on completed clips only
          const retryRate = clipCompleted > 0
            ? Math.round((clipStats.retried / clipCompleted) * 1000) / 10
            : null;

          await audit({ action: "get_user_experience_db" });
          return new Response(JSON.stringify({
            as_of: now.toISOString(),
            time_range_hours: timeRangeHours,
            clips: clipStats,
            renders: renderStats,
            summary: {
              total_completed: totalCompleted,
              total_success: totalSuccess,
              total_failed: totalFailed,
              total_cancelled: renderStats.cancelled,
              total_in_progress: clipStats.in_progress + renderStats.in_progress,
              success_rate: successRate,
              failure_rate: failureRate,
              retry_rate: retryRate,
              retried_count: clipStats.retried,
              median_processing_ms: medianMs,
            },
            // NEW: P50/P95 timing from database-truth
            timing: {
              analysis_p50_ms: clipP50,
              analysis_p95_ms: clipP95,
              render_p50_ms: renderP50,
              render_p95_ms: renderP95,
            },
            // NEW: Cost metrics from database-truth
            cost: {
              wasted_compute_ms: wastedComputeMs,
              total_compute_ms: totalComputeMs,
              efficiency_percent: efficiencyPercent,
              has_data: totalComputeMs > 0,
            },
            data_source: "database",
          }), {
            status: 200,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        } catch (err) {
          console.error("[admin-api] get_user_experience_db unexpected error:", err);
          return new Response(JSON.stringify({ error: "Failed to fetch user experience metrics" }), {
            status: 500,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }
      }

      case "backfill_terminal_events": {
        // One-time backfill of terminal events for historical data
        // Only super_admin can run this
        if (adminRole !== "super_admin") {
          return new Response(JSON.stringify({ error: "Insufficient permissions - super_admin required" }), {
            status: 403,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }

        try {
          let backfilledClips = 0;
          let backfilledRenders = 0;
          let skippedClips = 0;
          let skippedRenders = 0;

          // Backfill analyzed clips
          const { data: analyzedClips } = await supabaseAdmin
            .from("clips")
            .select("id, project_id, created_at, updated_at")
            .eq("status", "analyzed")
            .limit(500);

          for (const clip of analyzedClips || []) {
            const terminalKey = `clip:${clip.id}:terminal`;
            const durationMs = clip.updated_at && clip.created_at
              ? new Date(clip.updated_at).getTime() - new Date(clip.created_at).getTime()
              : null;

            const { error } = await supabaseAdmin.from("telemetry_events").upsert({
              event_type: 'lifecycle',
              event_name: 'clip.complete',
              event_data: {
                correlation_id: clip.id,
                correlation_type: 'clip',
                project_id: clip.project_id,
                is_terminal: true,
                terminal_reason: 'complete',
                duration_ms: durationMs,
                backfilled: true,
              },
              terminal_key: terminalKey,
              created_at: clip.updated_at || clip.created_at,
            }, { onConflict: 'terminal_key', ignoreDuplicates: true });

            if (error) {
              skippedClips++;
            } else {
              backfilledClips++;
            }
          }

          // Backfill failed clips
          const { data: failedClips } = await supabaseAdmin
            .from("clips")
            .select("id, project_id, created_at, updated_at, error_message")
            .eq("status", "failed")
            .limit(500);

          for (const clip of failedClips || []) {
            const terminalKey = `clip:${clip.id}:terminal`;
            const durationMs = clip.updated_at && clip.created_at
              ? new Date(clip.updated_at).getTime() - new Date(clip.created_at).getTime()
              : null;

            const { error } = await supabaseAdmin.from("telemetry_events").upsert({
              event_type: 'lifecycle',
              event_name: 'clip.failed',
              event_data: {
                correlation_id: clip.id,
                correlation_type: 'clip',
                project_id: clip.project_id,
                is_terminal: true,
                terminal_reason: 'failed',
                duration_ms: durationMs,
                backfilled: true,
              },
              error_message: clip.error_message,
              terminal_key: terminalKey,
              created_at: clip.updated_at || clip.created_at,
            }, { onConflict: 'terminal_key', ignoreDuplicates: true });

            if (error) {
              skippedClips++;
            } else {
              backfilledClips++;
            }
          }

          // Backfill ready outputs
          const { data: readyOutputs } = await supabaseAdmin
            .from("outputs")
            .select("id, edit_plan_id, created_at, updated_at")
            .eq("status", "ready")
            .limit(500);

          // Get project_ids for outputs
          const editPlanIds = (readyOutputs || []).map(o => o.edit_plan_id);
          let editPlanToProject: Record<string, string> = {};
          if (editPlanIds.length > 0) {
            const { data: editPlans } = await supabaseAdmin
              .from("edit_plans")
              .select("id, project_id")
              .in("id", editPlanIds);
            for (const ep of editPlans || []) {
              editPlanToProject[ep.id] = ep.project_id;
            }
          }

          for (const output of readyOutputs || []) {
            const terminalKey = `render:${output.id}:terminal`;
            const durationMs = output.updated_at && output.created_at
              ? new Date(output.updated_at).getTime() - new Date(output.created_at).getTime()
              : null;

            const { error } = await supabaseAdmin.from("telemetry_events").upsert({
              event_type: 'lifecycle',
              event_name: 'render.complete',
              event_data: {
                correlation_id: output.id,
                correlation_type: 'render',
                project_id: editPlanToProject[output.edit_plan_id] || null,
                is_terminal: true,
                terminal_reason: 'complete',
                duration_ms: durationMs,
                backfilled: true,
              },
              terminal_key: terminalKey,
              created_at: output.updated_at || output.created_at,
            }, { onConflict: 'terminal_key', ignoreDuplicates: true });

            if (error) {
              skippedRenders++;
            } else {
              backfilledRenders++;
            }
          }

          // Backfill failed outputs
          const { data: failedOutputs } = await supabaseAdmin
            .from("outputs")
            .select("id, edit_plan_id, created_at, updated_at, error_message")
            .eq("status", "failed")
            .limit(500);

          for (const output of failedOutputs || []) {
            const terminalKey = `render:${output.id}:terminal`;
            const durationMs = output.updated_at && output.created_at
              ? new Date(output.updated_at).getTime() - new Date(output.created_at).getTime()
              : null;

            const { error } = await supabaseAdmin.from("telemetry_events").upsert({
              event_type: 'lifecycle',
              event_name: 'render.failed',
              event_data: {
                correlation_id: output.id,
                correlation_type: 'render',
                project_id: editPlanToProject[output.edit_plan_id] || null,
                is_terminal: true,
                terminal_reason: 'failed',
                duration_ms: durationMs,
                backfilled: true,
              },
              error_message: output.error_message,
              terminal_key: terminalKey,
              created_at: output.updated_at || output.created_at,
            }, { onConflict: 'terminal_key', ignoreDuplicates: true });

            if (error) {
              skippedRenders++;
            } else {
              backfilledRenders++;
            }
          }

          await audit({
            action: "backfill_terminal_events",
            after_value: { backfilledClips, backfilledRenders, skippedClips, skippedRenders },
          });

          return new Response(JSON.stringify({
            success: true,
            backfilled_clips: backfilledClips,
            backfilled_renders: backfilledRenders,
            skipped_clips: skippedClips,
            skipped_renders: skippedRenders,
            total_backfilled: backfilledClips + backfilledRenders,
          }), {
            status: 200,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        } catch (err) {
          console.error("[admin-api] backfill_terminal_events error:", err);
          return new Response(JSON.stringify({ error: "Backfill failed" }), {
            status: 500,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }
      }

      case "lookup_project": {
        const { project_id } = body as { project_id?: string };
        
        if (!project_id || typeof project_id !== "string") {
          return new Response(JSON.stringify({ error: "project_id is required" }), {
            status: 400,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }

        // Fetch project
        const { data: project, error: projectError } = await supabaseAdmin
          .from("projects")
          .select("*")
          .eq("id", project_id)
          .maybeSingle();

        if (projectError) {
          console.error("[admin-api] lookup_project error:", projectError);
          return new Response(JSON.stringify({ error: "Failed to fetch project" }), {
            status: 500,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }

        if (!project) {
          await audit({ action: "lookup_project", target_type: "project", target_id: project_id });
          return new Response(JSON.stringify({ project: null }), {
            status: 200,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }

        // Get user email
        const { data: authUser } = await supabaseAdmin.auth.admin.getUserById(project.user_id);

        // Get all clips for project
        const { data: clips } = await supabaseAdmin
          .from("clips")
          .select("id, original_filename, status, created_at, error_message, processing_attempt, file_size_bytes")
          .eq("project_id", project_id)
          .order("created_at", { ascending: false });

        // Get edit plans and outputs
        const { data: editPlans } = await supabaseAdmin
          .from("edit_plans")
          .select("id, variant_label, created_at")
          .eq("project_id", project_id);

        const editPlanIds = editPlans?.map((ep) => ep.id) || [];
        const editPlanMap = new Map(editPlans?.map((ep) => [ep.id, ep]) || []);

        const { data: outputs } = editPlanIds.length > 0
          ? await supabaseAdmin
              .from("outputs")
              .select("id, edit_plan_id, status, render_engine, created_at, error_message, rendered_url")
              .in("edit_plan_id", editPlanIds)
              .order("created_at", { ascending: false })
          : { data: [] };

        // Enrich outputs with variant label
        const enrichedOutputs = (outputs || []).map((o) => ({
          ...o,
          variant_label: editPlanMap.get(o.edit_plan_id)?.variant_label || null,
        }));

        // Get jobs for project
        const { data: jobs } = await supabaseAdmin
          .from("jobs")
          .select("id, type, status, created_at, error")
          .eq("project_id", project_id)
          .order("created_at", { ascending: false });

        await audit({ action: "lookup_project", target_type: "project", target_id: project_id });
        return new Response(JSON.stringify({
          project: {
            id: project.id,
            name: project.name,
            created_at: project.created_at,
            updated_at: project.updated_at,
          },
          user: {
            id: project.user_id,
            email: authUser?.user?.email || null,
          },
          clips: clips || [],
          renders: enrichedOutputs,
          jobs: jobs || [],
        }), {
          status: 200,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      // =============================================
      // LOGIC SETS (STYLES) MANAGEMENT
      // =============================================

      case "get_logic_sets": {
        const { data: logicSets, error: logicSetsError } = await supabaseAdmin
          .from("logic_sets")
          .select("*")
          .order("is_default", { ascending: false })
          .order("name", { ascending: true });

        if (logicSetsError) {
          console.error("[admin-api] get_logic_sets error:", logicSetsError);
          return new Response(JSON.stringify({ error: "Failed to fetch logic sets" }), {
            status: 500,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }

        await audit({ action: "get_logic_sets" });
        return new Response(JSON.stringify({ logic_sets: logicSets }), {
          status: 200,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      case "get_logic_set": {
        const { logic_set_id } = body as { logic_set_id?: string };

        if (!logic_set_id) {
          return new Response(JSON.stringify({ error: "logic_set_id is required" }), {
            status: 400,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }

        const { data: logicSet, error: logicSetError } = await supabaseAdmin
          .from("logic_sets")
          .select("*")
          .eq("id", logic_set_id)
          .single();

        if (logicSetError || !logicSet) {
          return new Response(JSON.stringify({ error: "Logic set not found" }), {
            status: 404,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }

        const { data: versions } = await supabaseAdmin
          .from("logic_set_versions")
          .select("*")
          .eq("logic_set_id", logic_set_id)
          .order("version", { ascending: false });

        await audit({ action: "get_logic_set", target_type: "logic_set", target_id: logic_set_id });
        return new Response(JSON.stringify({ logic_set: logicSet, versions: versions || [] }), {
          status: 200,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      case "create_logic_set": {
        // Only super_admin can create
        if (adminRole !== "super_admin") {
          return new Response(JSON.stringify({ error: "Insufficient permissions" }), {
            status: 403,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }

        const { name, description, raw_logic } = body as { name?: string; description?: string; raw_logic?: string };

        if (!name || !raw_logic) {
          return new Response(JSON.stringify({ error: "name and raw_logic are required" }), {
            status: 400,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }

        const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

        const { data: newSet, error: createError } = await supabaseAdmin
          .from("logic_sets")
          .insert({
            name,
            slug,
            description: description || null,
            raw_logic,
            processing_status: "draft",
            is_active: false,
            is_default: false,
            version: 1,
            needs_review: false,
            created_by: userId,
          })
          .select()
          .single();

        if (createError) {
          console.error("[admin-api] create_logic_set error:", createError);
          return new Response(JSON.stringify({ error: "Failed to create logic set" }), {
            status: 500,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }

        await audit({ action: "create_logic_set", target_type: "logic_set", target_id: newSet.id, after_value: newSet });
        return new Response(JSON.stringify({ logic_set: newSet }), {
          status: 200,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      case "update_logic_set": {
        // Only super_admin can update
        if (adminRole !== "super_admin") {
          return new Response(JSON.stringify({ error: "Insufficient permissions" }), {
            status: 403,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }

        const { logic_set_id, name, description, raw_logic } = body as { logic_set_id?: string; name?: string; description?: string; raw_logic?: string };

        if (!logic_set_id) {
          return new Response(JSON.stringify({ error: "logic_set_id is required" }), {
            status: 400,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }

        // Get current state
        const { data: current, error: fetchError } = await supabaseAdmin
          .from("logic_sets")
          .select("*")
          .eq("id", logic_set_id)
          .single();

        if (fetchError || !current) {
          return new Response(JSON.stringify({ error: "Logic set not found" }), {
            status: 404,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }

        // Save version if raw_logic changed
        if (raw_logic && raw_logic !== current.raw_logic) {
          await supabaseAdmin.from("logic_set_versions").insert({
            logic_set_id,
            version: current.version,
            raw_logic: current.raw_logic,
            processed_logic: current.processed_logic,
            created_by: userId,
          });
        }

        // Update
        const updates: Record<string, unknown> = { updated_at: new Date().toISOString() };
        if (name) {
          updates.name = name;
          updates.slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
        }
        if (description !== undefined) updates.description = description || null;
        if (raw_logic) {
          updates.raw_logic = raw_logic;
          updates.version = current.version + 1;
          updates.processing_status = "draft";
        }

        const { data: updated, error: updateError } = await supabaseAdmin
          .from("logic_sets")
          .update(updates)
          .eq("id", logic_set_id)
          .select()
          .single();

        if (updateError) {
          console.error("[admin-api] update_logic_set error:", updateError);
          return new Response(JSON.stringify({ error: "Failed to update logic set" }), {
            status: 500,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }

        await audit({ action: "update_logic_set", target_type: "logic_set", target_id: logic_set_id, before_value: current, after_value: updated });
        return new Response(JSON.stringify({ logic_set: updated }), {
          status: 200,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      case "process_logic_set": {
        // Only super_admin can process
        if (adminRole !== "super_admin") {
          return new Response(JSON.stringify({ error: "Insufficient permissions" }), {
            status: 403,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }

        const { logic_set_id, raw_logic } = body as { logic_set_id?: string; raw_logic?: string };

        if (!logic_set_id || !raw_logic) {
          return new Response(JSON.stringify({ error: "logic_set_id and raw_logic are required" }), {
            status: 400,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }

        // Call the process-logic-set edge function
        const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
        const authHeader = req.headers.get("authorization");

        const processResponse = await fetch(`${supabaseUrl}/functions/v1/process-logic-set`, {
          method: "POST",
          headers: {
            "Authorization": authHeader!,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ logic_set_id, raw_logic }),
        });

        const processResult = await processResponse.json();

        if (!processResponse.ok) {
          return new Response(JSON.stringify({ error: processResult.error || "Processing failed" }), {
            status: processResponse.status,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }

        await audit({ action: "process_logic_set", target_type: "logic_set", target_id: logic_set_id });
        return new Response(JSON.stringify(processResult), {
          status: 200,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      case "activate_logic_set": {
        // Only super_admin can activate
        if (adminRole !== "super_admin") {
          return new Response(JSON.stringify({ error: "Insufficient permissions" }), {
            status: 403,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }

        const { logic_set_id } = body as { logic_set_id?: string };

        if (!logic_set_id) {
          return new Response(JSON.stringify({ error: "logic_set_id is required" }), {
            status: 400,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }

        // Check it exists and is ready
        const { data: logicSet, error: fetchError } = await supabaseAdmin
          .from("logic_sets")
          .select("processing_status")
          .eq("id", logic_set_id)
          .single();

        if (fetchError || !logicSet) {
          return new Response(JSON.stringify({ error: "Logic set not found" }), {
            status: 404,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }

        if (logicSet.processing_status !== "ready") {
          return new Response(JSON.stringify({ error: "Logic set must be processed and ready before activation" }), {
            status: 400,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }

        const { error: updateError } = await supabaseAdmin
          .from("logic_sets")
          .update({ is_active: true, updated_at: new Date().toISOString() })
          .eq("id", logic_set_id);

        if (updateError) {
          return new Response(JSON.stringify({ error: "Failed to activate logic set" }), {
            status: 500,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }

        await audit({ action: "activate_logic_set", target_type: "logic_set", target_id: logic_set_id });
        return new Response(JSON.stringify({ success: true }), {
          status: 200,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      case "deactivate_logic_set": {
        // Only super_admin can deactivate
        if (adminRole !== "super_admin") {
          return new Response(JSON.stringify({ error: "Insufficient permissions" }), {
            status: 403,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }

        const { logic_set_id } = body as { logic_set_id?: string };

        if (!logic_set_id) {
          return new Response(JSON.stringify({ error: "logic_set_id is required" }), {
            status: 400,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }

        // Can't deactivate the default
        const { data: logicSet } = await supabaseAdmin
          .from("logic_sets")
          .select("is_default")
          .eq("id", logic_set_id)
          .single();

        if (logicSet?.is_default) {
          return new Response(JSON.stringify({ error: "Cannot deactivate the default logic set" }), {
            status: 400,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }

        const { error: updateError } = await supabaseAdmin
          .from("logic_sets")
          .update({ is_active: false, updated_at: new Date().toISOString() })
          .eq("id", logic_set_id);

        if (updateError) {
          return new Response(JSON.stringify({ error: "Failed to deactivate logic set" }), {
            status: 500,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }

        await audit({ action: "deactivate_logic_set", target_type: "logic_set", target_id: logic_set_id });
        return new Response(JSON.stringify({ success: true }), {
          status: 200,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      case "set_default_logic_set": {
        // Only super_admin can set default
        if (adminRole !== "super_admin") {
          return new Response(JSON.stringify({ error: "Insufficient permissions" }), {
            status: 403,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }

        const { logic_set_id } = body as { logic_set_id?: string };

        if (!logic_set_id) {
          return new Response(JSON.stringify({ error: "logic_set_id is required" }), {
            status: 400,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }

        // Check it exists and is active
        const { data: logicSet, error: fetchError } = await supabaseAdmin
          .from("logic_sets")
          .select("is_active, processing_status")
          .eq("id", logic_set_id)
          .single();

        if (fetchError || !logicSet) {
          return new Response(JSON.stringify({ error: "Logic set not found" }), {
            status: 404,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }

        if (!logicSet.is_active || logicSet.processing_status !== "ready") {
          return new Response(JSON.stringify({ error: "Logic set must be active and ready to be set as default" }), {
            status: 400,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }

        // Transactional: clear all defaults, then set this one
        // First clear existing default
        await supabaseAdmin
          .from("logic_sets")
          .update({ is_default: false, updated_at: new Date().toISOString() })
          .eq("is_default", true);

        // Then set new default
        const { error: updateError } = await supabaseAdmin
          .from("logic_sets")
          .update({ is_default: true, is_active: true, updated_at: new Date().toISOString() })
          .eq("id", logic_set_id);

        if (updateError) {
          return new Response(JSON.stringify({ error: "Failed to set default logic set" }), {
            status: 500,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }

        await audit({ action: "set_default_logic_set", target_type: "logic_set", target_id: logic_set_id });
        return new Response(JSON.stringify({ success: true }), {
          status: 200,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      case "delete_logic_set": {
        // Only super_admin can delete
        if (adminRole !== "super_admin") {
          return new Response(JSON.stringify({ error: "Insufficient permissions" }), {
            status: 403,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }

        const { logic_set_id } = body as { logic_set_id?: string };

        if (!logic_set_id) {
          return new Response(JSON.stringify({ error: "logic_set_id is required" }), {
            status: 400,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }

        // Can't delete the default
        const { data: logicSet } = await supabaseAdmin
          .from("logic_sets")
          .select("is_default, name")
          .eq("id", logic_set_id)
          .single();

        if (!logicSet) {
          return new Response(JSON.stringify({ error: "Logic set not found" }), {
            status: 404,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }

        if (logicSet.is_default) {
          return new Response(JSON.stringify({ error: "Cannot delete the default logic set" }), {
            status: 400,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }

        // Delete versions first
        await supabaseAdmin
          .from("logic_set_versions")
          .delete()
          .eq("logic_set_id", logic_set_id);

        // Delete logic set
        const { error: deleteError } = await supabaseAdmin
          .from("logic_sets")
          .delete()
          .eq("id", logic_set_id);

        if (deleteError) {
          return new Response(JSON.stringify({ error: "Failed to delete logic set" }), {
            status: 500,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }

        await audit({ action: "delete_logic_set", target_type: "logic_set", target_id: logic_set_id, before_value: logicSet });
        return new Response(JSON.stringify({ success: true }), {
          status: 200,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      case "get_hallucination_flags": {
        // Query clip_analysis for clips with hallucination_flag in analysis_json
        // Only look at clips from the last 7 days
        const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
        
        const { data: flaggedAnalysis, error: flagsError } = await supabaseAdmin
          .from("clip_analysis")
          .select(`
            clip_id,
            analysis_json,
            analysis_version,
            created_at,
            clips!inner (
              id,
              project_id,
              original_filename
            )
          `)
          .gte("created_at", sevenDaysAgo)
          .not("analysis_json->hallucination_flag", "is", null)
          .order("created_at", { ascending: false })
          .limit(100);

        if (flagsError) {
          console.error("[admin-api] get_hallucination_flags error:", flagsError);
          return new Response(JSON.stringify({ error: "Failed to fetch hallucination flags" }), {
            status: 500,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }

        // Transform the data for the frontend
        interface ClipData {
          id: string;
          project_id: string;
          original_filename: string;
        }
        
        interface AnalysisRow {
          clip_id: string;
          analysis_json: {
            hallucination_flag?: {
              detected: boolean;
              score: number;
              reasons: string[];
              detected_at: string;
            };
            clip_metadata?: {
              primary_subjects?: string[];
            };
            segments?: unknown[];
          } | null;
          analysis_version: string | null;
          created_at: string;
          clips: ClipData | ClipData[];
        }
        
        const flaggedClips = (flaggedAnalysis as AnalysisRow[] || [])
          .filter((row) => {
            const flag = row.analysis_json?.hallucination_flag;
            return flag && flag.detected === true;
          })
          .map((row) => {
            const clip = Array.isArray(row.clips) ? row.clips[0] : row.clips;
            const analysisJson = row.analysis_json || {};
            const flag = analysisJson.hallucination_flag!;
            
            return {
              clip_id: row.clip_id,
              project_id: clip?.project_id || "unknown",
              original_filename: clip?.original_filename || "Unknown",
              analysis_version: row.analysis_version,
              created_at: row.created_at,
              hallucination_flag: flag,
              primary_subjects: analysisJson.clip_metadata?.primary_subjects || [],
              segment_count: analysisJson.segments?.length || 0,
            };
          })
          .sort((a, b) => b.hallucination_flag.score - a.hallucination_flag.score);

        await audit({ action: "get_hallucination_flags" });
        return new Response(JSON.stringify({ 
          flagged_clips: flaggedClips,
          total_count: flaggedClips.length 
        }), {
          status: 200,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      case "get_pipeline_anomalies": {
        const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
        
        // Query 1: Projects with duplicate plans (actual > expected)
        const { data: allProjects, error: projectsError } = await supabaseAdmin
          .from('projects')
          .select(`
            id,
            name,
            num_variants,
            user_id,
            created_at,
            edit_plans (
              id,
              variant_label,
              created_at
            )
          `)
          .gte('created_at', sevenDaysAgo)
          .order('created_at', { ascending: false });
        
        if (projectsError) {
          console.error('[admin-api] get_pipeline_anomalies projects error:', projectsError);
        }
        
        // Find projects where edit_plan count exceeds num_variants
        interface EditPlan {
          id: string;
          variant_label: string | null;
          created_at: string;
        }
        interface ProjectWithPlans {
          id: string;
          name: string;
          num_variants: number | null;
          user_id: string;
          created_at: string;
          edit_plans: EditPlan[];
        }
        
        const duplicatePlans = ((allProjects as ProjectWithPlans[]) || [])
          .filter(p => {
            const expectedVariants = p.num_variants || 1;
            const actualPlans = p.edit_plans?.length || 0;
            return actualPlans > expectedVariants;
          })
          .map(p => ({
            project_id: p.id,
            project_name: p.name,
            expected: p.num_variants || 1,
            actual: p.edit_plans?.length || 0,
            user_id: p.user_id,
            created_at: p.created_at,
            variant_labels: p.edit_plans?.map(ep => ep.variant_label) || [],
          }));
        
        // Query 2: Multiple stage2 jobs for same project within 5 minutes
        const { data: stage2Jobs, error: jobsError } = await supabaseAdmin
          .from('jobs')
          .select('id, project_id, created_at, status')
          .eq('type', 'stage2')
          .gte('created_at', sevenDaysAgo)
          .order('created_at', { ascending: false });
        
        if (jobsError) {
          console.error('[admin-api] get_pipeline_anomalies jobs error:', jobsError);
        }
        
        // Group by project and find duplicates within 5 minute windows
        interface Stage2Job {
          id: string;
          project_id: string;
          created_at: string;
          status: string;
        }
        
        const projectJobGroups = new Map<string, Stage2Job[]>();
        for (const job of (stage2Jobs as Stage2Job[]) || []) {
          if (!job.project_id) continue;
          const existing = projectJobGroups.get(job.project_id) || [];
          existing.push(job);
          projectJobGroups.set(job.project_id, existing);
        }
        
        interface DuplicateJobEntry {
          project_id: string;
          job_count: number;
          job_ids: string[];
          timestamps: string[];
          gap_ms: number;
        }
        
        const duplicateJobs: DuplicateJobEntry[] = [];
        for (const [projectId, jobs] of projectJobGroups) {
          if (jobs.length < 2) continue;
          
          // Sort by created_at
          jobs.sort((a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime());
          
          // Check for jobs within 5 minutes of each other
          for (let i = 0; i < jobs.length - 1; i++) {
            const gapMs = new Date(jobs[i + 1].created_at).getTime() - new Date(jobs[i].created_at).getTime();
            if (gapMs < 5 * 60 * 1000) { // 5 minutes
              duplicateJobs.push({
                project_id: projectId,
                job_count: jobs.length,
                job_ids: jobs.map(j => j.id),
                timestamps: jobs.map(j => j.created_at),
                gap_ms: gapMs,
              });
              break; // Only report once per project
            }
          }
        }
        
        // Query 3: Duplicate prevention telemetry (stage2.duplicate_prevented events)
        const { data: preventedEvents, error: telemetryError } = await supabaseAdmin
          .from('telemetry_events')
          .select('id, created_at, event_data')
          .eq('event_name', 'stage2.duplicate_prevented')
          .gte('created_at', sevenDaysAgo)
          .order('created_at', { ascending: false })
          .limit(50);
        
        if (telemetryError) {
          console.error('[admin-api] get_pipeline_anomalies telemetry error:', telemetryError);
        }
        
        interface PreventedEvent {
          id: string;
          created_at: string;
          event_data: Record<string, unknown> | null;
        }
        
        const preventedDuplicates = ((preventedEvents as PreventedEvent[]) || []).map(e => ({
          id: e.id,
          created_at: e.created_at,
          project_id: e.event_data?.project_id || null,
          existing_job_id: (e.event_data?.context as Record<string, unknown>)?.existing_job_id || null,
        }));
        
        const anomalyCount = duplicatePlans.length + duplicateJobs.length;
        
        await audit({ action: "get_pipeline_anomalies" });
        return new Response(JSON.stringify({ 
          duplicate_plans: duplicatePlans,
          duplicate_jobs: duplicateJobs,
          prevented_duplicates: preventedDuplicates,
          anomaly_count: anomalyCount,
        }), {
          status: 200,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      // ========================================================================
      // PHASE 2: INFRASTRUCTURE METRICS & SCALING ADVISOR
      // ========================================================================
      
      case "get_infra_metrics": {
        // Require at least viewer role (already checked above)
        const CACHE_TTL_MS = 60 * 1000; // 60 seconds
        const now = Date.now();
        
        try {
          // Check DB-backed cache first
          const { data: cacheRow, error: cacheError } = await supabaseAdmin
            .from("infra_metrics_cache")
            .select("*")
            .eq("id", "singleton")
            .maybeSingle();
          
          if (!cacheError && cacheRow) {
            const cacheAge = now - new Date(cacheRow.fetched_at).getTime();
            if (cacheAge < CACHE_TTL_MS) {
              // Return cached data
              return new Response(JSON.stringify({
                ...cacheRow.metrics_data,
                from_cache: true,
                cache_age_seconds: Math.round(cacheAge / 1000),
              }), {
                status: 200,
                headers: { ...corsHeaders, "Content-Type": "application/json" },
              });
            }
          }
          
          // Fetch fresh data from GCP
          const gcpServiceAccountJson = Deno.env.get("GCP_SERVICE_ACCOUNT_JSON");
          const projectId = Deno.env.get("VERTEX_PROJECT_ID") || "viralnow-458922";
          
          if (!gcpServiceAccountJson) {
            return new Response(JSON.stringify({
              available: false,
              error: "GCP credentials not configured",
              fetched_at: now,
              from_cache: false,
            }), {
              status: 200,
              headers: { ...corsHeaders, "Content-Type": "application/json" },
            });
          }
          
          // Parse service account and get access token
          let accessToken: string;
          try {
            const sa = JSON.parse(gcpServiceAccountJson);
            accessToken = await getGCPAccessToken(sa);
          } catch (authErr) {
            console.error("[admin-api] GCP auth failed:", authErr);
            return new Response(JSON.stringify({
              available: false,
              error: authErr instanceof Error && (authErr.message.includes("401") || authErr.message.includes("403"))
                ? "GCP credentials lack monitoring.viewer permission"
                : "GCP authentication failed",
              fetched_at: now,
              from_cache: false,
            }), {
              status: 200,
              headers: { ...corsHeaders, "Content-Type": "application/json" },
            });
          }
          
          // Fetch Cloud Monitoring metrics for both queues
          const location = "us-central1";
          const [rendersMetrics, analysisMetrics] = await Promise.all([
            fetchCloudMonitoringMetrics(accessToken, projectId, location, "renders-default"),
            fetchCloudMonitoringMetrics(accessToken, projectId, location, "analysis-default"),
          ]);
          
          // Get DB signals
          const dbSignals = await getDbSignalsForAdvisor(supabaseAdmin);
          
          // Run Scaling Advisor
          const advisor = runScalingAdvisor({
            renders_delay_p99_seconds: rendersMetrics.delay_p99_seconds,
            analysis_delay_p99_seconds: analysisMetrics.delay_p99_seconds,
            renders_queue_depth: rendersMetrics.depth,
            analysis_queue_depth: analysisMetrics.depth,
            oldest_pending_minutes: dbSignals.oldest_pending_minutes,
            stuck_total: dbSignals.stuck_total,
          });
          
          // Generate scaling commands
          const commands = generateScalingCommands(advisor, projectId, location);
          
          // Build response
          const metricsData = {
            available: true,
            fetched_at: now,
            from_cache: false,
            cache_age_seconds: 0,
            cloud_tasks: {
              renders: rendersMetrics,
              analysis: analysisMetrics,
            },
            db_signals: dbSignals,
            advisor,
            commands,
          };
          
          // Check if we should write an advisor event (on severity/recommendations change or hourly max)
          const previousState = cacheRow?.advisor_state as {
            severity?: string;
            recommendations_hash?: string;
            last_event_at?: number;
          } | null;
          
          const currentRecsHash = JSON.stringify(advisor.recommendations.map(r => r.id).sort());
          const shouldWriteEvent = 
            !previousState ||
            previousState.severity !== advisor.severity ||
            previousState.recommendations_hash !== currentRecsHash ||
            !previousState.last_event_at ||
            (now - previousState.last_event_at) > 60 * 60 * 1000; // 1 hour
          
          let notificationSent = false;
          
          if (shouldWriteEvent) {
            // Write advisor event
            await supabaseAdmin.from("advisor_events").insert({
              severity: advisor.severity,
              metrics_snapshot: {
                cloud_tasks: { renders: rendersMetrics, analysis: analysisMetrics },
                db_signals: dbSignals,
              },
              recommendations: advisor.recommendations,
              notification_sent: false,
            });
            
            // Check if we should create a notification (severity warn/critical + 30-min cooldown)
            if (advisor.severity !== "healthy") {
              // Build dedup_key from triggered rule IDs to avoid collisions
              // e.g. "scaling_critical_warm_compositor_warm_analyzer" or "scaling_degraded_stuck"
              const triggeredRuleIds = advisor.recommendations.map(r => r.id).sort().join("_");
              const dedupKey = `scaling_${advisor.severity}_${triggeredRuleIds || "threshold"}`;
              const thirtyMinAgo = new Date(now - 30 * 60 * 1000).toISOString();
              
              const { data: recentNotif } = await supabaseAdmin
                .from("admin_notifications")
                .select("id")
                .eq("dedup_key", dedupKey)
                .gte("created_at", thirtyMinAgo)
                .limit(1)
                .maybeSingle();
              
              if (!recentNotif) {
                // Create notification
                await supabaseAdmin.from("admin_notifications").insert({
                  min_role: "super_admin",
                  title: advisor.severity === "critical" 
                    ? "Infrastructure Critical - Action Required"
                    : "Infrastructure Degraded - Monitor",
                  description: advisor.explanation,
                  severity: advisor.severity === "critical" ? "critical" : "warn",
                  category: "infrastructure",
                  dedup_key: dedupKey,
                  link: "/admin?tab=telemetry",
                  metadata: {
                    recommendations: advisor.recommendations.map(r => r.id),
                  },
                });
                notificationSent = true;
                
                // Update the advisor event with notification_sent = true
                // (best effort, non-blocking)
              }
            }
          }
          
          // Upsert cache
          const newAdvisorState = {
            severity: advisor.severity,
            recommendations_hash: currentRecsHash,
            last_event_at: shouldWriteEvent ? now : (previousState?.last_event_at || now),
          };
          
          await supabaseAdmin
            .from("infra_metrics_cache")
            .upsert({
              id: "singleton",
              fetched_at: new Date(now).toISOString(),
              metrics_data: metricsData,
              advisor_state: newAdvisorState,
              updated_at: new Date(now).toISOString(),
            }, { onConflict: "id" });
          
          await audit({ action: "get_infra_metrics" });
          
          return new Response(JSON.stringify(metricsData), {
            status: 200,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
          
        } catch (err) {
          console.error("[admin-api] get_infra_metrics error:", err);
          return new Response(JSON.stringify({
            available: false,
            error: err instanceof Error ? err.message : "Failed to fetch infrastructure metrics",
            fetched_at: now,
            from_cache: false,
          }), {
            status: 200,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }
      }
      
      case "get_admin_notifications": {
        // Fetch notifications visible to this admin's role
        const roleLevel = adminRole === "super_admin" ? 3 : adminRole === "admin" ? 2 : 1;
        
        let query = supabaseAdmin
          .from("admin_notifications")
          .select("*")
          .order("created_at", { ascending: false })
          .limit(50);
        
        // Filter by role level
        if (roleLevel < 3) {
          // Non-super admins can only see notifications for their role or below
          query = query.in("min_role", roleLevel === 2 ? ["viewer", "admin"] : ["viewer"]);
        }
        
        const { data: notifications, error: notifError } = await query;
        
        if (notifError) {
          console.error("[admin-api] get_admin_notifications error:", notifError);
          return new Response(JSON.stringify({ error: "Failed to fetch notifications" }), {
            status: 500,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }
        
        return new Response(JSON.stringify({ notifications: notifications || [] }), {
          status: 200,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
      
      case "mark_admin_notification_seen": {
        const notificationId = body.notification_id as string;
        
        if (!notificationId) {
          return new Response(JSON.stringify({ error: "notification_id required" }), {
            status: 400,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }
        
        const { error: updateError } = await supabaseAdmin
          .from("admin_notifications")
          .update({
            is_seen: true,
            seen_at: new Date().toISOString(),
            seen_by: userId,
          })
          .eq("id", notificationId);
        
        if (updateError) {
          console.error("[admin-api] mark_admin_notification_seen error:", updateError);
          return new Response(JSON.stringify({ error: "Failed to update notification" }), {
            status: 500,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }
        
        return new Response(JSON.stringify({ success: true }), {
          status: 200,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      // ========================================================================
      // WARMUP TELEMETRY METRICS
      // ========================================================================
      
      case "get_warmup_metrics": {
        // Require at least viewer role (already checked above)
        const twentyFourHoursAgo = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
        
        try {
          // Fetch warmup telemetry events from last 24 hours
          const { data: events, error: eventsError } = await supabaseAdmin
            .from('telemetry_events')
            .select('id, created_at, event_name, event_data')
            .eq('event_type', 'warmup')
            .gte('created_at', twentyFourHoursAgo)
            .order('created_at', { ascending: false })
            .limit(500);
          
          if (eventsError) {
            console.error('[admin-api] get_warmup_metrics error:', eventsError);
            return new Response(JSON.stringify({ error: 'Failed to fetch warmup metrics' }), {
              status: 500,
              headers: { ...corsHeaders, 'Content-Type': 'application/json' },
            });
          }
          
          // Initialize aggregation structures
          const byService: Record<string, {
            total_warmups: number;
            total_skipped: number;
            total_success: number;
            response_times: number[];
          }> = {
            compositor: { total_warmups: 0, total_skipped: 0, total_success: 0, response_times: [] },
            analyzer: { total_warmups: 0, total_skipped: 0, total_success: 0, response_times: [] },
          };
          
          const byStage: Record<string, { count: number; success: number }> = {};
          const skipReasons: Record<string, number> = {};
          const allResponseTimes: number[] = [];
          
          let totalWarmups = 0;
          let totalSkipped = 0;
          let totalSuccess = 0;
          
          // Process events
          const recentEvents: Array<{
            id: string;
            created_at: string;
            service: string;
            triggered: boolean;
            instances_requested: number;
            instances_warmed: number;
            errors: number;
            avg_response_ms: number | null;
            max_response_ms: number | null;
            trigger_stage: string | null;
            skip_reason: string | null;
            project_id: string | null;
          }> = [];
          
          for (const event of events || []) {
            const data = event.event_data as Record<string, unknown> | null;
            if (!data) continue;
            
            const service = (data.service as string) || 'unknown';
            // Backwards compatibility: if triggered field is missing, infer from instances_warmed > 0
            const triggered = data.triggered !== undefined 
              ? (data.triggered as boolean)
              : ((data.instances_warmed as number) || 0) > 0;
            const instancesWarmed = (data.instances_warmed as number) || 0;
            const instancesRequested = (data.instances_requested as number) || 0;
            const errors = (data.errors as number) || 0;
            const triggerStage = (data.trigger_stage as string) || null;
            const skipReason = (data.skip_reason as string) || null;
            const avgResponseMs = (data.avg_response_ms as number) || null;
            const maxResponseMs = (data.max_response_ms as number) || null;
            const responseTimes = (data.response_times_ms as number[]) || [];
            const projectId = (data.project_id as string) || null;
            
            // Add to recent events (first 20)
            if (recentEvents.length < 20) {
              recentEvents.push({
                id: event.id,
                created_at: event.created_at,
                service,
                triggered,
                instances_requested: instancesRequested,
                instances_warmed: instancesWarmed,
                errors,
                avg_response_ms: avgResponseMs,
                max_response_ms: maxResponseMs,
                trigger_stage: triggerStage,
                skip_reason: skipReason,
                project_id: projectId,
              });
            }
            
            // Aggregate by service
            if (byService[service]) {
              if (triggered) {
                byService[service].total_warmups++;
                byService[service].total_success += instancesWarmed;
                totalWarmups++;
                totalSuccess += instancesWarmed;
                
                // Collect response times
                if (responseTimes.length > 0) {
                  byService[service].response_times.push(...responseTimes);
                  allResponseTimes.push(...responseTimes);
                }
              } else {
                byService[service].total_skipped++;
                totalSkipped++;
              }
            }
            
            // Aggregate by trigger stage
            if (triggerStage) {
              if (!byStage[triggerStage]) {
                byStage[triggerStage] = { count: 0, success: 0 };
              }
              byStage[triggerStage].count++;
              if (triggered) {
                byStage[triggerStage].success++;
              }
            }
            
            // Aggregate skip reasons
            if (skipReason) {
              skipReasons[skipReason] = (skipReasons[skipReason] || 0) + 1;
            }
          }
          
          // Calculate percentiles
          const calculatePercentile = (arr: number[], p: number): number | null => {
            if (arr.length === 0) return null;
            const sorted = [...arr].sort((a, b) => a - b);
            const index = Math.ceil((p / 100) * sorted.length) - 1;
            return sorted[Math.max(0, index)];
          };
          
          // Build response
          const successRate = totalWarmups > 0 
            ? (totalSuccess / (totalWarmups * 1)) * 100 // Approximate: success per warmup
            : 0;
          
          // For service-level metrics
          const computeServiceMetrics = (svc: typeof byService[string]) => ({
            total_warmups: svc.total_warmups,
            total_skipped: svc.total_skipped,
            success_rate: svc.total_warmups > 0 
              ? Math.min(100, (svc.total_success / svc.total_warmups) * 100)
              : 0,
            avg_response_ms: svc.response_times.length > 0
              ? Math.round(svc.response_times.reduce((a, b) => a + b, 0) / svc.response_times.length)
              : null,
            p95_response_ms: calculatePercentile(svc.response_times, 95),
            max_response_ms: svc.response_times.length > 0
              ? Math.max(...svc.response_times)
              : null,
          });
          
          const metrics = {
            success_rate: Math.min(100, successRate),
            total_warmups: totalWarmups,
            total_skipped: totalSkipped,
            by_service: {
              compositor: computeServiceMetrics(byService.compositor),
              analyzer: computeServiceMetrics(byService.analyzer),
            },
            by_stage: Object.entries(byStage).map(([stage, data]) => ({
              stage,
              count: data.count,
              success_rate: data.count > 0 ? (data.success / data.count) * 100 : 0,
            })),
            avg_response_ms: allResponseTimes.length > 0
              ? Math.round(allResponseTimes.reduce((a, b) => a + b, 0) / allResponseTimes.length)
              : null,
            p95_response_ms: calculatePercentile(allResponseTimes, 95),
            skip_reasons: Object.entries(skipReasons).map(([reason, count]) => ({
              reason,
              count,
            })),
            recent_events: recentEvents,
            time_range_hours: 24,
          };
          
          return new Response(JSON.stringify(metrics), {
            status: 200,
            headers: { ...corsHeaders, 'Content-Type': 'application/json' },
          });
          
        } catch (err) {
          console.error('[admin-api] get_warmup_metrics error:', err);
          return new Response(JSON.stringify({ 
            error: err instanceof Error ? err.message : 'Failed to compute warmup metrics' 
          }), {
            status: 500,
            headers: { ...corsHeaders, 'Content-Type': 'application/json' },
          });
        }
      }

      // ========================================================================
      // CHECK DEPLOYMENTS - Verify Cloud Run service versions
      // ========================================================================
      case "check_deployments": {
        // =========================================================================
        // EXPECTED VERSIONS - Update these when deploying new versions
        // =========================================================================
        const EXPECTED_VERSIONS: Record<string, string> = {
          compositor: '3.4-per-segment-sync',
          analyzer: 'gemini-2.5-flash-v4-motion',
          subtitle_renderer: '1.0.0',
        };
        
        // =========================================================================
        // SERVICE URLS
        // =========================================================================
        const compositorUrl = Deno.env.get('CLOUD_RUN_COMPOSITOR_URL');
        const analyzerUrl = Deno.env.get('CLOUD_RUN_ANALYZER_URL');
        const tasksDispatcherUrl = Deno.env.get('TASKS_DISPATCHER_URL');
        const analysisDispatcherUrl = Deno.env.get('ANALYSIS_DISPATCHER_URL');
        const gcpServiceAccountJson = Deno.env.get('GCP_SERVICE_ACCOUNT_JSON');
        
        // Derive URLs from compositor URL
        const subtitleRendererUrl = compositorUrl?.replace('video-compositor', 'subtitle-renderer') || null;
        
        // =========================================================================
        // SERVICE DEFINITIONS
        // =========================================================================
        interface ServiceDefinition {
          name: string;
          displayName: string;
          url: string | null;
          requiresAuth: boolean;
          expectedVersion: string | null;
          category: 'core' | 'dispatcher' | 'support';
        }
        
        const services: ServiceDefinition[] = [
          { 
            name: 'compositor', 
            displayName: 'Video Compositor',
            url: compositorUrl || null, 
            requiresAuth: true, 
            expectedVersion: EXPECTED_VERSIONS.compositor,
            category: 'core'
          },
          { 
            name: 'analyzer', 
            displayName: 'Video Analyzer',
            url: analyzerUrl || null, 
            requiresAuth: false, 
            expectedVersion: EXPECTED_VERSIONS.analyzer,
            category: 'core'
          },
          { 
            name: 'subtitle_renderer', 
            displayName: 'Subtitle Renderer',
            url: subtitleRendererUrl, 
            requiresAuth: false, 
            expectedVersion: EXPECTED_VERSIONS.subtitle_renderer,
            category: 'core'
          },
          { 
            name: 'tasks_dispatcher', 
            displayName: 'Tasks Dispatcher',
            url: tasksDispatcherUrl || null, 
            requiresAuth: false, 
            expectedVersion: null,
            category: 'dispatcher'
          },
          { 
            name: 'analysis_dispatcher', 
            displayName: 'Analysis Dispatcher',
            url: analysisDispatcherUrl || null, 
            requiresAuth: false, 
            expectedVersion: null,
            category: 'dispatcher'
          },
        ];
        
        // =========================================================================
        // SERVICE HEALTH CHECK FUNCTION
        // =========================================================================
        interface ServiceHealth {
          name: string;
          displayName: string;
          category: string;
          url: string | null;
          available: boolean;
          status?: string;
          version?: string;
          gitSha?: string;
          revision?: string;
          ffmpegPath?: string;
          ffmpegVersionLine?: string;
          expectedVersion: string | null;
          versionMatch: boolean | null;
          additionalInfo?: Record<string, unknown>;
          error?: string;
          responseTimeMs?: number;
          checkedAt: string;
        }
        
        async function checkServiceHealth(
          service: ServiceDefinition,
          identityToken: string | null
        ): Promise<ServiceHealth> {
          const checkedAt = new Date().toISOString();
          
          if (!service.url) {
            return {
              name: service.name,
              displayName: service.displayName,
              category: service.category,
              url: null,
              available: false,
              error: `URL not configured`,
              expectedVersion: service.expectedVersion,
              versionMatch: null,
              checkedAt
            };
          }
          
          try {
            const startTime = Date.now();
            const healthUrl = `${service.url.replace(/\/$/, '')}/health`;
            
            const headers: Record<string, string> = {};
            if (service.requiresAuth && identityToken) {
              headers['Authorization'] = `Bearer ${identityToken}`;
            }
            
            const controller = new AbortController();
            const timeoutId = setTimeout(() => controller.abort(), 10000);
            
            const response = await fetch(healthUrl, {
              method: 'GET',
              headers,
              signal: controller.signal,
            });
            
            clearTimeout(timeoutId);
            const responseTimeMs = Date.now() - startTime;
            
            if (!response.ok) {
              return {
                name: service.name,
                displayName: service.displayName,
                category: service.category,
                url: service.url,
                available: false,
                error: `HTTP ${response.status}: ${response.statusText}`,
                expectedVersion: service.expectedVersion,
                versionMatch: null,
                responseTimeMs,
                checkedAt
              };
            }
            
            const health = await response.json();
            
            // Determine version match
            let versionMatch: boolean | null = null;
            if (service.expectedVersion && health.version) {
              versionMatch = health.version === service.expectedVersion;
            }
            
            // Extract additional info (queue, hasSecret, etc.)
            const additionalInfo: Record<string, unknown> = {};
            if (health.queue) additionalInfo.queue = health.queue;
            if (health.hasSecret !== undefined) additionalInfo.hasSecret = health.hasSecret;
            if (health.hasCompositorUrl !== undefined) additionalInfo.hasCompositorUrl = health.hasCompositorUrl;
            if (health.hasAnalyzerUrl !== undefined) additionalInfo.hasAnalyzerUrl = health.hasAnalyzerUrl;
            if (health.hasAnalyzerToken !== undefined) additionalInfo.hasAnalyzerToken = health.hasAnalyzerToken;
            if (health.playwrightAvailable !== undefined) additionalInfo.playwrightAvailable = health.playwrightAvailable;
            if (health.compositionTimeouts) additionalInfo.compositionTimeouts = health.compositionTimeouts;
            if (health.safeMode) additionalInfo.safeMode = health.safeMode;
            if (health.optimizations) additionalInfo.optimizations = health.optimizations;
            
            return {
              name: service.name,
              displayName: service.displayName,
              category: service.category,
              url: service.url,
              available: true,
              status: health.status,
              version: health.version,
              gitSha: health.gitSha,
              revision: health.revision,
              ffmpegPath: health.ffmpegPath,
              ffmpegVersionLine: health.ffmpegVersionLine,
              expectedVersion: service.expectedVersion,
              versionMatch,
              additionalInfo: Object.keys(additionalInfo).length > 0 ? additionalInfo : undefined,
              responseTimeMs,
              checkedAt
            };
          } catch (err) {
            const errorMsg = err instanceof Error ? err.message : 'Unknown error';
            // Handle abort specifically
            const isTimeout = errorMsg.includes('abort') || errorMsg.includes('timeout');
            return {
              name: service.name,
              displayName: service.displayName,
              category: service.category,
              url: service.url,
              available: false,
              error: isTimeout ? 'Request timed out (10s)' : errorMsg,
              expectedVersion: service.expectedVersion,
              versionMatch: null,
              checkedAt: new Date().toISOString()
            };
          }
        }
        
        // =========================================================================
        // GET GCP IDENTITY TOKEN (for compositor only)
        // =========================================================================
        let identityToken: string | null = null;
        if (compositorUrl && gcpServiceAccountJson) {
          try {
            const sa = JSON.parse(gcpServiceAccountJson);
            identityToken = await getGCPIdentityToken(sa, compositorUrl);
          } catch (authErr) {
            console.error('[admin-api] GCP identity token failed:', authErr);
          }
        }
        
        // =========================================================================
        // CHECK ALL SERVICES IN PARALLEL
        // =========================================================================
        const results = await Promise.all(
          services.map(service => checkServiceHealth(service, identityToken))
        );
        
        // =========================================================================
        // CALCULATE OVERALL STATUS
        // =========================================================================
        const coreServices = results.filter(r => r.category === 'core');
        const allCoreAvailable = coreServices.every(r => r.available);
        const allCoreVersionsMatch = coreServices.every(r => 
          r.versionMatch === null || r.versionMatch === true
        );
        const allServicesAvailable = results.every(r => r.available);
        
        let overallStatus: 'deployed' | 'version_mismatch' | 'degraded' | 'unavailable';
        if (allCoreAvailable && allCoreVersionsMatch && allServicesAvailable) {
          overallStatus = 'deployed';
        } else if (allCoreAvailable && !allCoreVersionsMatch) {
          overallStatus = 'version_mismatch';
        } else if (allCoreAvailable) {
          overallStatus = 'degraded'; // Core OK but support services down
        } else {
          overallStatus = 'unavailable';
        }
        
        // =========================================================================
        // RETURN RESPONSE
        // =========================================================================
        return new Response(JSON.stringify({
          success: true,
          overall: {
            status: overallStatus,
            allServicesAvailable,
            allCoreAvailable,
            allCoreVersionsMatch,
            serviceCount: results.length,
            availableCount: results.filter(r => r.available).length,
            versionMismatchCount: results.filter(r => r.versionMatch === false).length,
          },
          services: results,
          expectedVersions: EXPECTED_VERSIONS,
          checkedAt: new Date().toISOString(),
          deploymentNote: overallStatus === 'version_mismatch' 
            ? 'Cloud Build may still be in progress. Wait 5 minutes and refresh.' 
            : null,
        }), {
          status: 200,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      // ========================================================================
      // SUBTITLE RENDERING PERFORMANCE METRICS (Phase 4)
      // ========================================================================
      case "get_subtitle_performance": {
        const hours = Number(body.hours) || 24;
        const since = new Date(Date.now() - hours * 60 * 60 * 1000).toISOString();
        
        try {
          // Fetch subtitle_render_timing telemetry events
          const { data: timingEvents, error: timingError } = await supabaseAdmin
            .from('telemetry_events')
            .select('event_data, created_at')
            .eq('event_name', 'subtitle_render_timing')
            .gte('created_at', since)
            .order('created_at', { ascending: false })
            .limit(100);
          
          if (timingError) {
            console.error('[admin-api] get_subtitle_performance timing error:', timingError);
            throw timingError;
          }
          
          if (!timingEvents || timingEvents.length === 0) {
            return new Response(JSON.stringify({
              avg_fps: 0,
              p95_frame_ms: 0,
              avg_set_content_ms: 0,
              avg_screenshot_ms: 0,
              slow_frame_percent: 0,
              warm_instance_percent: 0,
              frame_reduction_percent: 0,
              sample_size: 0,
              time_range_hours: hours,
              recent_renders: [],
            }), {
              status: 200,
              headers: { ...corsHeaders, 'Content-Type': 'application/json' },
            });
          }
          
          // Calculate aggregated metrics
          const fpsValues: number[] = [];
          const setContentTimes: number[] = [];
          const screenshotTimes: number[] = [];
          const p95FrameTimes: number[] = [];
          let totalSlowFrames = 0;
          let totalFrames = 0;
          let warmCount = 0;
          let totalFramesCopied = 0;
          let totalFramesAll = 0;
          
          interface RecentRender {
            output_id: string;
            project_id: string;
            avg_fps: number;
            total_frames: number;
            frames_rendered: number;
            frames_copied: number;
            slow_frame_count: number;
            duration_ms: number;
            was_warm: boolean;
            created_at: string;
          }
          const recentRenders: RecentRender[] = [];
          
          for (const event of timingEvents) {
            const data = event.event_data as Record<string, unknown> | null;
            if (!data) continue;
            
            // BACKWARD COMPATIBILITY: Support both old 'avg_fps' and new 'render_fps' field names
            // After the fix, new events use 'render_fps' (performance) and 'output_fps' (timing)
            // We use render_fps for performance monitoring (how fast we rendered)
            const renderFps = (data.render_fps as number | undefined) || (data.avg_fps as number | undefined);
            if (renderFps && renderFps > 0) fpsValues.push(renderFps);
            
            const avgSetContent = data.avg_set_content_ms as number | undefined;
            if (avgSetContent !== undefined) setContentTimes.push(avgSetContent);
            
            const avgScreenshot = data.avg_screenshot_ms as number | undefined;
            if (avgScreenshot !== undefined) screenshotTimes.push(avgScreenshot);
            
            const p95Screenshot = data.p95_screenshot_ms as number | undefined;
            if (p95Screenshot !== undefined) p95FrameTimes.push(p95Screenshot);
            
            const slowCount = (data.slow_frame_count as number) || 0;
            const framesRendered = (data.frames_rendered as number) || 0;
            const framesCopied = (data.frames_copied as number) || 0;
            const framesTotal = (data.total_frames as number) || 0;
            
            totalSlowFrames += slowCount;
            totalFrames += framesRendered;
            totalFramesCopied += framesCopied;
            totalFramesAll += framesTotal;
            
            if (data.was_warm_instance) warmCount++;
            
            // Build recent renders list (first 10)
            if (recentRenders.length < 10 && renderFps) {
              recentRenders.push({
                output_id: (data.output_id as string) || 'unknown',
                project_id: (data.project_id as string) || 'unknown',
                avg_fps: renderFps, // Use renderFps for display
                total_frames: framesTotal,
                frames_rendered: framesRendered,
                frames_copied: framesCopied,
                slow_frame_count: slowCount,
                duration_ms: (data.duration_ms as number) || 0,
                was_warm: !!(data.was_warm_instance),
                created_at: event.created_at,
              });
            }
          }
          
          // Calculate averages and percentiles
          const avgFps = fpsValues.length > 0 
            ? fpsValues.reduce((a, b) => a + b, 0) / fpsValues.length 
            : 0;
            
          const avgSetContentMs = setContentTimes.length > 0
            ? setContentTimes.reduce((a, b) => a + b, 0) / setContentTimes.length
            : 0;
            
          const avgScreenshotMs = screenshotTimes.length > 0
            ? screenshotTimes.reduce((a, b) => a + b, 0) / screenshotTimes.length
            : 0;
          
          // P95 frame time (use p95 screenshot as the main metric)
          const sortedP95 = [...p95FrameTimes].sort((a, b) => a - b);
          const p95Frame = sortedP95.length > 0
            ? sortedP95[Math.floor(sortedP95.length * 0.95)] || sortedP95[sortedP95.length - 1]
            : 0;
            
          const slowPercent = totalFrames > 0 
            ? (totalSlowFrames / totalFrames) * 100 
            : 0;
            
          const warmPercent = timingEvents.length > 0 
            ? (warmCount / timingEvents.length) * 100 
            : 0;
            
          const frameReductionPercent = totalFramesAll > 0
            ? (totalFramesCopied / totalFramesAll) * 100
            : 0;
          
          return new Response(JSON.stringify({
            avg_fps: parseFloat(avgFps.toFixed(2)),
            p95_frame_ms: parseFloat(p95Frame.toFixed(1)),
            avg_set_content_ms: parseFloat(avgSetContentMs.toFixed(1)),
            avg_screenshot_ms: parseFloat(avgScreenshotMs.toFixed(1)),
            slow_frame_percent: parseFloat(slowPercent.toFixed(2)),
            warm_instance_percent: parseFloat(warmPercent.toFixed(1)),
            frame_reduction_percent: parseFloat(frameReductionPercent.toFixed(1)),
            sample_size: fpsValues.length,
            time_range_hours: hours,
            recent_renders: recentRenders,
          }), {
            status: 200,
            headers: { ...corsHeaders, 'Content-Type': 'application/json' },
          });
          
        } catch (err) {
          console.error('[admin-api] get_subtitle_performance error:', err);
          return new Response(JSON.stringify({ 
            error: err instanceof Error ? err.message : 'Failed to compute subtitle performance metrics' 
          }), {
            status: 500,
            headers: { ...corsHeaders, 'Content-Type': 'application/json' },
          });
        }
      }

      default:
        return new Response(JSON.stringify({ error: "Unknown action" }), {
          status: 400,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
    }
  } catch (err) {
    console.error("[admin-api] Unexpected error:", err);
    return new Response(JSON.stringify({ error: "Internal server error" }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
