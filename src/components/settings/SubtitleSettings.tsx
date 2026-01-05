import { useState, useEffect } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Slider } from '@/components/ui/slider';
import { useToast } from '@/hooks/use-toast';
import { Check, Type, Info, Sparkles, Palette, Move, Eye, RotateCcw, Loader2 } from 'lucide-react';
import { LoadingScreen } from '@/components/LoadingScreen';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import FloatingPreview from './FloatingPreview';

export interface SubtitleSettingsData {
  style_preset: 'clean' | 'bold_viral' | 'minimal';
  size: 'xsmall' | 'small' | 'medium' | 'large';
  position_offset: number;
  emphasis_mode: 'plain' | 'highlight_keywords';
  highlight_color: 'electric_yellow' | 'hot_pink' | 'lime_green' | 'fire_orange' | 'ice_blue' | 'pure_white' | 'royal_purple';
  highlight_background: 'none' | 'solid' | 'gradient';
  motion_level: 'static' | 'soft' | 'punchy' | 'bubble';
  energy_level: number;
  words_per_screen: 'single' | 'few' | 'phrase' | 'line';
  text_color: 'white' | 'black';
  highlight_text_color: 'white' | 'black';
  text_stroke: boolean;
}

const DEFAULT_SETTINGS: SubtitleSettingsData = {
  style_preset: 'clean',
  size: 'medium',
  position_offset: 10,
  emphasis_mode: 'highlight_keywords',
  highlight_color: 'royal_purple',
  highlight_background: 'gradient',
  motion_level: 'punchy',
  energy_level: 5,
  words_per_screen: 'phrase',
  text_color: 'white',
  highlight_text_color: 'white',
  text_stroke: true,
};

const HIGHLIGHT_COLORS = {
  electric_yellow: { color: '#FFFF00', label: 'Yellow' },
  hot_pink: { color: '#FF1493', label: 'Pink' },
  lime_green: { color: '#32CD32', label: 'Green' },
  fire_orange: { color: '#FF6600', label: 'Orange' },
  ice_blue: { color: '#00BFFF', label: 'Blue' },
  royal_purple: { color: '#8B5CF6', label: 'Purple' },
  pure_white: { color: '#FFFFFF', label: 'White' },
} as const;

function InfoTip({ children }: { children: React.ReactNode }) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button type="button" className="ml-1 min-w-[44px] min-h-[44px] p-2.5 -my-2 rounded-xl text-muted-foreground/60 hover:text-primary hover:bg-primary/10 transition-all touch-manipulation flex items-center justify-center">
          <Info className="h-4 w-4" />
        </button>
      </PopoverTrigger>
      <PopoverContent side="top" align="start" className="w-64 p-3.5 shadow-xl text-xs leading-relaxed border-border/60">
        {children}
      </PopoverContent>
    </Popover>
  );
}

function OptionPill({ 
  selected, 
  onClick, 
  children, 
  disabled = false 
}: { 
  selected: boolean; 
  onClick: () => void; 
  children: React.ReactNode;
  disabled?: boolean;
}) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      className={`
        min-h-[44px] px-4 py-2.5 rounded-xl font-medium text-sm transition-all duration-200
        border touch-manipulation
        ${selected
          ? 'bg-primary text-primary-foreground border-primary shadow-sm'
          : 'bg-transparent text-foreground/70 border-border/60 hover:border-primary/40 hover:text-foreground active:bg-muted/50'
        }
        ${disabled ? 'opacity-40 cursor-not-allowed' : 'active:scale-[0.98]'}
      `}
    >
      {children}
    </button>
  );
}

function ColorSwatch({ 
  color, 
  selected, 
  onClick,
  label
}: { 
  color: string; 
  selected: boolean; 
  onClick: () => void;
  label: string;
}) {
  // White swatch needs a visible border against white backgrounds
  const isWhite = color === '#FFFFFF';
  
  return (
    <button
      onClick={onClick}
      title={label}
      className={`
        relative w-11 h-11 rounded-xl transition-all duration-200 flex-shrink-0 touch-manipulation
        ${selected 
          ? 'ring-2 ring-primary ring-offset-2 ring-offset-background scale-105' 
          : 'hover:scale-105 active:scale-95'
        }
        ${isWhite && !selected ? 'border-2 border-border/60' : ''}
      `}
      style={{ 
        backgroundColor: color,
        boxShadow: selected ? `0 4px 14px ${color}50` : (isWhite ? 'inset 0 0 0 1px rgba(0,0,0,0.08)' : `0 2px 8px ${color}30`)
      }}
    >
      {selected && (
        <span className="absolute inset-0 flex items-center justify-center">
          <Check className="h-5 w-5 drop-shadow-md" style={{ 
            color: ['#FFFF00', '#32CD32', '#FFFFFF'].includes(color) ? '#000' : '#fff' 
          }} />
        </span>
      )}
    </button>
  );
}

function SettingSection({ 
  icon: Icon, 
  title, 
  children 
}: { 
  icon: React.ElementType; 
  title: string; 
  children: React.ReactNode;
}) {
  return (
    <div className="space-y-4 pb-6 border-b border-border/30 last:border-b-0 last:pb-0">
      <div className="flex items-center gap-2.5">
        <div className="h-8 w-8 rounded-lg bg-primary/10 flex items-center justify-center">
          <Icon className="h-4 w-4 text-primary" />
        </div>
        <span className="text-sm font-bold text-foreground tracking-tight">{title}</span>
      </div>
      <div className="space-y-4 pl-0.5">
        {children}
      </div>
    </div>
  );
}

export default function SubtitleSettings() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [localSettings, setLocalSettings] = useState<SubtitleSettingsData>(DEFAULT_SETTINGS);
  const [hasChanges, setHasChanges] = useState(false);
  const [allowProjectOverrides, setAllowProjectOverrides] = useState(false);

  // Fetch subtitle settings
  const { data: settings, isLoading } = useQuery({
    queryKey: ['subtitle-settings'],
    queryFn: async () => {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) throw new Error('Not authenticated');

      const response = await supabase.functions.invoke('subtitle-settings', {
        body: { action: 'get' },
      });

      if (response.error) throw response.error;
      
      const data = response.data as Record<string, unknown>;
      if ('position' in data && !('position_offset' in data)) {
        data.position_offset = data.position === 'slightly_higher' ? 15 : 5;
        delete data.position;
      }
      
      return data as unknown as SubtitleSettingsData;
    },
  });

  // Fetch allow_project_subtitle_overrides
  const { data: userSettingsData } = useQuery({
    queryKey: ['user-settings-overrides'],
    queryFn: async () => {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) throw new Error('Not authenticated');

      const { data, error } = await supabase
        .from('user_settings')
        .select('allow_project_subtitle_overrides')
        .eq('user_id', session.user.id)
        .maybeSingle();

      if (error) throw error;
      return data;
    },
  });

  useEffect(() => {
    if (userSettingsData !== undefined) {
      setAllowProjectOverrides(userSettingsData?.allow_project_subtitle_overrides ?? false);
    }
  }, [userSettingsData]);

  useEffect(() => {
    if (settings) {
      setLocalSettings(settings);
      setHasChanges(false);
    }
  }, [settings]);

  const saveMutation = useMutation({
    mutationFn: async (newSettings: SubtitleSettingsData) => {
      const response = await supabase.functions.invoke('subtitle-settings', {
        body: { action: 'update', settings: newSettings },
      });

      if (response.error) throw response.error;
      return response.data as SubtitleSettingsData;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['subtitle-settings'] });
      setHasChanges(false);
      toast({ title: 'Settings saved' });
    },
    onError: (error: Error) => {
      toast({ 
        title: 'Error saving settings',
        description: error.message,
        variant: 'destructive',
      });
    },
  });

  const saveOverridesMutation = useMutation({
    mutationFn: async (allowOverrides: boolean) => {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) throw new Error('Not authenticated');

      const { error } = await supabase
        .from('user_settings')
        .upsert({
          user_id: session.user.id,
          allow_project_subtitle_overrides: allowOverrides,
          updated_at: new Date().toISOString(),
        }, {
          onConflict: 'user_id',
        });

      if (error) throw error;
      return allowOverrides;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['user-settings-overrides'] });
      toast({ title: 'Setting saved' });
    },
    onError: (error: Error) => {
      toast({ 
        title: 'Error saving setting',
        description: error.message,
        variant: 'destructive',
      });
    },
  });

  const updateSetting = <K extends keyof SubtitleSettingsData>(
    key: K,
    value: SubtitleSettingsData[K]
  ) => {
    setLocalSettings(prev => ({ ...prev, [key]: value }));
    setHasChanges(true);
  };

  const resetToDefaults = () => {
    setLocalSettings(DEFAULT_SETTINGS);
    setHasChanges(true);
    toast({ title: 'Reset to defaults', description: 'Save to apply changes' });
  };

  const getPositionLabel = (offset: number): string => {
    if (offset <= 10) return 'Bottom';
    if (offset <= 20) return 'Lower-Center';
    if (offset <= 30) return 'Center';
    return 'Upper-Center';
  };

  if (isLoading) {
    return <LoadingScreen showLogo={false} fullPage={false} />;
  }

  return (
    <div className="flex flex-col">
      {/* Floating Preview - Always visible */}
      <FloatingPreview settings={localSettings} />

      {/* Settings Content Card */}
      <div className="bg-card rounded-2xl border border-border/50 shadow-md overflow-hidden">
        {/* Header */}
        <div className="p-5 pb-4 border-b border-border/40">
          <div className="flex items-start justify-between gap-4">
            <div className="flex items-start gap-4">
              <div className="h-10 w-10 rounded-xl bg-primary/10 flex items-center justify-center flex-shrink-0">
                <Type className="h-5 w-5 text-primary" />
              </div>
              <div className="min-w-0 pt-0.5">
                <h2 className="text-base font-bold tracking-tight">Subtitle Defaults</h2>
                <p className="text-sm text-muted-foreground mt-0.5">
                  Style for all your videos
                </p>
              </div>
            </div>
            <Button
              variant="ghost"
              size="sm"
              onClick={resetToDefaults}
              className="text-muted-foreground hover:text-foreground"
            >
              <RotateCcw className="h-4 w-4 mr-1.5" />
              Reset
            </Button>
          </div>
        </div>

        {/* Settings Form - Optimized order by visual impact */}
        <div className="p-5 space-y-7">
        
        {/* Visual Intensity - Most impactful, first */}
        <SettingSection icon={Sparkles} title="Visual Impact">
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center">
                <Label className="text-sm font-medium">Intensity</Label>
                <InfoTip>
                  Scales text size (70%-140%), outline thickness, shadow depth, and glow intensity together.
                </InfoTip>
              </div>
              <span className="text-sm font-bold tabular-nums bg-primary text-primary-foreground min-w-[32px] h-8 rounded-lg flex items-center justify-center">
                {localSettings.energy_level}
              </span>
            </div>
            <div className="pt-1">
              <Slider
                value={[localSettings.energy_level]}
                onValueChange={([value]) => updateSetting('energy_level', value)}
                min={0}
                max={10}
                step={1}
                className="w-full"
              />
              <div className="flex justify-between text-[11px] text-muted-foreground mt-2 px-0.5">
                <span>Subtle</span>
                <span>Maximum</span>
              </div>
            </div>
          </div>

          {/* Style Preset */}
          <div className="space-y-3 pt-2">
            <div className="flex items-center">
              <Label className="text-sm font-medium">Style</Label>
              <InfoTip>
                <strong>Clean:</strong> Professional with soft shadows.<br/>
                <strong>Bold Viral:</strong> Heavy outlines for TikTok/Reels.<br/>
                <strong>Minimal:</strong> Subtle, elegant look.
              </InfoTip>
            </div>
            <div className="flex flex-wrap gap-2">
              {([
                { id: 'bold_viral', label: 'Bold Viral' },
                { id: 'clean', label: 'Clean' },
                { id: 'minimal', label: 'Minimal' },
              ] as const).map((preset) => (
                <OptionPill
                  key={preset.id}
                  selected={localSettings.style_preset === preset.id}
                  onClick={() => updateSetting('style_preset', preset.id)}
                >
                  {preset.label}
                </OptionPill>
              ))}
            </div>
          </div>

          <div className="space-y-3 pt-2">
            <Label className="text-sm font-medium">Size</Label>
            <div className="flex flex-wrap gap-2">
              {([
                { id: 'xsmall', label: 'X-Small' },
                { id: 'small', label: 'Small' },
                { id: 'medium', label: 'Medium' },
                { id: 'large', label: 'Large' },
              ] as const).map((size) => (
                <OptionPill
                  key={size.id}
                  selected={localSettings.size === size.id}
                  onClick={() => updateSetting('size', size.id)}
                >
                  {size.label}
                </OptionPill>
              ))}
            </div>
          </div>

          {/* Text Color */}
          <div className="space-y-3 pt-2">
            <div className="flex items-center">
              <Label className="text-sm font-medium">Text Color</Label>
              <InfoTip>
                The default color of your subtitle text. Choose based on your video's background.
              </InfoTip>
            </div>
            <div className="flex flex-wrap gap-2">
              <OptionPill
                selected={localSettings.text_color === 'white'}
                onClick={() => updateSetting('text_color', 'white')}
              >
                White
              </OptionPill>
              <OptionPill
                selected={localSettings.text_color === 'black'}
                onClick={() => updateSetting('text_color', 'black')}
              >
                Black
              </OptionPill>
            </div>
          </div>

          {/* Text Stroke */}
          <div className="flex items-center justify-between pt-2">
            <div className="flex items-center">
              <Label className="text-sm font-medium">Contrast Stroke</Label>
              <InfoTip>
                Adds a thin outline around text for visibility on any background. White text gets a black stroke, black text gets a white stroke.
              </InfoTip>
            </div>
            <Switch
              checked={localSettings.text_stroke}
              onCheckedChange={(checked) => updateSetting('text_stroke', checked)}
            />
          </div>
        </SettingSection>

        {/* Highlighting Section */}
        <SettingSection icon={Palette} title="Highlighting">
          {/* Highlight Mode */}
          <div className="space-y-3">
            <div className="flex items-center">
              <Label className="text-sm font-medium">Mode</Label>
              <InfoTip>
                Highlighted words change color as they're spoken, creating a karaoke-style effect.
              </InfoTip>
            </div>
            <div className="flex flex-wrap gap-2">
              {(['highlight_keywords', 'plain'] as const).map((mode) => (
                <OptionPill
                  key={mode}
                  selected={localSettings.emphasis_mode === mode}
                  onClick={() => updateSetting('emphasis_mode', mode)}
                >
                  {mode === 'highlight_keywords' ? 'Karaoke' : 'Plain'}
                </OptionPill>
              ))}
            </div>
          </div>

          {localSettings.emphasis_mode === 'highlight_keywords' && (
            <>
              {/* Highlight Color */}
              <div className="space-y-3 pt-2">
                <Label className="text-sm font-medium">Color</Label>
                <div className="flex flex-wrap gap-2.5">
                  {(Object.keys(HIGHLIGHT_COLORS) as Array<keyof typeof HIGHLIGHT_COLORS>).map((colorKey) => (
                    <ColorSwatch
                      key={colorKey}
                      color={HIGHLIGHT_COLORS[colorKey].color}
                      label={HIGHLIGHT_COLORS[colorKey].label}
                      selected={localSettings.highlight_color === colorKey}
                      onClick={() => updateSetting('highlight_color', colorKey)}
                    />
                  ))}
                </div>
              </div>

              {/* Background Style */}
              <div className="space-y-3 pt-2">
                <div className="flex items-center">
                  <Label className="text-sm font-medium">Background</Label>
                  <InfoTip>
                    <strong>None:</strong> Text only.<br/>
                    <strong>Solid:</strong> Colored box behind word.<br/>
                    <strong>Gradient:</strong> Two-color gradient with glow.
                  </InfoTip>
                </div>
                <div className="flex flex-wrap gap-2">
                  {(['none', 'solid', 'gradient'] as const).map((bg) => (
                    <OptionPill
                      key={bg}
                      selected={localSettings.highlight_background === bg}
                      onClick={() => updateSetting('highlight_background', bg)}
                    >
                      {bg.charAt(0).toUpperCase() + bg.slice(1)}
                    </OptionPill>
                  ))}
                </div>
              </div>

              {/* Highlighted Text Color - only show when background is used */}
              {localSettings.highlight_background !== 'none' && (
                <div className="space-y-3 pt-2">
                  <div className="flex items-center">
                    <Label className="text-sm font-medium">Highlighted Text</Label>
                    <InfoTip>
                      The text color when a word is highlighted with a background. Choose for best contrast with your highlight color.
                    </InfoTip>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <OptionPill
                      selected={localSettings.highlight_text_color === 'black'}
                      onClick={() => updateSetting('highlight_text_color', 'black')}
                    >
                      Black
                    </OptionPill>
                    <OptionPill
                      selected={localSettings.highlight_text_color === 'white'}
                      onClick={() => updateSetting('highlight_text_color', 'white')}
                    >
                      White
                    </OptionPill>
                  </div>
                </div>
              )}
            </>
          )}
        </SettingSection>

        {/* Animation Section */}
        <SettingSection icon={Move} title="Animation">
          <div className="space-y-3">
            <div className="flex items-center">
              <Label className="text-sm font-medium">Word Pop</Label>
              <InfoTip>
                <strong>Static:</strong> No size change.<br/>
                <strong>Soft:</strong> Subtle scale-up with glow.<br/>
                <strong>Punchy:</strong> Snappy scale-up with burst.<br/>
                <strong>Bubble:</strong> Playful bubble pop-in effect.
              </InfoTip>
            </div>
            <div className="flex flex-wrap gap-2">
              {(['static', 'soft', 'punchy', 'bubble'] as const).map((motion) => (
                <OptionPill
                  key={motion}
                  selected={localSettings.motion_level === motion}
                  onClick={() => updateSetting('motion_level', motion)}
                >
                  {motion.charAt(0).toUpperCase() + motion.slice(1)}
                </OptionPill>
              ))}
            </div>
          </div>
        </SettingSection>

        {/* Reading Flow Section */}
        <SettingSection icon={Eye} title="Reading Flow">
          {/* Position Slider */}
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <Label className="text-sm font-medium">Position</Label>
              <span className="text-xs font-medium text-primary bg-primary/10 px-2 py-1 rounded-md">
                {getPositionLabel(localSettings.position_offset)}
              </span>
            </div>
            <div className="pt-1">
              <Slider
                value={[localSettings.position_offset]}
                onValueChange={([value]) => updateSetting('position_offset', value)}
                min={5}
                max={35}
                step={5}
                className="w-full"
              />
              <div className="flex justify-between text-[11px] text-muted-foreground mt-2 px-0.5">
                <span>Bottom</span>
                <span>Upper</span>
              </div>
            </div>
          </div>

          {/* Words Visible */}
          <div className="space-y-3 pt-2">
            <div className="flex items-center">
              <Label className="text-sm font-medium">Words Visible</Label>
              <InfoTip>
                How many words appear at once. Fewer = faster pace, more = easier reading.
              </InfoTip>
            </div>
            <div className="flex flex-wrap gap-2">
              {([
                { id: 'single', label: '1' },
                { id: 'few', label: '2-3' },
                { id: 'phrase', label: '3-5' },
                { id: 'line', label: 'Full' },
              ] as const).map((option) => (
                <OptionPill
                  key={option.id}
                  selected={localSettings.words_per_screen === option.id}
                  onClick={() => updateSetting('words_per_screen', option.id)}
                >
                  {option.label}
                </OptionPill>
              ))}
            </div>
          </div>

        </SettingSection>

        {/* Project Override */}
        <div className="pt-2 border-t border-border/40">
          <div className="flex items-center justify-between py-3">
            <div className="flex items-center">
              <Label className="text-sm font-medium">Allow Project Overrides</Label>
              <InfoTip>
                When enabled, each project can have its own subtitle settings.
              </InfoTip>
            </div>
            <Switch
              checked={allowProjectOverrides}
              onCheckedChange={(checked) => {
                setAllowProjectOverrides(checked);
                saveOverridesMutation.mutate(checked);
              }}
              disabled={saveOverridesMutation.isPending}
            />
          </div>
        </div>
        </div>  {/* End Settings Form */}
      </div>  {/* End Settings Content Card */}

      {/* Sticky Save Button - Only shows when changes exist */}
      <div 
        className={`sticky bottom-0 transition-all duration-300 lg:order-3 ${
          hasChanges 
            ? 'opacity-100 translate-y-0' 
            : 'opacity-0 translate-y-full pointer-events-none'
        }`}
      >
        <div className="p-4 bg-card/98 backdrop-blur-md border-t border-border/50 shadow-[0_-4px_16px_rgba(0,0,0,0.1)]">
          <Button
            onClick={() => saveMutation.mutate(localSettings)}
            disabled={!hasChanges || saveMutation.isPending}
            size="lg"
            className="w-full h-12 text-base font-semibold bg-primary text-primary-foreground hover:bg-primary/90 shadow-lg"
          >
            {saveMutation.isPending ? (
              <Loader2 className="h-5 w-5 animate-spin mr-2" />
            ) : (
              <Check className="h-5 w-5 mr-2" />
            )}
            Save Changes
          </Button>
        </div>
      </div>
    </div>
  );
}
