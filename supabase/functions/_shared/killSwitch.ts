/**
 * Kill Switch Helper
 * 
 * Provides server-side enforcement of global kill switches.
 * All checks are FAIL-OPEN: if the feature_flags query fails, we allow the operation.
 * This ensures kill switches never break the pipeline due to DB issues.
 */

// deno-lint-ignore no-explicit-any
type SupabaseClient = any;

export interface KillSwitchResult {
  isActive: boolean;
  error?: string;
}

/**
 * Check if a global kill switch is active.
 * 
 * @param supabase - Supabase admin client
 * @param key - The kill switch key (e.g., 'kill_new_analysis', 'kill_all_renders')
 * @returns KillSwitchResult with isActive=true if switch is ON
 * 
 * FAIL-OPEN: Returns isActive=false if query fails (never blocks on DB errors)
 */
export async function isKillSwitchActive(
  supabase: SupabaseClient,
  key: string
): Promise<KillSwitchResult> {
  try {
    const { data, error } = await supabase
      .from('feature_flags')
      .select('value')
      .eq('key', key)
      .eq('scope', 'global')
      .is('scope_id', null)
      .maybeSingle();
    
    if (error) {
      console.warn(`[killSwitch] Query failed for ${key}, failing open:`, error.message);
      return { isActive: false, error: error.message };
    }
    
    // Flag doesn't exist or value is not true
    if (!data || data.value !== true) {
      return { isActive: false };
    }
    
    console.log(`[killSwitch] ${key} is ACTIVE - blocking operation`);
    return { isActive: true };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown error';
    console.warn(`[killSwitch] Exception checking ${key}, failing open:`, message);
    return { isActive: false, error: message };
  }
}

/**
 * Check require_credits flag (NO-OP stub until credits system is implemented)
 * 
 * @returns Always returns isActive=false with a log message
 */
export async function checkRequireCredits(
  supabase: SupabaseClient
): Promise<KillSwitchResult> {
  const result = await isKillSwitchActive(supabase, 'require_credits');
  
  if (result.isActive) {
    console.log('[killSwitch] require_credits check: not enforced (credits system not implemented)');
    // Return false - don't block users until credits are implemented
    return { isActive: false };
  }
  
  return { isActive: false };
}

/**
 * Helper to create a standardized 503 response for blocked operations
 */
export function createKillSwitchResponse(
  message: string,
  corsHeaders: Record<string, string>
): Response {
  return new Response(
    JSON.stringify({ 
      error: message,
      blocked_by: 'kill_switch',
      retry_later: true 
    }),
    { 
      status: 503, 
      headers: { ...corsHeaders, 'Content-Type': 'application/json' } 
    }
  );
}
