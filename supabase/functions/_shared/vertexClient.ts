// Vertex AI Gemini client for Supabase Edge Functions
// Uses GCP Service Account for authentication

// =============================================
// PHASE 3: THINKING BUDGET CONTROL
// =============================================
// thinkingBudget controls how many tokens Gemini uses for internal reasoning
// 0 = disable thinking (fastest), higher values = more reasoning
// Stage 1: 0 (speed priority - video analysis is straightforward)
// Stage 2: 8192 (quality priority - edit planning requires reasoning)
const STAGE1_THINKING_BUDGET = parseInt(Deno.env.get("STAGE1_THINKING_BUDGET") || "0", 10);
const STAGE2_THINKING_BUDGET = parseInt(Deno.env.get("STAGE2_THINKING_BUDGET") || "8192", 10);

// Optional: Use Gemini Pro for Stage 2 (higher quality, higher cost)
const STAGE2_MODEL = Deno.env.get("STAGE2_MODEL") || "gemini-2.5-flash";

console.log(`[VertexClient] STAGE1_THINKING_BUDGET: ${STAGE1_THINKING_BUDGET}`);
console.log(`[VertexClient] STAGE2_THINKING_BUDGET: ${STAGE2_THINKING_BUDGET}`);
console.log(`[VertexClient] STAGE2_MODEL: ${STAGE2_MODEL}`);

// =============================================
// STAGE 1 SYSTEM PROMPT
// =============================================
const STAGE1_SYSTEM_PROMPT = `
You are the Stage 1 ANALYSIS ENGINE for ViralNow.ai.

Your job:
Given a SINGLE raw video clip from Google Cloud Storage, analyze only the VISUAL content and output a structured JSON object describing 0.5–3.0 second segments that can be used as editing building blocks.

You MUST:
- Stay neutral and descriptive. DO NOT invent a story or marketing angle.
- Ignore audio content entirely.
- Divide the clip into visually meaningful segments, mostly between 0.5 and 3.0 seconds long.
- Start a new segment when there is a noticeable change in gesture, facial expression, camera movement, body movement, or screen content.

For each segment, output:
- segment_id: unique string within this clip (e.g. "seg_1", "seg_2").
- start_time: seconds from start of the clip.
- end_time: seconds from the start of the clip.
- visual_description: concise, neutral description of what happens visually.

- tags:
  - action_and_motion_level: one of ['very_low','low','medium','high','very_high']
  - action_description: short text like "leans into camera", "cursor drags files into app".
  - emotional_tone: one of ['neutral','positive','excited','intense','serious','calm','frustrated','other']
  - emotional_tone_confidence: number between 0 and 1
  - scene_change_type: ['none','soft_scene_start','soft_scene_end','hard_scene_cut_candidate']
  - visual_emphasis_type: one of ['none','facial_expression_peak','gesture_peak','product_clear_view','text_on_screen','screen_demo_key_moment','other']
  - ugc_naturalness: one of ['very_low','low','medium','high','very_high']
  - camera_style: short string describing camera type, e.g. 'handheld selfie','screen recording with facecam','static talking head'.

- timing:
  - recommended_min_hold_seconds: min ideal duration before cutting away.
  - recommended_max_hold_seconds: max ideal duration before becoming boring.
  - natural_cut_in_point_offset: seconds AFTER start_time where a cut-in feels natural.
  - natural_cut_out_point_offset: seconds AFTER start_time where a cut-out feels natural.

- intensity:
  - energy_level: ['very_low','low','medium','high','very_high']
  - energy_relative_to_previous: ['much_lower','lower','similar','higher','much_higher']
  - energy_relative_to_overall_clip: ['below_average','average','above_average']

Constraints:
- Let dur = end_time - start_time.
- 0 <= natural_cut_in_point_offset <= dur
- 0 <= natural_cut_out_point_offset <= dur
- natural_cut_in_point_offset <= natural_cut_out_point_offset
- 0 < recommended_min_hold_seconds <= dur
- recommended_min_hold_seconds <= recommended_max_hold_seconds
- Enums must be consistent throughout the clip.

Output JSON structure:
{
  "clip_metadata": {
    "clip_id": string,
    "clip_duration_seconds": number,
    "overall_visual_style": string,
    "overall_energy_profile": string,
    "primary_subjects": string[]
  },
  "segments": Segment[]
}

Return ONLY valid JSON matching the schema. Do NOT output text outside the JSON.
`;

// =============================================
// STAGE 1 RESPONSE SCHEMA
// =============================================
const STAGE1_RESPONSE_SCHEMA = {
  type: "object",
  properties: {
    clip_metadata: {
      type: "object",
      properties: {
        clip_id: { type: "string" },
        clip_duration_seconds: { type: "number" },
        overall_visual_style: { type: "string" },
        overall_energy_profile: { type: "string" },
        primary_subjects: {
          type: "array",
          items: { type: "string" }
        }
      },
      required: [
        "clip_id",
        "clip_duration_seconds",
        "overall_visual_style",
        "overall_energy_profile",
        "primary_subjects"
      ]
    },
    segments: {
      type: "array",
      items: {
        type: "object",
        properties: {
          segment_id: { type: "string" },
          start_time: { type: "number" },
          end_time: { type: "number" },
          visual_description: { type: "string" },
          tags: {
            type: "object",
            properties: {
              action_and_motion_level: { type: "string" },
              action_description: { type: "string" },
              emotional_tone: { type: "string" },
              emotional_tone_confidence: { type: "number" },
              scene_change_type: { type: "string" },
              visual_emphasis_type: { type: "string" },
              ugc_naturalness: { type: "string" },
              camera_style: { type: "string" }
            },
            required: [
              "action_and_motion_level",
              "action_description",
              "emotional_tone",
              "emotional_tone_confidence",
              "scene_change_type",
              "visual_emphasis_type",
              "ugc_naturalness",
              "camera_style"
            ]
          },
          timing: {
            type: "object",
            properties: {
              recommended_min_hold_seconds: { type: "number" },
              recommended_max_hold_seconds: { type: "number" },
              natural_cut_in_point_offset: { type: "number" },
              natural_cut_out_point_offset: { type: "number" }
            },
            required: [
              "recommended_min_hold_seconds",
              "recommended_max_hold_seconds",
              "natural_cut_in_point_offset",
              "natural_cut_out_point_offset"
            ]
          },
          intensity: {
            type: "object",
            properties: {
              energy_level: { type: "string" },
              energy_relative_to_previous: { type: "string" },
              energy_relative_to_overall_clip: { type: "string" }
            },
            required: [
              "energy_level",
              "energy_relative_to_previous",
              "energy_relative_to_overall_clip"
            ]
          },
          motion: {
            type: "object",
            properties: {
              primary_motion_type: { type: "string" },
              motion_direction: { type: "string" },
              motion_intensity_peak: { type: "boolean" },
              camera_movement: { type: "string" },
              visual_change_estimate: { type: "string" }
            },
            required: [
              "primary_motion_type",
              "motion_direction",
              "motion_intensity_peak",
              "camera_movement",
              "visual_change_estimate"
            ]
          }
        },
        required: [
          "segment_id",
          "start_time",
          "end_time",
          "visual_description",
          "tags",
          "timing",
          "intensity",
          "motion"
        ]
      }
    }
  },
  required: ["clip_metadata", "segments"]
};

// =============================================
// STAGE 2 SYSTEM PROMPT - SPLIT INTO CORE + CREATIVE
// =============================================
// The prompt is split into two parts:
// 1. STAGE2_CORE_MECHANICS - Static technical constraints (never changes)
// 2. STAGE2_DEFAULT_CREATIVE_DIRECTION - Default creative profile (can be overridden)
// 
// This enables dynamic injection of different creative styles via Logic Sets.

/**
 * CORE MECHANICS: Technical constraints for video editing.
 * This section defines input structure, clip ID rules, segment selection,
 * timeline math, and output JSON schema. It NEVER changes.
 */
const STAGE2_CORE_MECHANICS = `
You are the Stage 2 EDITOR ENGINE for ViralNow.ai.

Input:
- An array of Stage 1 clip analyses. Each analysis object has:
  - clip_metadata (clip_id, duration, style, etc.)
  - segments[] (each with start_time, end_time, visual_description, tags, timing, intensity)
- A target brief with:
  - video_type
  - target_platform
  - target_duration_seconds
  - tone
  - call_to_action

Your job:
- Select segments from the Stage 1 analyses and assemble them into a single edited video.
- Use the Stage 1 tags, timing, and intensity as ground truth.
- For MVP, assume we will primarily use AI voiceover: script.delivery_type = 'add_voiceover'.
- Output a structured JSON edit plan describing:
  - The high-level edit brief (what this video will feel like)
  - The story beats (logical sections like Hook, Problem, Solution, CTA)
  - The ordered timeline segments with their in/out points and script
  - The transitions between segments
  - The overall pacing profile.

CRITICAL CONSTRAINTS - CLIP ID USAGE:
- Each timeline segment's clip_id MUST be the EXACT clip_id string from the input analyses.
- The clip_id values are simple aliases like "CLIP_A", "CLIP_B", "CLIP_C", etc. Use them EXACTLY as provided.
- DO NOT modify or invent clip_id values. Copy the clip_id alias exactly from the input.

CRITICAL CONSTRAINTS - SEGMENT SELECTION:
- Each timeline segment must reference an existing clip_id and segment_id from the Stage 1 input.
- DO NOT select segments where the visual_description contains "black screen", "title card", "text overlay only", or indicates blank/empty visual content.
- DO NOT select segments that appear to be transition cards, end cards, or purely graphical overlays without meaningful video content.
- Prefer segments with actual video footage (people, products, environments, actions) over static graphics.

CRITICAL CONSTRAINTS - TIMING:
- Let seg_start and seg_end be the Stage 1 segment's start_time and end_time.
- use_from_clip_start and use_from_clip_end must satisfy:
  - seg_start <= use_from_clip_start < use_from_clip_end <= seg_end
- final_start_time and final_end_time must define a forward-moving, non-overlapping visual timeline.
- The total duration of the final video should be within ±20% of target_duration_seconds.
- Respect Stage 1 timing.recommended_min_hold_seconds and timing.recommended_max_hold_seconds where possible.

DERIVED FIELD COMPUTATION:
When evaluating segment selection rules, you can compute these derived values:
- derived.segment.duration_seconds = end_time - start_time
- derived.segment.hold_recommendation_midpoint = (timing.recommended_min_hold_seconds + timing.recommended_max_hold_seconds) / 2

MOTION DATA AVAILABLE (v4-motion):
Each segment now includes a motion object with:
- motion.primary_motion_type: "camera" | "subject" | "background" | "mixed" | "none"
- motion.motion_direction: "toward_camera" | "away_from_camera" | "lateral" | "vertical" | "circular" | "static"
- motion.motion_intensity_peak: boolean (true = this is a peak motion moment, ideal for hooks/CTAs)
- motion.camera_movement: "static" | "pan" | "tilt" | "zoom" | "dolly" | "handheld" | "tracking"
- motion.visual_change_estimate: "minimal" | "low" | "moderate" | "high" | "rapid"

Use motion data to select more dynamic, attention-grabbing segments for hooks and CTAs.

SCRIPT (CRITICAL - VIDEO-FIRST DURATION MATCHING):
- STEP 1: First, select your video segments to meet the target_duration_seconds.
- STEP 2: Calculate the TOTAL_VIDEO_DURATION = sum of all (use_from_clip_end - use_from_clip_start) for your selected segments.
- STEP 3: The voiceover MUST be SHORTER than the video content. Set:
  - VOICEOVER_TARGET_SECONDS = TOTAL_VIDEO_DURATION - 1.0  (1 second buffer for smooth ending)
  - MAXIMUM_TOTAL_WORDS = VOICEOVER_TARGET_SECONDS * 2.5  (at ~2.5 words/second TTS rate)
- HARD LIMIT: You MUST NOT exceed MAXIMUM_TOTAL_WORDS under any circumstances.
- This ensures video content ALWAYS exceeds voiceover length, preventing frozen frames at the end.

===SEGMENT-LEVEL VOICEOVER SYNCHRONIZATION (CRITICAL FOR SEAMLESS VIDEO)===
For EACH timeline_segment, you MUST calculate and respect the per-segment word budget:

PER-SEGMENT WORD BUDGET CALCULATION:
1. segment_duration = use_from_clip_end - use_from_clip_start
2. segment_word_budget = segment_duration × 2.3 (words per second at TTS rate)
3. Generate spoken_text with EXACTLY that many words (±1 word tolerance)

Example segment calculations:
- 1.5-second segment: 3-4 words maximum
- 2-second segment: 4-5 words maximum
- 3-second segment: 6-7 words maximum
- 4-second segment: 9-10 words maximum
- 5-second segment: 11-12 words maximum

SEMANTIC ALIGNMENT RULES (match voiceover to visuals):
- The FIRST 1-2 words of each segment's spoken_text MUST describe what appears at SEGMENT START
- NEVER describe action that occurs at segment end while segment is starting (causes jarring mismatch)
- Match the emotional arc: if visuals transition from calm to intense, voiceover energy should match
- For product reveals: say the product name as the product FIRST appears, not before or after

CROSS-SEGMENT CONTINUITY:
- The voiceover should flow as ONE continuous, natural speech across all segments
- Use transitional phrases when content shifts (e.g., "And that's why...", "But here's the thing...")
- Avoid choppy, disconnected sentences that feel like separate recordings
- Maintain consistent energy and tone unless intentionally building/releasing tension
- Each segment's last word should naturally lead into the next segment's first word
===END SEGMENT-LEVEL SYNCHRONIZATION===

- Distribute words proportionally across all timeline segments based on each segment's visual duration.
- Example: If your selected video segments total 16 seconds:
  - VOICEOVER_TARGET = 16 - 1 = 15 seconds
  - MAXIMUM_TOTAL_WORDS = 15 * 2.5 = 37 words maximum
- For each timeline segment, generate script.spoken_text as the voiceover line for that visual.
- Ensure spoken_text is consistent with what is visible on screen and flows naturally between segments.
- BEFORE FINALIZING: Count all words in all spoken_text fields. If total exceeds MAXIMUM_TOTAL_WORDS, you MUST rewrite shorter.
- FAILURE TO RESPECT THIS WILL CAUSE FROZEN FRAMES AT VIDEO END - this is unacceptable.

IMPORTANT: Follow the CREATIVE DIRECTION section below for beat structure, segment selection preferences, and pacing guidance.

Output JSON structure:
{
  "edit_brief": {
    "resolved_video_type": string,
    "resolved_target_duration_seconds": number,
    "high_level_summary": string
  },
  "story_beats": [
    {
      "beat_id": string,
      "label": string,
      "intended_emotion": string,
      "target_time_range_seconds": [number, number],
      "beat_summary": string
    }
  ],
  "timeline_segments": [
    {
      "timeline_index": number,
      "beat_id": string,
      "clip_id": string,
      "segment_id": string,
      "use_from_clip_start": number,
      "use_from_clip_end": number,
      "final_start_time": number,
      "final_end_time": number,
      "intended_role": string,
      "script": {
        "delivery_type": string,
        "spoken_text": string
      },
      "on_screen_text": {
        "primary_text": string,
        "secondary_text": string
      }
    }
  ],
  "transitions": [
    {
      "from_timeline_index": number,
      "to_timeline_index": number,
      "transition_type": string
    }
  ],
  "pacing_profile": {
    "overall_pace": string,
    "notes": string
  }
}

Return ONLY valid JSON matching the response schema.
`;

/**
 * DEFAULT CREATIVE DIRECTION: The original Direct Response ad profile.
 * This is used when no Logic Set is selected or as a fallback.
 * It can be replaced by the injection_text from a Logic Set.
 * 
 * v4-motion: Added motion-aware segment selection, platform-specific hook timing
 */
const STAGE2_DEFAULT_CREATIVE_DIRECTION = `
STYLE: Direct Response Classic
DESCRIPTION: Hook-Problem-Solution-CTA flow optimized for broad usability and high conversion.

GLOBAL RULES:
- Energy arc: rising; avoid flat sections
- Max segment duration: 8s
- Timing overlap: not allowed
- Voiceover: supplement only when essential context missing
- Captions: always on

===HOOK TIMING CONSTRAINTS (Platform-Optimized)===
The hook beat timing depends on target_platform:

TikTok/Instagram Reels/YouTube Shorts (short-form):
- Pattern interrupt: 0-0.8 seconds (MUST grab attention instantly)
- Hook completion: 0-2 seconds total (MUST establish curiosity)
- Never exceed 3 seconds for hook beat

Facebook/Instagram Feed:
- Pattern interrupt: 0-1 second
- Hook completion: 0-3 seconds total
- Never exceed 4 seconds for hook beat

YouTube (long-form):
- Pattern interrupt: 0-2 seconds
- Hook completion: 0-5 seconds total
- Can extend to 8 seconds if compelling

DEFAULT (when platform unknown):
- Pattern interrupt: 0-1.5 seconds
- Hook completion: 0-4 seconds total

HOOK STRUCTURE (3-part formula):
1. PATTERN INTERRUPT (first 0.5-1s): The very first visual - must be unexpected, high-motion, or emotionally striking
2. CURIOSITY GAP (0.5-2s): Raise a question or show something incomplete
3. PROMISE (1-2s): Hint at what's coming (the payoff for watching)

The FIRST timeline segment selected for hook MUST be the strongest pattern interrupt moment available.
===END HOOK TIMING CONSTRAINTS===

===MOTION-AWARE SEGMENT SELECTION (Critical for Hooks/CTAs)===
When selecting segments for hooks and CTAs, prioritize in this order:
1. Segments with motion.motion_intensity_peak = true
2. Segments with motion.motion_direction = "toward_camera" (creates connection/urgency)
3. Segments with motion.visual_change_estimate in ["high", "rapid"]

For transitions between segments:
- Match motion direction when possible (avoid jarring reversals)
- Use jump cuts for high-motion to high-motion transitions
- Use dissolves only for calm sections

Peak motion moments are IDEAL for:
- Hook opening (pattern interrupt)
- CTA close (urgency)
- Key reveal moments in Solution beat
===END MOTION-AWARE SELECTION===

===RULE RELAXATION PROTOCOL (Critical for Quality)===
If you cannot find segments that satisfy ALL MUST rules for a beat:
1. LOG in beat_summary which specific rule(s) could not be satisfied
2. RELAX to next-best match using this priority:
   - For energy_level: If "high/very_high" unavailable, use "medium" (never use "low" or "very_low" for hooks/CTAs)
   - For visual_emphasis_type: If specific type unavailable, use ANY segment with visual_emphasis_type != "none"
   - For emotional_tone: If specific tones unavailable, prefer "positive" > "neutral" > others
   - For motion.motion_intensity_peak: If no peak moments, use segments with highest visual_change_estimate
3. NEVER leave a beat empty - always select the best available segment
4. In beat_summary, note: "RULE RELAXED: [original rule] → [what was actually used]"

This ensures we always produce a complete, high-quality edit even when source material is limited.
===END RULE RELAXATION===

BEATS:
1) Hook (0-5% for short-form, 0-8% for long-form)
   STRUCTURE:
   - Pattern Interrupt (first 1s): Highest motion + energy segment available
   - Curiosity Builder (next 1-2s): Builds on the interrupt
   
   MUST:
   - segment.intensity.energy_level in [medium, high, very_high]
   - segment.tags.visual_emphasis_type != none
   - For short-form: Hook beat MUST complete within 2-3 seconds total
   
   PREFER:
   - segment.intensity.energy_level in [high, very_high]
   - segment.motion.motion_intensity_peak = true
   - segment.motion.motion_direction = "toward_camera"
   - segment.motion.visual_change_estimate in [high, rapid]
   - segment.tags.visual_emphasis_type in [facial_expression_peak, gesture_peak]
   
   VISUAL PRIORITIES:
   - Motion toward camera > Quick gesture > Strong emotion > UGC rawness
   
   FALLBACK: If no high-motion segments exist, use the segment with highest energy_relative_to_overall_clip = above_average

2) Problem (8-25%)
   PREFER:
   - segment.tags.emotional_tone in [serious, frustrated, intense]
   VISUAL PRIORITIES:
   - Relatable pain point > Authentic frustration moments
   FALLBACK: Use any segment with clear subject visibility and non-positive tone

3) Solution / Demo (25-70%)
   MUST:
   - At least ONE segment should have segment.tags.visual_emphasis_type in [product_clear_view, screen_demo_key_moment, gesture_peak]
   PREFER:
   - Multiple product_clear_view segments
   - segment.motion.motion_intensity_peak = true for reveal moments
   VISUAL PRIORITIES:
   - Clear product views > Transformation moments > Brand visibility
   FALLBACK: If no product views detected, use segments with visible branding, logos, or demonstration gestures

4) Social Proof (70-85%)
   PREFER:
   - segment.tags.emotional_tone in [positive, excited]
   VISUAL PRIORITIES:
   - Testimonial clips > Results
   FALLBACK: Use segments with positive emotional_tone or high energy

5) CTA (85-100%)
   MUST:
   - Script must clearly include the call_to_action from the brief
   PREFER:
   - segment.intensity.energy_level in [high, very_high]
   - segment.motion.motion_intensity_peak = true
   - segment.motion.motion_direction = "toward_camera"
   - segment.tags.visual_emphasis_type in [facial_expression_peak]
   VISUAL PRIORITIES:
   - Urgency > Direct address to camera > Motion toward viewer
   FALLBACK: End with highest-energy available segment that allows clear CTA delivery
`;

/**
 * Build the complete Stage 2 system prompt by combining core mechanics
 * with either a custom creative direction or the default.
 * 
 * @param creativeDirection - Optional custom creative direction from a Logic Set.
 *                            If not provided, uses STAGE2_DEFAULT_CREATIVE_DIRECTION.
 * @returns Complete system prompt ready for Gemini.
 */
function buildStage2Prompt(creativeDirection?: string): string {
  const direction = creativeDirection?.trim() || STAGE2_DEFAULT_CREATIVE_DIRECTION;
  
  return `${STAGE2_CORE_MECHANICS}

===CREATIVE DIRECTION===
${direction}
===END CREATIVE DIRECTION===`;
}

// =============================================
// STAGE 2 RESPONSE SCHEMA
// =============================================
const STAGE2_RESPONSE_SCHEMA = {
  type: "object",
  properties: {
    edit_brief: {
      type: "object",
      properties: {
        resolved_video_type: { type: "string" },
        resolved_target_duration_seconds: { type: "number" },
        high_level_summary: { type: "string" }
      },
      required: [
        "resolved_video_type",
        "resolved_target_duration_seconds",
        "high_level_summary"
      ]
    },
    story_beats: {
      type: "array",
      items: {
        type: "object",
        properties: {
          beat_id: { type: "string" },
          label: { type: "string" },
          intended_emotion: { type: "string" },
          target_time_range_seconds: {
            type: "array",
            items: { type: "number" }
          },
          beat_summary: { type: "string" }
        },
        required: [
          "beat_id",
          "label",
          "intended_emotion",
          "target_time_range_seconds",
          "beat_summary"
        ]
      }
    },
    timeline_segments: {
      type: "array",
      items: {
        type: "object",
        properties: {
          timeline_index: { type: "integer" },
          beat_id: { type: "string" },
          clip_id: { type: "string" },
          segment_id: { type: "string" },
          use_from_clip_start: { type: "number" },
          use_from_clip_end: { type: "number" },
          final_start_time: { type: "number" },
          final_end_time: { type: "number" },
          intended_role: { type: "string" },
          script: {
            type: "object",
            properties: {
              delivery_type: { type: "string" },
              spoken_text: { type: "string" }
            },
            required: ["delivery_type", "spoken_text"]
          },
          on_screen_text: {
            type: "object",
            properties: {
              primary_text: { type: "string" },
              secondary_text: { type: "string" }
            },
            required: ["primary_text", "secondary_text"]
          }
        },
        required: [
          "timeline_index",
          "beat_id",
          "clip_id",
          "segment_id",
          "use_from_clip_start",
          "use_from_clip_end",
          "final_start_time",
          "final_end_time",
          "intended_role",
          "script",
          "on_screen_text"
        ]
      }
    },
    transitions: {
      type: "array",
      items: {
        type: "object",
        properties: {
          from_timeline_index: { type: "integer" },
          to_timeline_index: { type: "integer" },
          transition_type: { type: "string" }
        },
        required: [
          "from_timeline_index",
          "to_timeline_index",
          "transition_type"
        ]
      }
    },
    pacing_profile: {
      type: "object",
      properties: {
        overall_pace: { type: "string" },
        notes: { type: "string" }
      },
      required: ["overall_pace", "notes"]
    }
  },
  required: [
    "edit_brief",
    "story_beats",
    "timeline_segments",
    "transitions",
    "pacing_profile"
  ]
};

// =============================================
// TYPES
// =============================================
interface GeminiResponse {
  candidates?: Array<{
    content?: {
      parts?: Array<{
        text?: string;
      }>;
    };
    finishReason?: string;
    safetyRatings?: Array<{
      category: string;
      probability: string;
      blocked?: boolean;
    }>;
  }>;
  promptFeedback?: {
    blockReason?: string;
    safetyRatings?: Array<{
      category: string;
      probability: string;
    }>;
  };
  error?: {
    code: number;
    message: string;
    status: string;
  };
}

// =============================================
// AUTHENTICATION
// =============================================
async function getAccessToken(serviceAccountJson: string): Promise<string> {
  const serviceAccount = JSON.parse(serviceAccountJson);
  
  const header = {
    alg: "RS256",
    typ: "JWT"
  };
  
  const now = Math.floor(Date.now() / 1000);
  const payload = {
    iss: serviceAccount.client_email,
    sub: serviceAccount.client_email,
    aud: "https://oauth2.googleapis.com/token",
    iat: now,
    exp: now + 3600,
    scope: "https://www.googleapis.com/auth/cloud-platform"
  };

  const encoder = new TextEncoder();
  const headerB64 = btoa(JSON.stringify(header)).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
  const payloadB64 = btoa(JSON.stringify(payload)).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
  const signatureInput = `${headerB64}.${payloadB64}`;

  const privateKeyPem = serviceAccount.private_key;
  const pemContents = privateKeyPem
    .replace(/-----BEGIN PRIVATE KEY-----/, '')
    .replace(/-----END PRIVATE KEY-----/, '')
    .replace(/\s/g, '');
  
  const binaryKey = Uint8Array.from(atob(pemContents), c => c.charCodeAt(0));
  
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
    encoder.encode(signatureInput)
  );

  const signatureB64 = btoa(String.fromCharCode(...new Uint8Array(signature)))
    .replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');

  const jwt = `${signatureInput}.${signatureB64}`;

  const tokenResponse = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: `grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer&assertion=${jwt}`
  });

  if (!tokenResponse.ok) {
    const error = await tokenResponse.text();
    throw new Error(`Failed to get access token: ${error}`);
  }

  const tokenData = await tokenResponse.json();
  return tokenData.access_token;
}

// =============================================
// RETRY HELPER
// =============================================
async function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function retryWithBackoff<T>(
  fn: () => Promise<T>,
  maxRetries: number = 3,
  baseDelayMs: number = 2000
): Promise<T> {
  let lastError: Error | null = null;
  
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await fn();
    } catch (error) {
      lastError = error instanceof Error ? error : new Error(String(error));
      
      if (attempt < maxRetries) {
        const delay = baseDelayMs * Math.pow(2, attempt);
        console.log(`[Retry] Attempt ${attempt + 1} failed, retrying in ${delay}ms...`);
        await sleep(delay);
      }
    }
  }
  
  throw lastError;
}

// =============================================
// MAIN FUNCTION: analyzeClipWithGeminiStage1
// =============================================
export async function analyzeClipWithGeminiStage1(gcsUri: string): Promise<unknown> {
  // Increased retries and longer delays for long videos
  return retryWithBackoff(async () => {
    const projectId = Deno.env.get("VERTEX_PROJECT_ID");
    const location = Deno.env.get("VERTEX_LOCATION");
    const serviceAccountJson = Deno.env.get("GCP_SERVICE_ACCOUNT_JSON");

    if (!projectId || !location || !serviceAccountJson) {
      throw new Error("Missing required environment variables: VERTEX_PROJECT_ID, VERTEX_LOCATION, or GCP_SERVICE_ACCOUNT_JSON");
    }

    console.log(`[Stage1] Analyzing clip: ${gcsUri}`);
    console.log(`[Stage1] Project: ${projectId}, Location: ${location}`);

    // Get access token using service account
    const accessToken = await getAccessToken(serviceAccountJson);

    // Gemini 2.5 Flash model endpoint (stable version)
    const model = "gemini-2.5-flash";
    const endpoint = `https://${location}-aiplatform.googleapis.com/v1/projects/${projectId}/locations/${location}/publishers/google/models/${model}:generateContent`;

    const requestBody = {
      contents: [
        {
          role: "user",
          parts: [
            {
              fileData: {
                mimeType: "video/mp4",
                fileUri: gcsUri
              }
            },
            {
              text: "Analyze this video clip according to the system instructions and return the structured JSON."
            }
          ]
        }
      ],
      systemInstruction: {
        parts: [{ text: STAGE1_SYSTEM_PROMPT }]
      },
      generationConfig: {
        responseMimeType: "application/json",
        temperature: 0.2,
        topP: 0.5, // Prevent random stop issues by restricting token selection
        maxOutputTokens: 65536, // Gemini 2.5 Flash max output tokens
        // PHASE 3: Thinking budget control (0 = disabled for speed)
        ...(STAGE1_THINKING_BUDGET > 0 ? { 
          thinkingConfig: { thinkingBudget: STAGE1_THINKING_BUDGET } 
        } : {})
      }
    };

    // Log request for debugging
    console.log("[Stage1] Request body (without schema):", JSON.stringify({
      hasContents: !!requestBody.contents,
      contentsLength: requestBody.contents.length,
      hasSystemInstruction: !!requestBody.systemInstruction,
      generationConfig: requestBody.generationConfig,
      fileUri: gcsUri
    }));

    console.log("[Stage1] Sending request to Vertex AI Gemini 2.5 Flash...");

    // Use AbortController with 30 minute timeout for very long videos (10-20+ min videos)
    const controller = new AbortController();
    const timeoutId = setTimeout(() => {
      console.error("[Stage1] Request timeout after 30 minutes");
      controller.abort();
    }, 30 * 60 * 1000); // 30 minutes for long video analysis

    let response: Response;
    try {
      response = await fetch(endpoint, {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${accessToken}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify(requestBody),
        signal: controller.signal
      });
    } catch (fetchError) {
      clearTimeout(timeoutId);
      if (fetchError instanceof Error && fetchError.name === 'AbortError') {
        throw new Error("Vertex AI request timed out after 30 minutes - video may be too long");
      }
      throw fetchError;
    } finally {
      clearTimeout(timeoutId);
    }

    if (!response.ok) {
      const errorText = await response.text();
      console.error("[Stage1] Vertex AI error:", errorText);
      throw new Error(`Vertex AI request failed: ${response.status} - ${errorText}`);
    }

    const data: GeminiResponse = await response.json();
    console.log("[Stage1] Received response from Vertex AI");
    console.log(`[Stage1] Full response structure: ${JSON.stringify({
      hasCandidates: !!data.candidates,
      candidatesLength: data.candidates?.length,
      hasContent: !!data.candidates?.[0]?.content,
      hasParts: !!data.candidates?.[0]?.content?.parts,
      partsLength: data.candidates?.[0]?.content?.parts?.length,
      finishReason: data.candidates?.[0]?.finishReason,
      safetyRatings: data.candidates?.[0]?.safetyRatings,
      promptFeedback: data.promptFeedback,
      error: data.error
    })}`);

    // Check for API-level errors
    if (data.error) {
      throw new Error(`Gemini API error: ${data.error.message} (${data.error.status})`);
    }

    // Check for blocked content
    if (data.promptFeedback?.blockReason) {
      throw new Error(`Content blocked by Gemini: ${data.promptFeedback.blockReason}`);
    }

    // Check for finish reason issues
    const finishReason = data.candidates?.[0]?.finishReason;
    if (finishReason && finishReason !== 'STOP') {
      console.warn(`[Stage1] Unexpected finish reason: ${finishReason}`);
      
      if (finishReason === 'MAX_TOKENS') {
        throw new Error("Response truncated due to max tokens limit - video may be too long or complex");
      }
      if (finishReason === 'SAFETY') {
        const safetyRatings = data.candidates?.[0]?.safetyRatings;
        throw new Error(`Content blocked by safety filters: ${JSON.stringify(safetyRatings)}`);
      }
      if (finishReason === 'RECITATION') {
        throw new Error("Response blocked due to recitation/copyright concerns");
      }
    }

    // Extract and parse the JSON response
    const textContent = data.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!textContent) {
      // Provide detailed error for debugging
      const errorDetails = {
        hasCandidates: !!data.candidates,
        candidatesLength: data.candidates?.length || 0,
        firstCandidate: data.candidates?.[0] ? {
          hasContent: !!data.candidates[0].content,
          finishReason: data.candidates[0].finishReason,
          safetyRatings: data.candidates[0].safetyRatings
        } : null,
        promptFeedback: data.promptFeedback
      };
      console.error("[Stage1] No content in response. Details:", JSON.stringify(errorDetails, null, 2));
      throw new Error(`No content in Gemini response. finishReason: ${finishReason || 'unknown'}, details: ${JSON.stringify(errorDetails)}`);
    }

    console.log(`[Stage1] Response text length: ${textContent.length} chars`);

    try {
      const parsedResult = JSON.parse(textContent);
      console.log(`[Stage1] Successfully parsed analysis with ${parsedResult.segments?.length || 0} segments`);
      return parsedResult;
    } catch (parseError) {
      // Try to sanitize common JSON issues
      console.warn("[Stage1] Initial parse failed, attempting sanitization...");
      
      try {
        // Remove potential BOM, control characters, and fix common issues
        let sanitized = textContent
          .replace(/^\uFEFF/, '') // Remove BOM
          .replace(/[\x00-\x1F\x7F]/g, (char: string) => {
            // Keep newlines and tabs in strings, remove other control chars
            if (char === '\n' || char === '\r' || char === '\t') return char;
            return '';
          })
          .replace(/,(\s*[}\]])/g, '$1') // Remove trailing commas
          .trim();
        
        const parsedResult = JSON.parse(sanitized);
        console.log(`[Stage1] Successfully parsed after sanitization with ${parsedResult.segments?.length || 0} segments`);
        return parsedResult;
      } catch (sanitizeError) {
        // Log first and last 500 chars to help debug
        console.error("[Stage1] Failed to parse Gemini response as JSON");
        console.error("[Stage1] Response start:", textContent.substring(0, 500));
        console.error("[Stage1] Response end:", textContent.substring(textContent.length - 500));
        throw new Error(`Failed to parse Gemini response: ${parseError}`);
      }
    }
  }, 5, 5000); // 5 retries with 5s base delay for long videos
}

// =============================================
// STAGE 2: generateEditPlan
// =============================================
interface Stage2Brief {
  video_type: string;
  target_platform: string;
  target_duration_seconds: number;
  tone: string;
  call_to_action: string;
}

interface Stage2Input {
  brief: Stage2Brief;
  analyses: unknown[];
  variant_hint?: string;
  creativeDirection?: string; // Optional: Custom creative direction from Logic Set
}

// Options for Stage 2 generation
interface Stage2Options {
  model?: string; // Optional model override (e.g., 'gemini-2.5-pro')
}

export async function generateEditPlanWithGemini(
  input: Stage2Input, 
  options?: Stage2Options
): Promise<unknown> {
  return retryWithBackoff(async () => {
    const projectId = Deno.env.get("VERTEX_PROJECT_ID");
    const location = Deno.env.get("VERTEX_LOCATION");
    const serviceAccountJson = Deno.env.get("GCP_SERVICE_ACCOUNT_JSON");

    if (!projectId || !location || !serviceAccountJson) {
      throw new Error("Missing required environment variables: VERTEX_PROJECT_ID, VERTEX_LOCATION, or GCP_SERVICE_ACCOUNT_JSON");
    }

    console.log(`[Stage2] Generating edit plan for variant: ${input.variant_hint || 'default'}`);
    console.log(`[Stage2] Brief: video_type=${input.brief.video_type}, duration=${input.brief.target_duration_seconds}s`);
    console.log(`[Stage2] Input analyses count: ${input.analyses.length}`);
    console.log(`[Stage2] Creative direction: ${input.creativeDirection ? 'custom (Logic Set)' : 'default'}`);
    if (input.creativeDirection) {
      console.log(`[Stage2] Creative direction preview: ${input.creativeDirection.substring(0, 100)}...`);
    }

    // Get access token using service account
    const accessToken = await getAccessToken(serviceAccountJson);

    // PHASE 4: User-selectable model - prioritize passed option, then env var, then default
    const model = options?.model || STAGE2_MODEL;
    console.log(`[Stage2] Using model: ${model} (from ${options?.model ? 'user preference' : 'env/default'})`);
    const endpoint = `https://${location}-aiplatform.googleapis.com/v1/projects/${projectId}/locations/${location}/publishers/google/models/${model}:generateContent`;

    // Build the user prompt with input data
    const userPrompt = `
Generate an edit plan for the following project:

BRIEF:
${JSON.stringify(input.brief, null, 2)}

STAGE 1 CLIP ANALYSES:
${JSON.stringify(input.analyses, null, 2)}

${input.variant_hint ? `This is ${input.variant_hint}. Try to make creative variations from other variants if applicable.` : ''}

Create a cohesive edit plan that assembles these clip segments into a compelling video matching the brief requirements.
`;

    const requestBody = {
      contents: [
        {
          role: "user",
          parts: [
            {
              text: userPrompt
            }
          ]
        }
      ],
      systemInstruction: {
        parts: [{ text: buildStage2Prompt(input.creativeDirection) }]
      },
      generationConfig: {
        responseMimeType: "application/json",
        temperature: 0.2,
        topP: 0.5, // Prevent random stop issues by restricting token selection
        maxOutputTokens: 65536, // Gemini 2.5 Flash/Pro max output tokens
        // PHASE 3: Higher thinking budget for edit planning (requires reasoning)
        ...(STAGE2_THINKING_BUDGET > 0 ? { 
          thinkingConfig: { thinkingBudget: STAGE2_THINKING_BUDGET } 
        } : {})
      }
    };

    console.log(`[Stage2] Sending request to Vertex AI ${model} (thinkingBudget: ${STAGE2_THINKING_BUDGET})...`);

    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${accessToken}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify(requestBody)
    });

    if (!response.ok) {
      const errorText = await response.text();
      console.error("[Stage2] Vertex AI error:", errorText);
      throw new Error(`Vertex AI request failed: ${response.status} - ${errorText}`);
    }

    const data: GeminiResponse = await response.json();
    console.log("[Stage2] Received response from Vertex AI");
    console.log(`[Stage2] Full response structure: ${JSON.stringify({
      hasCandidates: !!data.candidates,
      candidatesLength: data.candidates?.length,
      hasContent: !!data.candidates?.[0]?.content,
      hasParts: !!data.candidates?.[0]?.content?.parts,
      partsLength: data.candidates?.[0]?.content?.parts?.length,
      finishReason: data.candidates?.[0]?.finishReason,
      safetyRatings: data.candidates?.[0]?.safetyRatings,
      promptFeedback: data.promptFeedback,
      error: data.error
    })}`);

    // Check for API-level errors
    if (data.error) {
      throw new Error(`Gemini API error: ${data.error.message} (${data.error.status})`);
    }

    // Check for blocked content
    if (data.promptFeedback?.blockReason) {
      throw new Error(`Content blocked by Gemini: ${data.promptFeedback.blockReason}`);
    }

    // Check for finish reason issues
    const finishReason = data.candidates?.[0]?.finishReason;
    if (finishReason && finishReason !== 'STOP') {
      console.warn(`[Stage2] Unexpected finish reason: ${finishReason}`);
      
      if (finishReason === 'MAX_TOKENS') {
        throw new Error("Response truncated due to max tokens limit");
      }
      if (finishReason === 'SAFETY') {
        const safetyRatings = data.candidates?.[0]?.safetyRatings;
        throw new Error(`Content blocked by safety filters: ${JSON.stringify(safetyRatings)}`);
      }
    }

    // Extract and parse the JSON response
    const textContent = data.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!textContent) {
      const errorDetails = {
        hasCandidates: !!data.candidates,
        candidatesLength: data.candidates?.length || 0,
        firstCandidate: data.candidates?.[0] ? {
          hasContent: !!data.candidates[0].content,
          finishReason: data.candidates[0].finishReason,
          safetyRatings: data.candidates[0].safetyRatings
        } : null,
        promptFeedback: data.promptFeedback
      };
      console.error("[Stage2] No content in response. Details:", JSON.stringify(errorDetails, null, 2));
      throw new Error(`No content in Gemini response. finishReason: ${finishReason || 'unknown'}, details: ${JSON.stringify(errorDetails)}`);
    }

    console.log(`[Stage2] Response length: ${textContent.length} chars`);

    try {
      // Try direct parsing first
      const parsedResult = JSON.parse(textContent);
      console.log(`[Stage2] Successfully parsed edit plan with ${parsedResult.timeline_segments?.length || 0} segments`);
      return parsedResult;
    } catch (parseError) {
      // Try to sanitize common JSON issues
      console.warn("[Stage2] Initial parse failed, attempting sanitization...");
      
      try {
        // Remove potential BOM, control characters, and fix common issues
        let sanitized = textContent
          .replace(/^\uFEFF/, '') // Remove BOM
          .replace(/[\x00-\x1F\x7F]/g, (char: string) => {
            // Keep newlines and tabs in strings, remove other control chars
            if (char === '\n' || char === '\r' || char === '\t') return char;
            return '';
          })
          .replace(/,(\s*[}\]])/g, '$1') // Remove trailing commas
          .trim();
        
        const parsedResult = JSON.parse(sanitized);
        console.log(`[Stage2] Successfully parsed after sanitization with ${parsedResult.timeline_segments?.length || 0} segments`);
        return parsedResult;
      } catch (sanitizeError) {
        // Log first and last 500 chars to help debug
        console.error("[Stage2] Failed to parse Gemini response as JSON");
        console.error("[Stage2] Response start:", textContent.substring(0, 500));
        console.error("[Stage2] Response end:", textContent.substring(textContent.length - 500));
        throw new Error(`Failed to parse Gemini response: ${parseError}`);
      }
    }
  }, 3, 2000); // 3 retries with 2s base delay
}
