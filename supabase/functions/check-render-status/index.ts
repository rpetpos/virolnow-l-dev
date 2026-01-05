/// <reference types="https://esm.sh/@supabase/functions-js/src/edge-runtime.d.ts" />
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.3";
import { checkRenderStatus } from "../_shared/shotstackClient.ts";
import { validateOutputId, validationErrorResponse } from "../_shared/validation.ts";

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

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
      console.error('[check-render-status] Missing authorization header');
      return new Response(
        JSON.stringify({ error: 'Missing authorization header' }),
        { status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const token = authHeader.replace('Bearer ', '');
    const supabaseAdmin = createClient(supabaseUrl, supabaseServiceKey);

    // Verify the JWT token
    const { data: { user }, error: userError } = await supabaseAdmin.auth.getUser(token);
    
    if (userError) {
      console.error('[check-render-status] Auth error:', userError.message, userError);
      return new Response(
        JSON.stringify({ error: 'Unauthorized' }),
        { status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }
    
    if (!user) {
      console.error('[check-render-status] No user found for token');
      return new Response(
        JSON.stringify({ error: 'Unauthorized' }),
        { status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const { outputId } = await req.json();
    
    // Validate outputId with proper UUID format
    const outputIdValidation = validateOutputId(outputId);
    if (!outputIdValidation.valid) {
      return validationErrorResponse(outputIdValidation.error!, corsHeaders);
    }

    console.log(`[check-render-status] User ${user.id} checking output ${outputId}`);

    // Load the output with project ownership verification and render_engine
    const { data: output, error: outputError } = await supabaseAdmin
      .from('outputs')
      .select(`
        id,
        status,
        render_id,
        rendered_url,
        render_engine,
        error_message,
        edit_plan_id,
        edit_plans!inner (
          project_id,
          projects!inner (
            user_id
          )
        )
      `)
      .eq('id', outputId)
      .maybeSingle();

    if (outputError || !output) {
      console.error('[check-render-status] Output not found:', outputError);
      return new Response(
        JSON.stringify({ error: 'Output not found' }),
        { status: 404, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    // Verify ownership - handle the nested structure from Supabase
    // deno-lint-ignore no-explicit-any
    const editPlansData = output.edit_plans as any;
    if (editPlansData.projects.user_id !== user.id) {
      return new Response(
        JSON.stringify({ error: 'Access denied' }),
        { status: 403, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    // ALWAYS check DB status first - if already terminal (including cancelled), return immediately
    // This prevents unnecessary API calls and handles both custom and Shotstack renders
    if (output.status === 'ready' || output.status === 'failed' || output.status === 'cancelled') {
      console.log(`[check-render-status] Output ${outputId} already in terminal state: ${output.status}`);
      return new Response(
        JSON.stringify({ 
          outputId: output.id,
          status: output.status,
          renderedUrl: output.rendered_url,
          error: output.error_message,
          renderEngine: output.render_engine || 'shotstack',
        }),
        { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    // ============================================
    // CUSTOM RENDERER: Just return DB status
    // ============================================
    // The custom compositor updates the DB directly, so we just return current state
    if (output.render_engine === 'custom') {
      console.log(`[check-render-status] Custom render ${outputId}, status: ${output.status}`);
      return new Response(
        JSON.stringify({ 
          outputId: output.id,
          status: output.status,
          renderedUrl: output.rendered_url,
          error: output.error_message,
          renderEngine: 'custom',
        }),
        { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    // ============================================
    // SHOTSTACK RENDERER: Poll Shotstack API
    // ============================================
    // Only check Shotstack if we have a render_id and status is not terminal
    if (!output.render_id) {
      console.error('[check-render-status] No render_id for Shotstack output:', outputId);
      return new Response(
        JSON.stringify({ error: 'No render ID found for this output' }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    let shotstackStatus;
    try {
      shotstackStatus = await checkRenderStatus(output.render_id);
    } catch (checkError) {
      console.error('[check-render-status] Shotstack check failed:', checkError);
      
      // On Shotstack API error, re-fetch DB status to return most current state
      const { data: refreshedOutput } = await supabaseAdmin
        .from('outputs')
        .select('status, rendered_url, error_message')
        .eq('id', outputId)
        .maybeSingle();
      
      return new Response(
        JSON.stringify({ 
          outputId: output.id,
          status: refreshedOutput?.status || output.status,
          renderedUrl: refreshedOutput?.rendered_url || output.rendered_url,
          error: refreshedOutput?.error_message || 'Failed to check render status',
          renderEngine: 'shotstack',
        }),
        { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    console.log(`[check-render-status] Shotstack status for ${output.render_id}: ${shotstackStatus.status}`);

    // Update the output if status changed
    if (shotstackStatus.status !== output.status) {
      // deno-lint-ignore no-explicit-any
      const updateData: any = {
        status: shotstackStatus.status
      };

      if (shotstackStatus.status === 'ready' && shotstackStatus.url) {
        updateData.rendered_url = shotstackStatus.url;
      }

      if (shotstackStatus.status === 'failed' && shotstackStatus.error) {
        updateData.error_message = shotstackStatus.error;
      }

      const { error: updateError } = await supabaseAdmin
        .from('outputs')
        .update(updateData)
        .eq('id', outputId);

      if (updateError) {
        console.error('[check-render-status] Failed to update output:', updateError);
      } else {
        console.log(`[check-render-status] Updated output ${outputId} to status: ${shotstackStatus.status}`);
      }
    }

    return new Response(
      JSON.stringify({ 
        outputId: output.id,
        status: shotstackStatus.status,
        renderedUrl: shotstackStatus.url,
        error: shotstackStatus.error,
        renderEngine: 'shotstack',
      }),
      { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );

  } catch (error) {
    console.error('[check-render-status] Error:', error);
    return new Response(
      JSON.stringify({ error: error instanceof Error ? error.message : 'Internal server error' }),
      { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }
});
