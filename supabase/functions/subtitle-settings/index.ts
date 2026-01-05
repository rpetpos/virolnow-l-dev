/// <reference types="https://esm.sh/@supabase/functions-js/src/edge-runtime.d.ts" />
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.3";
import { validateAction, validationErrorResponse } from "../_shared/validation.ts";

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

// Default subtitle settings
const DEFAULT_SUBTITLE_SETTINGS = {
  style_preset: 'clean',
  size: 'medium',
  position_offset: 10, // Percentage from bottom with safe margin (5-35)
  emphasis_mode: 'highlight_keywords',
  highlight_color: 'royal_purple',
  highlight_background: 'gradient',
  motion_level: 'punchy',
  energy_level: 5,
  auto_adjust_per_platform: true,
  words_per_screen: 'phrase', // phrase=3-5 words
  text_color: 'white', // Regular text color
  highlight_text_color: 'white', // Text color when highlighted with background
  text_stroke: true, // Contrasting stroke for visibility
};

// Valid values for validation - MUST MATCH frontend SubtitleSettingsData and backend SubtitleSettings exactly
const VALID_VALUES: Record<string, readonly string[] | null> = {
  style_preset: ['clean', 'bold_viral', 'minimal'] as const,
  size: ['xsmall', 'small', 'medium', 'large'] as const, // xsmall (no hyphen) to match frontend/backend
  position_offset: null, // Number 5-35, validated separately
  emphasis_mode: ['plain', 'highlight_keywords'] as const,
  highlight_color: ['electric_yellow', 'hot_pink', 'lime_green', 'fire_orange', 'ice_blue', 'pure_white', 'royal_purple'] as const,
  highlight_background: ['none', 'solid', 'gradient'] as const,
  motion_level: ['static', 'soft', 'punchy', 'bubble'] as const,
  energy_level: null, // Number 0-10, validated separately
  auto_adjust_per_platform: null, // Boolean, validated separately
  words_per_screen: ['single', 'few', 'phrase', 'line'] as const, // single=1, few=2-3, phrase=3-5, line=full line
  text_color: ['white', 'black'] as const, // Regular text color
  highlight_text_color: ['white', 'black'] as const, // Text color when highlighted with background
  text_stroke: null, // Boolean, validated separately
};

interface SubtitleSettings {
  style_preset?: 'clean' | 'bold_viral' | 'minimal';
  size?: 'xsmall' | 'small' | 'medium' | 'large';
  position_offset?: number;
  emphasis_mode?: 'plain' | 'highlight_keywords';
  highlight_color?: 'electric_yellow' | 'hot_pink' | 'lime_green' | 'fire_orange' | 'ice_blue' | 'pure_white' | 'royal_purple';
  highlight_background?: 'none' | 'solid' | 'gradient';
  motion_level?: 'static' | 'soft' | 'punchy' | 'bubble';
  energy_level?: number;
  auto_adjust_per_platform?: boolean;
  words_per_screen?: 'single' | 'few' | 'phrase' | 'line';
  text_color?: 'white' | 'black';
  highlight_text_color?: 'white' | 'black';
  text_stroke?: boolean;
}

interface RequestBody {
  action: 'get' | 'update';
  settings?: SubtitleSettings;
}

function validateSettings(settings: SubtitleSettings): { valid: boolean; error?: string } {
  for (const [key, validValues] of Object.entries(VALID_VALUES)) {
    const value = settings[key as keyof SubtitleSettings];
    if (value !== undefined && validValues !== null) {
      if (!validValues.includes(value as string)) {
        return { valid: false, error: `Invalid value for ${key}: ${value}. Must be one of: ${validValues.join(', ')}` };
      }
    }
  }
  
  // Validate position_offset (5-35 for safe margins)
  if (settings.position_offset !== undefined) {
    if (typeof settings.position_offset !== 'number' || settings.position_offset < 5 || settings.position_offset > 35) {
      return { valid: false, error: 'position_offset must be a number between 5 and 35' };
    }
  }
  
  // Validate energy_level (0-10)
  if (settings.energy_level !== undefined) {
    if (typeof settings.energy_level !== 'number' || settings.energy_level < 0 || settings.energy_level > 10) {
      return { valid: false, error: 'energy_level must be a number between 0 and 10' };
    }
  }
  
  // Validate auto_adjust_per_platform (boolean)
  if (settings.auto_adjust_per_platform !== undefined && typeof settings.auto_adjust_per_platform !== 'boolean') {
    return { valid: false, error: 'auto_adjust_per_platform must be a boolean' };
  }
  
  // Validate text_stroke (boolean)
  if (settings.text_stroke !== undefined && typeof settings.text_stroke !== 'boolean') {
    return { valid: false, error: 'text_stroke must be a boolean' };
  }
  
  return { valid: true };
}

serve(async (req) => {
  // Handle CORS preflight
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
    const supabaseServiceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
    
    // Get user from auth header
    const authHeader = req.headers.get('authorization');
    if (!authHeader) {
      console.error('[subtitle-settings] Missing authorization header');
      return new Response(
        JSON.stringify({ error: 'Missing authorization header' }),
        { status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const token = authHeader.replace('Bearer ', '');
    const supabaseAdmin = createClient(supabaseUrl, supabaseServiceKey);

    // Verify the JWT token
    const { data: { user }, error: userError } = await supabaseAdmin.auth.getUser(token);
    
    if (userError || !user) {
      console.error('[subtitle-settings] Auth failed:', userError?.message || 'No user');
      return new Response(
        JSON.stringify({ error: 'Unauthorized' }),
        { status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    // Parse request body - supabase.functions.invoke always uses POST
    const body: RequestBody = await req.json().catch(() => ({ action: 'get' }));
    const action = body.action || 'get';
    
    // Validate action parameter
    const actionValidation = validateAction(action, ['get', 'update'] as const);
    if (!actionValidation.valid) {
      return validationErrorResponse(actionValidation.error!, corsHeaders);
    }

    console.log(`[subtitle-settings] User ${user.id} - ${action} request`);

    if (action === 'get') {
      // GET: Fetch user's subtitle settings (create with defaults if not exists)
      let { data: settings, error } = await supabaseAdmin
        .from('user_settings')
        .select('subtitle_settings')
        .eq('user_id', user.id)
        .maybeSingle();

      if (error) {
        console.error('[subtitle-settings] Error fetching settings:', error);
        return new Response(
          JSON.stringify({ error: 'Failed to fetch settings' }),
          { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
        );
      }

      // If no settings exist, create with defaults
      if (!settings) {
        console.log('[subtitle-settings] Creating default settings for user');
        const { data: newSettings, error: insertError } = await supabaseAdmin
          .from('user_settings')
          .insert({
            user_id: user.id,
            subtitle_settings: DEFAULT_SUBTITLE_SETTINGS,
          })
          .select('subtitle_settings')
          .single();

        if (insertError) {
          console.error('[subtitle-settings] Error creating settings:', insertError);
          return new Response(
            JSON.stringify({ error: 'Failed to create settings' }),
            { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
          );
        }

        settings = newSettings;
      }

      return new Response(
        JSON.stringify(settings.subtitle_settings),
        { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );

    } else if (action === 'update') {
      // UPDATE: Update user's subtitle settings
      const updates = body.settings;
      
      if (!updates) {
        return new Response(
          JSON.stringify({ error: 'Missing settings in request body' }),
          { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
        );
      }

      // Validate the incoming values
      const validation = validateSettings(updates);
      if (!validation.valid) {
        return new Response(
          JSON.stringify({ error: validation.error }),
          { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
        );
      }

      // Get current settings
      let { data: current } = await supabaseAdmin
        .from('user_settings')
        .select('subtitle_settings')
        .eq('user_id', user.id)
        .maybeSingle();

      // Merge updates with current settings (or defaults if none exist)
      const currentSettings = current?.subtitle_settings || DEFAULT_SUBTITLE_SETTINGS;
      const mergedSettings = { ...currentSettings, ...updates };

      // Upsert the settings
      const { data: updatedSettings, error: upsertError } = await supabaseAdmin
        .from('user_settings')
        .upsert({
          user_id: user.id,
          subtitle_settings: mergedSettings,
          updated_at: new Date().toISOString(),
        }, {
          onConflict: 'user_id',
        })
        .select('subtitle_settings')
        .single();

      if (upsertError) {
        console.error('[subtitle-settings] Error updating settings:', upsertError);
        return new Response(
          JSON.stringify({ error: 'Failed to update settings' }),
          { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
        );
      }

      console.log('[subtitle-settings] Settings updated successfully');
      return new Response(
        JSON.stringify(updatedSettings.subtitle_settings),
        { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );

    } else {
      return new Response(
        JSON.stringify({ error: 'Invalid action. Use "get" or "update"' }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

  } catch (error) {
    console.error('[subtitle-settings] Error:', error);
    return new Response(
      JSON.stringify({ error: error instanceof Error ? error.message : 'Internal server error' }),
      { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }
});
