/**
 * Custom Video Compositor Client
 * 
 * Handles communication with the custom video-compositor Cloud Run service
 * for pixel-perfect WYSIWYG subtitle rendering.
 */

interface CompositorClip {
  id: string;
  gcs_uri: string;
  gcs_uri_noaudio?: string | null;
  noaudio_status?: string | null;
  file_size_bytes?: number | null;
}

interface TimelineSegment {
  clip_id: string;
  segment_id: number | string;
  use_from_clip_start: number;
  use_from_clip_end: number;
  final_start_time: number;
  final_end_time: number;
  script?: {
    spoken_text?: string;
    delivery_type?: string;
  };
  transition?: {
    type: string;
    duration: number;
  };
}

interface SubtitleSettings {
  style_preset?: string;
  size?: string;
  position_offset?: number;
  emphasis_mode?: string;
  highlight_color?: string;
  highlight_background?: string;
  motion_level?: string;
  energy_level?: number;
  words_visible?: string;
  auto_adjust_per_platform?: boolean;
}

interface CompositorRequest {
  outputId: string;
  userId: string;
  projectId: string;
  editPlanId: string;
  clips: CompositorClip[];
  timelineSegments: TimelineSegment[];
  subtitleSettings: SubtitleSettings | null;
  targetWidth?: number;
  targetHeight?: number;
  targetFps?: number;
}

interface CompositorResponse {
  success: boolean;
  requestId?: string;
  outputId: string;
  message?: string;
  error?: string;
}

/**
 * Submit a video composition request to the custom Cloud Run compositor.
 * The compositor processes in the background and updates the outputs table directly.
 * 
 * @param request - The composition request parameters
 * @returns Promise with the compositor response
 */
export async function submitToCustomCompositor(request: CompositorRequest): Promise<CompositorResponse> {
  const compositorUrl = Deno.env.get('CLOUD_RUN_COMPOSITOR_URL');
  
  if (!compositorUrl) {
    throw new Error('CLOUD_RUN_COMPOSITOR_URL not configured');
  }

  // Get GCP service account for Cloud Run authentication
  const gcpServiceAccountJson = Deno.env.get('GCP_SERVICE_ACCOUNT_JSON');
  if (!gcpServiceAccountJson) {
    throw new Error('GCP_SERVICE_ACCOUNT_JSON not configured');
  }

  // Generate identity token for Cloud Run authentication
  const identityToken = await getGCPIdentityToken(gcpServiceAccountJson, compositorUrl);

  const endpoint = `${compositorUrl.replace(/\/$/, '')}/compose`;
  
  console.log(`[customCompositor] Submitting to ${endpoint}`);
  console.log(`[customCompositor] Request: outputId=${request.outputId}, ${request.clips.length} clips, ${request.timelineSegments.length} segments`);
  console.log(`[customCompositor] Subtitle settings:`, JSON.stringify(request.subtitleSettings, null, 2));

  const response = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${identityToken}`,
    },
    body: JSON.stringify({
      outputId: request.outputId,
      userId: request.userId,
      projectId: request.projectId,
      editPlanId: request.editPlanId,
      clips: request.clips,
      timelineSegments: request.timelineSegments,
      subtitleSettings: request.subtitleSettings || {},
      targetWidth: request.targetWidth || 1080,
      targetHeight: request.targetHeight || 1920,
      targetFps: request.targetFps || 30,
    }),
  });

  if (!response.ok) {
    const errorText = await response.text();
    console.error(`[customCompositor] Request failed: ${response.status} ${errorText}`);
    throw new Error(`Custom compositor error: ${response.status} ${errorText}`);
  }

  const result = await response.json();
  console.log(`[customCompositor] Response:`, result);
  
  return result as CompositorResponse;
}

/**
 * Generate a GCP identity token for authenticating with Cloud Run services.
 * Uses the service account to sign a JWT and exchange it for an identity token.
 */
async function getGCPIdentityToken(serviceAccountJson: string, targetAudience: string): Promise<string> {
  const serviceAccount = JSON.parse(serviceAccountJson);
  
  // Create JWT header and payload
  const header = {
    alg: 'RS256',
    typ: 'JWT',
    kid: serviceAccount.private_key_id,
  };
  
  const now = Math.floor(Date.now() / 1000);
  const payload = {
    iss: serviceAccount.client_email,
    sub: serviceAccount.client_email,
    aud: 'https://oauth2.googleapis.com/token',
    iat: now,
    exp: now + 3600,
    target_audience: targetAudience,
  };
  
  // Base64url encode header and payload
  const encodedHeader = base64UrlEncode(JSON.stringify(header));
  const encodedPayload = base64UrlEncode(JSON.stringify(payload));
  const signatureInput = `${encodedHeader}.${encodedPayload}`;
  
  // Sign with RSA-SHA256
  const signature = await signWithRSA(serviceAccount.private_key, signatureInput);
  const jwt = `${signatureInput}.${signature}`;
  
  // Exchange JWT for identity token
  const tokenResponse = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: jwt,
    }),
  });
  
  if (!tokenResponse.ok) {
    const errorText = await tokenResponse.text();
    throw new Error(`Failed to get identity token: ${errorText}`);
  }
  
  const tokenData = await tokenResponse.json();
  return tokenData.id_token;
}

function base64UrlEncode(str: string): string {
  const base64 = btoa(str);
  return base64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function signWithRSA(privateKeyPem: string, data: string): Promise<string> {
  // Import the private key
  const pemContents = privateKeyPem
    .replace(/-----BEGIN PRIVATE KEY-----/, '')
    .replace(/-----END PRIVATE KEY-----/, '')
    .replace(/\s/g, '');
  
  const binaryKey = Uint8Array.from(atob(pemContents), c => c.charCodeAt(0));
  
  const cryptoKey = await crypto.subtle.importKey(
    'pkcs8',
    binaryKey,
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign']
  );
  
  // Sign the data
  const encoder = new TextEncoder();
  const signatureBuffer = await crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',
    cryptoKey,
    encoder.encode(data)
  );
  
  // Convert to base64url
  const signatureArray = new Uint8Array(signatureBuffer);
  let binary = '';
  for (let i = 0; i < signatureArray.length; i++) {
    binary += String.fromCharCode(signatureArray[i]);
  }
  const base64 = btoa(binary);
  return base64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
