import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Cache-Control": "public, max-age=60",
};

Deno.serve(async (req) => {
  // Handle CORS preflight
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  // Only accept GET
  if (req.method !== "GET") {
    return new Response(JSON.stringify({ config: {} }), {
      status: 200,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const supabaseServiceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

    const supabase = createClient(supabaseUrl, supabaseServiceKey);

    // Fetch only public-safe global flags
    const { data: flags, error } = await supabase
      .from("feature_flags")
      .select("key, value")
      .eq("is_public_safe", true)
      .eq("scope", "global")
      .is("scope_id", null);

    if (error) {
      console.error("[public-config] Error fetching flags:", error);
      return new Response(JSON.stringify({ config: {} }), {
        status: 200,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // Transform to { key: value } object
    const config: Record<string, unknown> = {};
    for (const flag of flags || []) {
      config[flag.key] = flag.value;
    }

    return new Response(JSON.stringify({ config }), {
      status: 200,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (err) {
    console.error("[public-config] Unexpected error:", err);
    // Fail gracefully
    return new Response(JSON.stringify({ config: {} }), {
      status: 200,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
