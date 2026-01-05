// ElevenLabs TTS client for voiceover generation with word-level timestamps

const ELEVENLABS_API_KEY = Deno.env.get('ELEVENLABS_API_KEY');
const ELEVENLABS_VOICE_ID = Deno.env.get('ELEVENLABS_VOICE_ID') || 'EXAVITQu4vr4xnSDxMaL'; // Sarah as fallback

// GCS bucket for TTS audio files
const TTS_GCS_BUCKET = 'viralnow-raw-clips';
const TTS_PREFIX = 'tts';

interface GcpServiceAccount {
  client_email: string;
  private_key: string;
}

export interface WordTiming {
  word: string;
  start: number; // seconds from audio start
  end: number;   // seconds from audio start
}

export interface TtsResult {
  audioUrl: string;
  wordTimings: WordTiming[];
}

/**
 * Upload audio bytes to GCS and return a signed URL for Shotstack access
 */
async function uploadAudioToGcs(
  audioBuffer: ArrayBuffer,
  fileName: string
): Promise<string> {
  const serviceAccountJson = Deno.env.get('GCP_SERVICE_ACCOUNT_JSON');
  if (!serviceAccountJson) {
    throw new Error('GCP_SERVICE_ACCOUNT_JSON not configured');
  }

  const serviceAccount: GcpServiceAccount = JSON.parse(serviceAccountJson);
  const objectPath = `${TTS_PREFIX}/${fileName}`;

  console.log(`[TTS] Uploading audio to gs://${TTS_GCS_BUCKET}/${objectPath}`);

  // Get OAuth token for GCS upload
  const token = await getGcsAccessToken(serviceAccount);

  // Upload to GCS using JSON API
  const uploadUrl = `https://storage.googleapis.com/upload/storage/v1/b/${TTS_GCS_BUCKET}/o?uploadType=media&name=${encodeURIComponent(objectPath)}`;
  
  const uploadResponse = await fetch(uploadUrl, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${token}`,
      'Content-Type': 'audio/mpeg',
    },
    body: audioBuffer,
  });

  if (!uploadResponse.ok) {
    const errorText = await uploadResponse.text();
    throw new Error(`GCS upload failed: ${uploadResponse.status} - ${errorText}`);
  }

  console.log(`[TTS] Audio uploaded successfully to ${objectPath}`);

  // Generate signed URL for Shotstack access (4 hour expiration to ensure it doesn't expire during render queue)
  const signedUrl = await generateSignedUrlForTts(`gs://${TTS_GCS_BUCKET}/${objectPath}`, 240);
  return signedUrl;
}

/**
 * Get OAuth access token for GCS using service account
 */
async function getGcsAccessToken(serviceAccount: GcpServiceAccount): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const exp = now + 3600; // 1 hour

  // JWT header and claims
  const header = { alg: 'RS256', typ: 'JWT' };
  const claims = {
    iss: serviceAccount.client_email,
    scope: 'https://www.googleapis.com/auth/cloud-platform',
    aud: 'https://oauth2.googleapis.com/token',
    iat: now,
    exp: exp,
  };

  // Encode header and claims
  const encodedHeader = btoa(JSON.stringify(header)).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
  const encodedClaims = btoa(JSON.stringify(claims)).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
  const signatureInput = `${encodedHeader}.${encodedClaims}`;

  // Sign with RSA-SHA256
  const privateKeyPem = serviceAccount.private_key;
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

  const encoder = new TextEncoder();
  const signature = await crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',
    cryptoKey,
    encoder.encode(signatureInput)
  );

  const encodedSignature = btoa(String.fromCharCode(...new Uint8Array(signature)))
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');

  const jwt = `${signatureInput}.${encodedSignature}`;

  // Exchange JWT for access token
  const tokenResponse = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: `grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer&assertion=${jwt}`,
  });

  if (!tokenResponse.ok) {
    const errorText = await tokenResponse.text();
    throw new Error(`OAuth token exchange failed: ${tokenResponse.status} - ${errorText}`);
  }

  const tokenData = await tokenResponse.json();
  return tokenData.access_token;
}

/**
 * Generate a signed URL for a GCS TTS audio file (V4 signing)
 */
async function generateSignedUrlForTts(gcsUri: string, expirationMinutes: number): Promise<string> {
  const serviceAccountJson = Deno.env.get('GCP_SERVICE_ACCOUNT_JSON');
  if (!serviceAccountJson) {
    throw new Error('GCP_SERVICE_ACCOUNT_JSON not configured');
  }

  const serviceAccount: GcpServiceAccount = JSON.parse(serviceAccountJson);

  // Parse GCS URI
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

  // Encode object path
  const encodedObjectPath = objectPath.split('/').map(segment => encodeURIComponent(segment)).join('/');

  // Build canonical query string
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

  // Hash canonical request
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

  // Sign with RSA-SHA256
  const privateKeyPem = serviceAccount.private_key;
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

  const signature = await crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',
    cryptoKey,
    encoder.encode(stringToSign)
  );

  // Hex encode signature
  const signatureHex = Array.from(new Uint8Array(signature))
    .map(b => b.toString(16).padStart(2, '0'))
    .join('');

  const signedUrl = `https://${host}${canonicalUri}?${canonicalQueryString}&X-Goog-Signature=${signatureHex}`;

  return signedUrl;
}

/**
 * Synthesize voiceover audio with word-level timestamps using ElevenLabs TTS
 * Returns audio URL and word timings for synchronized subtitles
 */
export async function synthesizeVoiceWithTimestamps(
  text: string,
  segmentKey: string
): Promise<TtsResult> {
  const emptyResult: TtsResult = { audioUrl: '', wordTimings: [] };

  // Skip empty or whitespace-only text
  if (!text || text.trim().length === 0) {
    console.log(`[TTS] Skipping empty text for segment ${segmentKey}`);
    return emptyResult;
  }

  if (!ELEVENLABS_API_KEY) {
    console.error('[TTS] ELEVENLABS_API_KEY not configured');
    return emptyResult;
  }

  const voiceId = ELEVENLABS_VOICE_ID;
  console.log(`[TTS] Synthesizing voice with timestamps for segment ${segmentKey}: "${text.substring(0, 50)}..."`);

  try {
    // Call ElevenLabs TTS API with timestamps using V3 Alpha model
    const response = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${voiceId}/with-timestamps`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'xi-api-key': ELEVENLABS_API_KEY,
      },
      body: JSON.stringify({
        text: text.trim(),
        model_id: 'eleven_v3',  // ElevenLabs V3 Alpha - most natural and expressive
        voice_settings: {
          stability: 0.5,        // Natural balance (V3 requires 0.0, 0.5, or 1.0)
          similarity_boost: 0.8, // Higher similarity for voice consistency
          style: 0.5,            // Moderate style for engaging delivery
          use_speaker_boost: true,
        },
      }),
    });

    if (!response.ok) {
      const errorText = await response.text();
      console.error(`[TTS] ElevenLabs API error: ${response.status} - ${errorText}`);
      return emptyResult;
    }

    // Parse response JSON which contains audio_base64 and alignment data
    const responseData = await response.json();
    
    // Decode base64 audio
    const audioBase64 = responseData.audio_base64;
    if (!audioBase64) {
      console.error('[TTS] No audio_base64 in response');
      return emptyResult;
    }

    const binaryString = atob(audioBase64);
    const audioBuffer = new ArrayBuffer(binaryString.length);
    const view = new Uint8Array(audioBuffer);
    for (let i = 0; i < binaryString.length; i++) {
      view[i] = binaryString.charCodeAt(i);
    }
    
    console.log(`[TTS] Received ${audioBuffer.byteLength} bytes of audio`);

    // Extract word timings from alignment data
    const wordTimings: WordTiming[] = [];
    const alignment = responseData.alignment;
    
    if (alignment && alignment.characters && alignment.character_start_times_seconds && alignment.character_end_times_seconds) {
      // ElevenLabs returns character-level timing, we need to aggregate to word level
      const chars = alignment.characters as string[];
      const startTimes = alignment.character_start_times_seconds as number[];
      const endTimes = alignment.character_end_times_seconds as number[];
      
      let currentWord = '';
      let wordStartTime = 0;
      let wordEndTime = 0;
      
      for (let i = 0; i < chars.length; i++) {
        const char = chars[i];
        
        if (char === ' ' || char === '\n' || char === '\t') {
          // End of word
          if (currentWord.trim()) {
            wordTimings.push({
              word: currentWord.trim(),
              start: wordStartTime,
              end: wordEndTime
            });
          }
          currentWord = '';
        } else {
          if (currentWord === '') {
            wordStartTime = startTimes[i];
          }
          currentWord += char;
          wordEndTime = endTimes[i];
        }
      }
      
      // Don't forget the last word
      if (currentWord.trim()) {
        wordTimings.push({
          word: currentWord.trim(),
          start: wordStartTime,
          end: wordEndTime
        });
      }
      
      // Validate and fix word timings to ensure no overlaps
      // This prevents subtitle overlap caused by inconsistent ElevenLabs timing data
      for (let i = 0; i < wordTimings.length; i++) {
        const word = wordTimings[i];
        
        // Ensure end is always after start (minimum 50ms duration)
        if (word.end <= word.start) {
          word.end = word.start + 0.05;
        }
        
        // Ensure this word starts after the previous word ends
        if (i > 0) {
          const prevWord = wordTimings[i - 1];
          if (word.start < prevWord.end) {
            // Gap the previous word's end slightly before this word's start
            prevWord.end = Math.max(prevWord.start + 0.05, word.start - 0.01);
          }
        }
      }
      
      console.log(`[TTS] Extracted ${wordTimings.length} word timings from alignment data`);
    } else {
      console.log('[TTS] No alignment data in response, will use estimated timings');
    }

    // Upload to GCS with unique filename
    const fileName = `${segmentKey}_${Date.now()}.mp3`;
    const signedUrl = await uploadAudioToGcs(audioBuffer, fileName);
    
    console.log(`[TTS] Successfully synthesized and uploaded audio for ${segmentKey}`);
    return { audioUrl: signedUrl, wordTimings };

  } catch (error) {
    console.error(`[TTS] Error synthesizing voice for segment ${segmentKey}:`, error);
    return emptyResult;
  }
}

/**
 * Legacy function for backwards compatibility - just returns audio URL
 */
export async function synthesizeVoiceForSegment(
  text: string,
  segmentKey: string
): Promise<string> {
  const result = await synthesizeVoiceWithTimestamps(text, segmentKey);
  return result.audioUrl;
}