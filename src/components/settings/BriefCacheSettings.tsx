import { useState, useEffect, useCallback } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Button } from '@/components/ui/button';
import { useToast } from '@/hooks/use-toast';
import { FileText, Trash2, Loader2 } from 'lucide-react';
import { LoadingScreen } from '@/components/LoadingScreen';

// =============================================
// CONSTANTS - localStorage keys (for fast local cache)
// =============================================

const BRIEF_CACHE_DATA_KEY = 'viralnow_brief_cache_data';
const BRIEF_CACHE_ENABLED_KEY = 'viralnow_brief_cache_enabled';

// =============================================
// TYPES
// =============================================

export interface CachedBriefData {
  video_type?: string | null;
  target_platform?: string | null;
  target_duration_seconds?: number | null;
  tone?: string | null;
  call_to_action?: string | null;
  num_variants?: number | null;
}

interface UserBriefSettings {
  remember_brief_enabled: boolean;
  cached_brief_data: CachedBriefData | null;
}

// =============================================
// UTILITY FUNCTIONS - Exported for use in other components
// =============================================

/**
 * Checks if brief caching is enabled (from localStorage cache for speed)
 * Falls back to localStorage value if not synced yet
 */
export function isBriefCacheEnabled(): boolean {
  try {
    const stored = localStorage.getItem(BRIEF_CACHE_ENABLED_KEY);
    return stored === 'true';
  } catch {
    return false;
  }
}

/**
 * Gets cached brief data from localStorage (fast cache)
 * Only returns data if caching is enabled AND valid data exists
 */
export function getCachedBrief(): CachedBriefData | null {
  try {
    if (!isBriefCacheEnabled()) {
      return null;
    }
    
    const data = localStorage.getItem(BRIEF_CACHE_DATA_KEY);
    if (!data) {
      return null;
    }
    
    const parsed = JSON.parse(data) as CachedBriefData;
    return filterValidBriefData(parsed);
  } catch {
    return null;
  }
}

/**
 * Filters and validates brief data
 */
function filterValidBriefData(parsed: CachedBriefData): CachedBriefData | null {
  const filtered: CachedBriefData = {};
  
  if (parsed.video_type && typeof parsed.video_type === 'string' && parsed.video_type.trim()) {
    filtered.video_type = parsed.video_type;
  }
  if (parsed.target_platform && typeof parsed.target_platform === 'string' && parsed.target_platform.trim()) {
    filtered.target_platform = parsed.target_platform;
  }
  if (parsed.target_duration_seconds && typeof parsed.target_duration_seconds === 'number' && parsed.target_duration_seconds > 0) {
    filtered.target_duration_seconds = parsed.target_duration_seconds;
  }
  if (parsed.tone && typeof parsed.tone === 'string' && parsed.tone.trim()) {
    filtered.tone = parsed.tone;
  }
  if (parsed.call_to_action && typeof parsed.call_to_action === 'string' && parsed.call_to_action.trim()) {
    filtered.call_to_action = parsed.call_to_action;
  }
  if (parsed.num_variants && typeof parsed.num_variants === 'number' && parsed.num_variants > 0) {
    filtered.num_variants = parsed.num_variants;
  }
  
  return Object.keys(filtered).length === 0 ? null : filtered;
}

/**
 * Saves brief data to both localStorage (fast) and database (persistent)
 * Only saves if caching is enabled
 */
export async function saveBriefToCache(data: CachedBriefData): Promise<void> {
  try {
    if (!isBriefCacheEnabled()) {
      return;
    }
    
    const filtered = filterValidBriefData(data);
    if (!filtered) return;
    
    // Save to localStorage immediately for speed
    localStorage.setItem(BRIEF_CACHE_DATA_KEY, JSON.stringify(filtered));
    
    // Also persist to database
    const { data: { session } } = await supabase.auth.getSession();
    if (session) {
      await supabase
        .from('user_settings')
        .upsert({
          user_id: session.user.id,
          cached_brief_data: filtered as unknown,
          updated_at: new Date().toISOString(),
        } as never, {
          onConflict: 'user_id',
        });
    }
  } catch {
    // Silently fail
  }
}

/**
 * Clears cached brief data from both localStorage and database
 */
export async function clearBriefCache(): Promise<void> {
  try {
    localStorage.removeItem(BRIEF_CACHE_DATA_KEY);
    
    const { data: { session } } = await supabase.auth.getSession();
    if (session) {
      await supabase
        .from('user_settings')
        .update({ 
          cached_brief_data: null,
          updated_at: new Date().toISOString(),
        } as never)
        .eq('user_id', session.user.id);
    }
  } catch {
    // Silently fail
  }
}

/**
 * Syncs localStorage cache from database on app load
 */
export async function syncBriefCacheFromDatabase(): Promise<void> {
  try {
    const { data: { session } } = await supabase.auth.getSession();
    if (!session) return;
    
    const { data } = await supabase
      .from('user_settings')
      .select('remember_brief_enabled, cached_brief_data')
      .eq('user_id', session.user.id)
      .maybeSingle();
    
    if (data) {
      // Sync enabled state to localStorage
      localStorage.setItem(BRIEF_CACHE_ENABLED_KEY, data.remember_brief_enabled ? 'true' : 'false');
      
      // Sync cached data to localStorage
      if (data.cached_brief_data) {
        localStorage.setItem(BRIEF_CACHE_DATA_KEY, JSON.stringify(data.cached_brief_data));
      } else {
        localStorage.removeItem(BRIEF_CACHE_DATA_KEY);
      }
    }
  } catch {
    // Silently fail - localStorage values will be used as fallback
  }
}

// =============================================
// COMPONENT
// =============================================

export default function BriefCacheSettings() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  
  // Track local state
  const [hasCachedData, setHasCachedData] = useState<boolean>(false);

  // Fetch settings from database
  const { data: dbSettings, isLoading } = useQuery({
    queryKey: ['brief-settings'],
    queryFn: async (): Promise<UserBriefSettings> => {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) throw new Error('Not authenticated');

      const { data, error } = await supabase
        .from('user_settings')
        .select('remember_brief_enabled, cached_brief_data')
        .eq('user_id', session.user.id)
        .maybeSingle();

      if (error) throw error;
      
      const settings = {
        remember_brief_enabled: data?.remember_brief_enabled ?? false,
        cached_brief_data: data?.cached_brief_data as CachedBriefData | null,
      };
      
      // Sync to localStorage for fast access
      localStorage.setItem(BRIEF_CACHE_ENABLED_KEY, settings.remember_brief_enabled ? 'true' : 'false');
      if (settings.cached_brief_data) {
        localStorage.setItem(BRIEF_CACHE_DATA_KEY, JSON.stringify(settings.cached_brief_data));
      }
      
      return settings;
    },
  });

  // Save enabled state mutation
  const saveMutation = useMutation({
    mutationFn: async (enabled: boolean) => {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) throw new Error('Not authenticated');

      const { error } = await supabase
        .from('user_settings')
        .upsert({
          user_id: session.user.id,
          remember_brief_enabled: enabled,
          updated_at: new Date().toISOString(),
        } as never, {
          onConflict: 'user_id',
        });

      if (error) throw error;
      
      // Update localStorage immediately
      localStorage.setItem(BRIEF_CACHE_ENABLED_KEY, enabled ? 'true' : 'false');
      
      return enabled;
    },
    onSuccess: (enabled) => {
      queryClient.invalidateQueries({ queryKey: ['brief-settings'] });
      toast({
        title: enabled ? 'Brief caching enabled' : 'Brief caching disabled',
        description: enabled 
          ? 'Your Target Brief settings will be remembered for new projects.'
          : 'New projects will start with empty brief settings.',
      });
    },
    onError: (error: Error) => {
      toast({
        title: 'Error saving setting',
        description: error.message,
        variant: 'destructive',
      });
    },
  });

  // Clear cache mutation
  const clearMutation = useMutation({
    mutationFn: async () => {
      await clearBriefCache();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['brief-settings'] });
      setHasCachedData(false);
      toast({
        title: 'Cache cleared',
        description: 'Saved Target Brief data has been cleared.',
      });
    },
  });

  // Check if cached data exists
  const checkCachedData = useCallback(() => {
    const data = dbSettings?.cached_brief_data;
    if (!data) {
      setHasCachedData(false);
      return;
    }
    
    const hasData = Object.entries(data).some(([, val]) => {
      if (val === null || val === undefined || val === '') return false;
      if (typeof val === 'string' && !val.trim()) return false;
      if (typeof val === 'number' && val <= 0) return false;
      return true;
    });
    
    setHasCachedData(hasData);
  }, [dbSettings?.cached_brief_data]);

  useEffect(() => {
    checkCachedData();
  }, [checkCachedData]);

  const handleToggle = useCallback((checked: boolean) => {
    saveMutation.mutate(checked);
  }, [saveMutation]);

  const handleClearCache = useCallback(() => {
    clearMutation.mutate();
  }, [clearMutation]);

  if (isLoading) {
    return (
      <div className="bg-card rounded-2xl border border-border/50 shadow-md overflow-hidden animate-fade-in">
        <div className="p-5 pb-6 border-b border-border/40">
          <div className="flex items-start gap-4">
            <div className="h-10 w-10 rounded-xl bg-primary/10 flex items-center justify-center flex-shrink-0">
              <FileText className="h-5 w-5 text-primary" />
            </div>
            <div className="min-w-0 pt-0.5">
              <h2 className="text-base font-bold tracking-tight">Brief Defaults</h2>
              <p className="text-sm text-muted-foreground mt-0.5">
                Auto-apply settings to new projects
              </p>
            </div>
          </div>
        </div>
        <LoadingScreen showLogo={false} fullPage={false} />
      </div>
    );
  }

  const enabled = dbSettings?.remember_brief_enabled ?? false;

  return (
    <div className="bg-card rounded-2xl border border-border/50 shadow-md overflow-hidden animate-fade-in">
      {/* Header */}
      <div className="p-5 pb-6 border-b border-border/40">
        <div className="flex items-start gap-4">
          <div className="h-10 w-10 rounded-xl bg-primary/10 flex items-center justify-center flex-shrink-0">
            <FileText className="h-5 w-5 text-primary" />
          </div>
          <div className="min-w-0 pt-0.5">
            <h2 className="text-base font-bold tracking-tight">Brief Defaults</h2>
            <p className="text-sm text-muted-foreground mt-0.5">
              Auto-apply settings to new projects
            </p>
          </div>
        </div>
      </div>

      {/* Main Content */}
      <div className="p-5 space-y-5">
        {/* Enable Toggle */}
        <div className="flex items-center justify-between min-h-[56px] p-4 rounded-xl bg-muted/30 border border-border/40">
          <div className="pr-4">
            <Label className="text-sm font-semibold">Remember Target Brief</Label>
            <p className="text-[13px] text-muted-foreground mt-0.5">
              Last used settings applied to new projects
            </p>
          </div>
          <Switch
            checked={enabled}
            onCheckedChange={handleToggle}
            disabled={saveMutation.isPending}
            className="flex-shrink-0"
          />
        </div>

        {/* Clear Cache - Only show if cached data exists */}
        {hasCachedData && (
          <div className="flex items-center justify-between min-h-[56px] p-4 rounded-xl border border-border/40 bg-card">
            <div className="pr-4">
              <Label className="text-sm font-semibold">Saved Data</Label>
              <p className="text-[13px] text-muted-foreground mt-0.5">
                Clear previously saved brief
              </p>
            </div>
            <Button
              variant="outline"
              size="sm"
              onClick={handleClearCache}
              disabled={clearMutation.isPending}
              className="min-h-[44px] text-destructive hover:text-destructive hover:bg-destructive/10 flex-shrink-0 font-medium rounded-lg touch-manipulation"
            >
              {clearMutation.isPending ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <>
                  <Trash2 className="h-4 w-4 mr-1.5" />
                  Clear
                </>
              )}
            </Button>
          </div>
        )}

        {/* Info */}
        <div className="p-4 rounded-xl bg-muted/20 border border-border/30">
          <p className="text-[13px] text-muted-foreground leading-relaxed">
            When enabled, Target Brief settings (video type, platform, duration, tone, CTA, variants) 
            will be saved and auto-applied to new projects.
          </p>
        </div>
      </div>
    </div>
  );
}
