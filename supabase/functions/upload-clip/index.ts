import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";
import { 
  validateProjectId, 
  validateClipId, 
  validateFilename, 
  validateFileSize,
  validateAction,
  validationErrorResponse,
  LIMITS 
} from "../_shared/validation.ts";
import { warmAllServices } from "../_shared/warmup.ts";

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

// Base64url encode helper
const base64UrlEncode = (data: string) => {
  return btoa(data)
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
};

// Generate access token for GCS API
async function getAccessToken(gcpCredentials: { client_email: string; private_key: string }): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const exp = now + 3600;
  
  const header = { alg: 'RS256', typ: 'JWT' };
  const payload = {
    iss: gcpCredentials.client_email,
    scope: 'https://www.googleapis.com/auth/devstorage.read_write',
    aud: 'https://oauth2.googleapis.com/token',
    iat: now,
    exp: exp,
  };

  const encodedHeader = base64UrlEncode(JSON.stringify(header));
  const encodedPayload = base64UrlEncode(JSON.stringify(payload));
  const signatureInput = `${encodedHeader}.${encodedPayload}`;

  const privateKeyPem = gcpCredentials.private_key;
  const pemContents = privateKeyPem
    .replace('-----BEGIN PRIVATE KEY-----', '')
    .replace('-----END PRIVATE KEY-----', '')
    .replace(/\s/g, '');
  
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

  const signature = base64UrlEncode(
    String.fromCharCode(...new Uint8Array(signatureBuffer))
  );

  const jwt = `${signatureInput}.${signature}`;

  const tokenResponse = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: jwt,
    }),
  });

  if (!tokenResponse.ok) {
    const tokenError = await tokenResponse.text();
    console.error('Token exchange failed:', tokenError);
    throw new Error('Failed to authenticate with GCS');
  }

  const { access_token } = await tokenResponse.json();
  return access_token;
}

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    const authHeader = req.headers.get('Authorization');
    if (!authHeader) {
      throw new Error('Missing authorization header');
    }

    const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
    const supabaseServiceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
    
    const token = authHeader.replace('Bearer ', '');
    const supabaseAdmin = createClient(supabaseUrl, supabaseServiceKey);
    
    const { data: { user }, error: userError } = await supabaseAdmin.auth.getUser(token);
    if (userError || !user) {
      console.error('[upload-clip] Auth failed:', userError?.message);
      throw new Error('Unauthorized');
    }
    
    console.log(`[upload-clip] Authenticated user: ${user.id}`);

    const body = await req.json();
    const { action, projectId, clipId, filename, contentType, fileSize } = body;

    // Validate action
    if (!action || (action !== 'get-upload-url' && action !== 'confirm-upload')) {
      return validationErrorResponse('Invalid action. Use "get-upload-url" or "confirm-upload"', corsHeaders);
    }

    // Validate projectId
    const projectIdValidation = validateProjectId(projectId);
    if (!projectIdValidation.valid) {
      return validationErrorResponse(projectIdValidation.error!, corsHeaders);
    }

    // Validate clipId
    const clipIdValidation = validateClipId(clipId);
    if (!clipIdValidation.valid) {
      return validationErrorResponse(clipIdValidation.error!, corsHeaders);
    }

    // Validate filename
    const filenameValidation = validateFilename(filename);
    if (!filenameValidation.valid) {
      return validationErrorResponse(filenameValidation.error!, corsHeaders);
    }

    // Validate file size (for get-upload-url action)
    if (action === 'get-upload-url') {
      const fileSizeValidation = validateFileSize(fileSize);
      if (!fileSizeValidation.valid) {
        return validationErrorResponse(fileSizeValidation.error!, corsHeaders);
      }
    }

    // Verify project belongs to user
    const { data: project, error: projectError } = await supabaseAdmin
      .from('projects')
      .select('id')
      .eq('id', projectId)
      .eq('user_id', user.id)
      .maybeSingle();

    if (projectError) {
      console.error(`[upload-clip] Project lookup error for ${projectId}:`, projectError.message);
      return new Response(
        JSON.stringify({ error: 'Project lookup failed', details: projectError.message }),
        { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    if (!project) {
      console.error(`[upload-clip] Project ${projectId} not found for user ${user.id}`);
      return new Response(
        JSON.stringify({ error: 'Project not found or access denied' }),
        { status: 404, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    // HARD LIMIT: Max 10 clips per project (enforced on get-upload-url)
    if (action === 'get-upload-url') {
      const { count: clipCount, error: countError } = await supabaseAdmin
        .from('clips')
        .select('id', { count: 'exact', head: true })
        .eq('project_id', projectId)
        .is('cancelled_at', null);

      if (countError) {
        console.error('[upload-clip] Failed to count clips:', countError);
        throw new Error('Failed to validate clip count');
      }

      if (clipCount !== null && clipCount >= LIMITS.MAX_CLIPS_PER_PROJECT) {
        console.log(`[upload-clip] Project ${projectId} has ${clipCount} clips (limit: ${LIMITS.MAX_CLIPS_PER_PROJECT})`);
        return new Response(
          JSON.stringify({ 
            error: `Maximum ${LIMITS.MAX_CLIPS_PER_PROJECT} clips per project. Please delete some clips to upload more.`,
            code: 'MAX_CLIPS_EXCEEDED',
            currentCount: clipCount,
            limit: LIMITS.MAX_CLIPS_PER_PROJECT
          }),
          { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
        );
      }
      
      // ENTERPRISE WARM-UP: Pre-warm analyzer and compositor on first clip upload
      // This gives 5-10 minutes of warm time before analysis starts
      // DEBUG: Log the clip count to verify first-clip detection
      console.log(`[upload-clip] Project ${projectId} current clip count: ${clipCount}`);
      
      if (clipCount === 0) {
        const warmupTriggerTime = new Date().toISOString();
        console.log(`[upload-clip] FIRST CLIP DETECTED at ${warmupTriggerTime} - triggering predictive warm-up for project ${projectId}`);
        const warmupStart = Date.now();
        try {
          const warmupResult = await Promise.race([
            warmAllServices(1, 1, 'upload_clip', projectId),
            new Promise<{ timeout: boolean }>(resolve => setTimeout(() => resolve({ timeout: true }), 3000))
          ]);
          console.log(`[upload-clip] Warm-up completed in ${Date.now() - warmupStart}ms:`, JSON.stringify(warmupResult));
        } catch (e) {
          console.log(`[upload-clip] Warm-up error (non-blocking):`, e instanceof Error ? e.message : e);
        }
      } else {
        console.log(`[upload-clip] Not first clip (count: ${clipCount}), skipping warm-up`);
      }
    }

    // Parse GCP credentials
    const gcpCredentialsJson = Deno.env.get('GCP_SERVICE_ACCOUNT_JSON');
    if (!gcpCredentialsJson) {
      throw new Error('GCP credentials not configured');
    }

    let gcpCredentials;
    try {
      gcpCredentials = JSON.parse(gcpCredentialsJson);
    } catch (parseError) {
      console.error('Failed to parse GCP credentials:', parseError);
      throw new Error('Invalid GCP credentials format');
    }

    if (!gcpCredentials.client_email || !gcpCredentials.private_key) {
      throw new Error('GCP credentials missing required fields');
    }

    const bucketName = 'viralnow-raw-clips';
    const objectPath = `${user.id}/${projectId}/${clipId}/${filename}`;
    const gcsUri = `gs://${bucketName}/${objectPath}`;

    if (action === 'get-upload-url') {
      // Generate access token for resumable upload initiation
      const accessToken = await getAccessToken(gcpCredentials);
      
      // Get origin from request headers for CORS support
      // This allows uploads from both dev and production domains
      const requestOrigin = req.headers.get('Origin') || 'https://www.viralnow.ai';
      console.log(`[upload-clip] Request origin: ${requestOrigin}`);
      
      // Initiate resumable upload to get upload URL
      // Include X-Upload-Content-Length for large file support
      const headers: Record<string, string> = {
        'Authorization': `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
        'X-Upload-Content-Type': contentType || 'video/mp4',
        'Origin': requestOrigin,
      };
      
      // Add content length header for large files (required for chunked upload)
      if (fileSize) {
        headers['X-Upload-Content-Length'] = fileSize.toString();
      }
      
      console.log(`[upload-clip] Initiating resumable upload for ${objectPath}, size: ${fileSize}`);
      
      const initResponse = await fetch(
        `https://storage.googleapis.com/upload/storage/v1/b/${bucketName}/o?uploadType=resumable&name=${encodeURIComponent(objectPath)}`,
        {
          method: 'POST',
          headers,
          body: JSON.stringify({
            name: objectPath,
            contentType: contentType || 'video/mp4',
          }),
        }
      );

      if (!initResponse.ok) {
        const error = await initResponse.text();
        console.error('Failed to initiate resumable upload:', error);
        throw new Error('Failed to get upload URL');
      }

      const uploadUrl = initResponse.headers.get('Location');
      if (!uploadUrl) {
        throw new Error('No upload URL returned from GCS');
      }

      console.log(`Generated upload URL for clip ${clipId}`);

      return new Response(
        JSON.stringify({ uploadUrl, gcsUri, objectPath }),
        { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    if (action === 'confirm-upload') {
      // Update clip record with GCS URI and file size (if provided)
      const updateData: { gcs_uri: string; status: string; file_size_bytes?: number } = { 
        gcs_uri: gcsUri, 
        status: 'uploaded' 
      };
      
      // Store file size for ETA calculations if provided
      if (fileSize && typeof fileSize === 'number' && fileSize > 0) {
        updateData.file_size_bytes = fileSize;
      }
      
      const { error: updateError } = await supabaseAdmin
        .from('clips')
        .update(updateData)
        .eq('id', clipId);

      if (updateError) {
        console.error('Failed to update clip:', updateError);
        throw new Error('Failed to update clip record');
      }

      console.log(`Clip ${clipId} confirmed with GCS URI: ${gcsUri}, size: ${fileSize}`);

      return new Response(
        JSON.stringify({ success: true, gcsUri }),
        { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    throw new Error('Invalid action. Use "get-upload-url" or "confirm-upload"');

  } catch (error) {
    console.error('Error in upload-clip function:', error);
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    return new Response(
      JSON.stringify({ error: errorMessage }),
      { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }
});
