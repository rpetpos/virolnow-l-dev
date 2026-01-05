/**
 * @fileoverview Process Logic Set Edge Function
 * 
 * Parses raw creative direction text into structured JSON using AI.
 * Requires JWT authentication + super_admin role.
 * 
 * Called internally by admin-api or directly with proper auth.
 */

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { ALLOWED_FIELD_PATHS, DERIVED_FIELD_PATHS, ENUM_GRADIENTS, ALLOWED_FIELDS_VERSION } from "../_shared/allowedFieldPaths.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

interface ProcessedLogic {
  structured: {
    style_name: string;
    style_description: string;
    global_rules: Record<string, unknown>;
    beats: Array<{
      id: string;
      label: string;
      timing: { start_percent: number; end_percent: number };
      rules: {
        must: Array<{ path: string; op: string; value: unknown; original_text: string }>;
        prefer: Array<{ path: string; op: string; value: unknown; original_text: string }>;
        avoid: Array<{ path: string; op: string; value: unknown; original_text: string }>;
      };
      structures: string[];
      visual_priorities: string[];
    }>;
  };
  injection_text: string;
  render_version: string;
  validation: {
    status: "ready" | "warning" | "error";
    warnings: string[];
    errors: string[];
  };
  allowed_fields_version: string;
  unmapped_rules: string[];
}

Deno.serve(async (req) => {
  // Handle CORS preflight
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  if (req.method !== "POST") {
    return new Response(JSON.stringify({ error: "Method not allowed" }), {
      status: 405,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
  const supabaseServiceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const supabaseAdmin = createClient(supabaseUrl, supabaseServiceKey);

  // Validate JWT
  const authHeader = req.headers.get("authorization");
  if (!authHeader?.startsWith("Bearer ")) {
    return new Response(JSON.stringify({ error: "Unauthorized" }), {
      status: 401,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  const jwt = authHeader.replace("Bearer ", "");
  const { data: userData, error: userError } = await supabaseAdmin.auth.getUser(jwt);
  
  if (userError || !userData?.user) {
    return new Response(JSON.stringify({ error: "Invalid token" }), {
      status: 401,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  // Verify super_admin role
  const { data: hasRole, error: roleError } = await supabaseAdmin.rpc("has_admin_role", {
    _user_id: userData.user.id,
    _min_role: "super_admin",
  });

  if (roleError || !hasRole) {
    return new Response(JSON.stringify({ error: "Forbidden: super_admin required" }), {
      status: 403,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  // Parse request
  let body: { logic_set_id: string; raw_logic: string };
  try {
    body = await req.json();
  } catch {
    return new Response(JSON.stringify({ error: "Invalid JSON" }), {
      status: 400,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  const { logic_set_id, raw_logic } = body;

  if (!logic_set_id || !raw_logic) {
    return new Response(JSON.stringify({ error: "logic_set_id and raw_logic are required" }), {
      status: 400,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  console.log(`[process-logic-set] Processing logic set ${logic_set_id}`);

  try {
    // Update status to processing
    await supabaseAdmin
      .from("logic_sets")
      .update({ 
        processing_status: "processing",
        processing_error: null,
        updated_at: new Date().toISOString()
      })
      .eq("id", logic_set_id);

    // Build the processing prompt
    const fieldPathsDescription = ALLOWED_FIELD_PATHS
      .map((info) => `- ${info.path}: ${info.description} (type: ${info.type}, operators: ${info.operators.join(", ")}${info.enumValues ? `, values: ${info.enumValues.join(", ")}` : ""})`)
      .join("\n");

    const derivedFieldsDescription = DERIVED_FIELD_PATHS
      .map((info) => `- ${info.path}: ${info.description} (${info.type})`)
      .join("\n");

    const enumGradientsDescription = Object.entries(ENUM_GRADIENTS)
      .map(([fieldPath, gradients]) => 
        Object.entries(gradients).map(([key, values]) => `- "${key}" on ${fieldPath} expands to: ${JSON.stringify(values)}`).join("\n")
      )
      .join("\n");

    const systemPrompt = `You are a video editing logic parser. Convert natural language creative direction into structured JSON.

## AVAILABLE FIELD PATHS (Stage 1 Analysis Fields)
${fieldPathsDescription}

## DERIVED FIELDS (Computed at runtime)
${derivedFieldsDescription}

## ENUM GRADIENTS (Auto-expand these terms)
${enumGradientsDescription}

## OUTPUT FORMAT
Return a JSON object with this structure:
{
  "structured": {
    "style_name": "Name of the style",
    "style_description": "Brief description",
    "global_rules": {
      "energy_arc": "rising" | "falling" | "dynamic" | "steady",
      "max_segment_duration_seconds": number,
      "timing_overlap_allowed": boolean,
      "voiceover_rules": "string describing when to use voiceover",
      "caption_rules": "always" | "never" | "conditional"
    },
    "beats": [
      {
        "id": "slug_id",
        "label": "Human Label",
        "timing": { "start_percent": 0, "end_percent": 25 },
        "rules": {
          "must": [{ "path": "segment.intensity.energy_level", "op": "in", "value": ["high", "very_high"], "original_text": "High energy opening" }],
          "prefer": [],
          "avoid": []
        },
        "structures": [],
        "visual_priorities": ["First priority", "Second priority"]
      }
    ]
  },
  "injection_text": "Formatted text for Stage 2 prompt injection",
  "validation": {
    "status": "ready" | "warning" | "error",
    "warnings": [],
    "errors": []
  },
  "unmapped_rules": ["Any rules that couldn't be mapped to field paths"]
}

## RULES
1. Normalize all timing to 0-100 percent scale
2. Map natural language to field paths using operators: eq, neq, in, gt, gte, lt, lte, contains
3. Expand gradient terms (e.g., "high energy" → ["high", "very_high"])
4. Put unmappable rules in unmapped_rules array with warnings
5. Generate injection_text as formatted prompt text for Stage 2
6. Set validation.status to "ready" if no errors, "warning" if warnings exist, "error" if critical issues`;

    const userPrompt = `Parse this creative direction into structured JSON:

${raw_logic}`;

    // Call Vertex AI (Gemini) for processing
    const gcpServiceAccountJson = Deno.env.get("GCP_SERVICE_ACCOUNT_JSON");
    const vertexProjectId = Deno.env.get("VERTEX_PROJECT_ID");
    const vertexLocation = Deno.env.get("VERTEX_LOCATION") || "us-central1";

    if (!gcpServiceAccountJson || !vertexProjectId) {
      throw new Error("Missing Vertex AI configuration");
    }

    // Parse service account and get access token
    const serviceAccount = JSON.parse(gcpServiceAccountJson);
    const accessToken = await getGoogleAccessToken(serviceAccount);

    const vertexUrl = `https://${vertexLocation}-aiplatform.googleapis.com/v1/projects/${vertexProjectId}/locations/${vertexLocation}/publishers/google/models/gemini-1.5-flash:generateContent`;

    const vertexResponse = await fetch(vertexUrl, {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        contents: [
          { role: "user", parts: [{ text: userPrompt }] }
        ],
        systemInstruction: { parts: [{ text: systemPrompt }] },
        generationConfig: {
          temperature: 0.2,
          maxOutputTokens: 8192,
          responseMimeType: "application/json",
        },
      }),
    });

    if (!vertexResponse.ok) {
      const errorText = await vertexResponse.text();
      throw new Error(`Vertex AI error: ${errorText}`);
    }

    const vertexData = await vertexResponse.json();
    const generatedText = vertexData.candidates?.[0]?.content?.parts?.[0]?.text;

    if (!generatedText) {
      throw new Error("No response from Vertex AI");
    }

    // Parse the generated JSON
    let processedLogic: ProcessedLogic;
    try {
      const parsed = JSON.parse(generatedText);
      processedLogic = {
        ...parsed,
        render_version: "prompt_spec_v1",
        allowed_fields_version: ALLOWED_FIELDS_VERSION,
      };
    } catch (parseError) {
      throw new Error(`Failed to parse AI response: ${parseError}`);
    }

    // Determine final status
    const hasErrors = processedLogic.validation.errors.length > 0;
    const hasWarnings = processedLogic.validation.warnings.length > 0 || processedLogic.unmapped_rules.length > 0;
    
    const processingStatus = hasErrors ? "error" : (hasWarnings ? "ready" : "ready");
    const needsReview = hasWarnings || hasErrors;

    // Update the logic set with processed data
    const { error: updateError } = await supabaseAdmin
      .from("logic_sets")
      .update({
        processed_logic: processedLogic,
        processing_status: processingStatus,
        processing_error: hasErrors ? processedLogic.validation.errors.join("; ") : null,
        needs_review: needsReview,
        updated_at: new Date().toISOString(),
      })
      .eq("id", logic_set_id);

    if (updateError) {
      throw new Error(`Failed to update logic set: ${updateError.message}`);
    }

    console.log(`[process-logic-set] Successfully processed logic set ${logic_set_id}`);

    return new Response(JSON.stringify({
      success: true,
      processed_logic: processedLogic,
      status: processingStatus,
      needs_review: needsReview,
    }), {
      status: 200,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });

  } catch (error) {
    console.error(`[process-logic-set] Error processing logic set ${logic_set_id}:`, error);

    // Update logic set with error status
    await supabaseAdmin
      .from("logic_sets")
      .update({
        processing_status: "error",
        processing_error: error instanceof Error ? error.message : "Unknown error",
        updated_at: new Date().toISOString(),
      })
      .eq("id", logic_set_id);

    return new Response(JSON.stringify({
      error: error instanceof Error ? error.message : "Processing failed",
    }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});

/**
 * Get Google Cloud access token from service account
 */
async function getGoogleAccessToken(serviceAccount: { client_email: string; private_key: string }): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const exp = now + 3600;

  const header = { alg: "RS256", typ: "JWT" };
  const payload = {
    iss: serviceAccount.client_email,
    sub: serviceAccount.client_email,
    aud: "https://oauth2.googleapis.com/token",
    iat: now,
    exp: exp,
    scope: "https://www.googleapis.com/auth/cloud-platform",
  };

  const encoder = new TextEncoder();
  const headerB64 = btoa(JSON.stringify(header)).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
  const payloadB64 = btoa(JSON.stringify(payload)).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
  const signInput = `${headerB64}.${payloadB64}`;

  // Import the private key
  const pemContents = serviceAccount.private_key
    .replace(/-----BEGIN PRIVATE KEY-----/, "")
    .replace(/-----END PRIVATE KEY-----/, "")
    .replace(/\n/g, "");
  const binaryKey = Uint8Array.from(atob(pemContents), (c) => c.charCodeAt(0));

  const cryptoKey = await crypto.subtle.importKey(
    "pkcs8",
    binaryKey,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"]
  );

  const signature = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    cryptoKey,
    encoder.encode(signInput)
  );

  const signatureB64 = btoa(String.fromCharCode(...new Uint8Array(signature)))
    .replace(/=/g, "")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");

  const jwt = `${signInput}.${signatureB64}`;

  // Exchange JWT for access token
  const tokenResponse = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: `grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer&assertion=${jwt}`,
  });

  const tokenData = await tokenResponse.json();
  if (!tokenData.access_token) {
    throw new Error("Failed to get access token");
  }

  return tokenData.access_token;
}
