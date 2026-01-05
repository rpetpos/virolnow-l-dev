/**
 * @fileoverview Project-level Subtitle Settings Component
 * 
 * Allows users to customize subtitle settings for a specific project,
 * overriding their global defaults. Only shown when "Allow Project Overrides"
 * is enabled in global settings.
 */

import { useState, useEffect } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Slider } from '@/components/ui/slider';
import { useToast } from '@/hooks/use-toast';
import { Loader2, Check, Type, Info, RotateCcw } from 'lucide-react';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@/components/ui/collapsible';

interface SubtitleSettingsData {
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

interface ProjectSubtitleSettingsProps {
  projectId: string;
  currentSettings: SubtitleSettingsData | null;
  globalSettings: SubtitleSettingsData | null;
  onSave: (settings: SubtitleSettingsData | null) => void;
  isSaving?: boolean;
}

const HIGHLIGHT_COLORS = {
  electric_yellow: { color: '#FFFF00', label: 'Yellow' },
  hot_pink: { color: '#FF1493', label: 'Pink' },
  lime_green: { color: '#32CD32', label: 'Green' },
  fire_orange: { color: '#FF6600', label: 'Orange' },
  ice_blue: { color: '#00BFFF', label: 'Blue' },
  royal_purple: { color: '#8B5CF6', label: 'Purple' },
  pure_white: { color: '#FFFFFF', label: 'White' },
} as const;

function InfoTip({ title, children }: { title?: string; children: React.ReactNode }) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button type="button" className="ml-1.5 p-0.5 rounded-full text-muted-foreground/50 hover:text-primary hover:bg-primary/10 transition-all">
          <Info className="h-3.5 w-3.5" />
        </button>
      </PopoverTrigger>
      <PopoverContent side="top" align="start" className="w-56 p-3 shadow-lg">
        {title && <p className="font-semibold text-sm text-foreground mb-1.5">{title}</p>}
        <p className="text-xs text-muted-foreground leading-relaxed">{children}</p>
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
        px-3 py-1.5 rounded-lg font-medium text-xs transition-all duration-200
        border
        ${selected
          ? 'bg-primary text-primary-foreground border-primary'
          : 'bg-transparent text-foreground/70 border-border/60 hover:border-primary/40 hover:text-foreground'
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
        relative w-7 h-7 rounded-lg transition-all duration-200 flex-shrink-0
        ${selected 
          ? 'ring-2 ring-primary ring-offset-1 ring-offset-background scale-110' 
          : 'hover:scale-105'
        }
        ${isWhite && !selected ? 'border border-border/60' : ''}
      `}
      style={{ 
        backgroundColor: color,
        boxShadow: selected ? `0 4px 12px ${color}40` : (isWhite ? 'inset 0 0 0 1px rgba(0,0,0,0.08)' : `0 2px 6px ${color}25`)
      }}
    >
      {selected && (
        <span className="absolute inset-0 flex items-center justify-center">
          <Check className="h-3 w-3 drop-shadow-md" style={{ 
            color: ['#FFFF00', '#32CD32', '#FFFFFF'].includes(color) ? '#000' : '#fff' 
          }} />
        </span>
      )}
    </button>
  );
}

export default function ProjectSubtitleSettings({
  projectId,
  currentSettings,
  globalSettings,
  onSave,
  isSaving = false,
}: ProjectSubtitleSettingsProps) {
  const { toast } = useToast();
  const [isOpen, setIsOpen] = useState(false);
  const [useCustom, setUseCustom] = useState(currentSettings !== null);
  const [localSettings, setLocalSettings] = useState<SubtitleSettingsData>(
    currentSettings || globalSettings || {
      style_preset: 'bold_viral',
      size: 'small',
      position_offset: 10,
      emphasis_mode: 'highlight_keywords',
      highlight_color: 'electric_yellow',
      highlight_background: 'none',
      motion_level: 'soft',
      energy_level: 6,
      words_per_screen: 'phrase',
      text_color: 'white',
      highlight_text_color: 'black',
      text_stroke: true,
    }
  );
  const [hasChanges, setHasChanges] = useState(false);

  // Reset to global settings
  const resetToGlobal = () => {
    setUseCustom(false);
    if (globalSettings) {
      setLocalSettings(globalSettings);
    }
    setHasChanges(true);
  };

  const updateSetting = <K extends keyof SubtitleSettingsData>(
    key: K,
    value: SubtitleSettingsData[K]
  ) => {
    setLocalSettings(prev => ({ ...prev, [key]: value }));
    setHasChanges(true);
    if (!useCustom) setUseCustom(true);
  };

  const handleSave = () => {
    if (useCustom) {
      onSave(localSettings);
    } else {
      onSave(null); // Clear project-level settings, use global
    }
    setHasChanges(false);
  };

  const getPositionLabel = (offset: number): string => {
    if (offset <= 5) return 'Bottom';
    if (offset <= 15) return 'Lower';
    if (offset <= 25) return 'Mid-Low';
    return 'Center';
  };

  return (
    <Collapsible open={isOpen} onOpenChange={setIsOpen}>
      <CollapsibleTrigger asChild>
        <button className="w-full flex items-center justify-between p-4 rounded-xl bg-card/60 border border-border/40 hover:border-primary/30 transition-all">
          <div className="flex items-center gap-3">
            <div className="h-9 w-9 rounded-xl bg-primary/10 flex items-center justify-center">
              <Type className="h-4 w-4 text-primary" />
            </div>
            <div className="text-left">
              <p className="font-semibold text-sm">Subtitle Settings</p>
              <p className="text-xs text-muted-foreground">
                {useCustom ? 'Custom for this project' : 'Using global defaults'}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            {hasChanges && (
              <span className="text-[10px] font-medium text-primary bg-primary/10 px-2 py-0.5 rounded-full">
                Unsaved
              </span>
            )}
            <svg
              className={`h-4 w-4 text-muted-foreground transition-transform ${isOpen ? 'rotate-180' : ''}`}
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
            >
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
            </svg>
          </div>
        </button>
      </CollapsibleTrigger>

      <CollapsibleContent className="mt-3 space-y-4 px-1">
        {/* Use Custom Toggle */}
        <div className="flex items-center justify-between py-2">
          <div className="flex items-center">
            <Label className="text-sm font-medium">Custom Subtitles</Label>
            <InfoTip title="Project Override">
              Enable to use custom subtitle settings for this project instead of your global defaults.
            </InfoTip>
          </div>
          <Switch
            checked={useCustom}
            onCheckedChange={(checked) => {
              setUseCustom(checked);
              setHasChanges(true);
            }}
          />
        </div>

        {useCustom && (
          <>
            {/* Reset Button */}
            <Button
              variant="ghost"
              size="sm"
              onClick={resetToGlobal}
              className="text-xs text-muted-foreground hover:text-foreground"
            >
              <RotateCcw className="h-3 w-3 mr-1.5" />
              Reset to Global Defaults
            </Button>

            {/* Style Preset */}
            <div className="space-y-2">
              <Label className="text-xs font-medium">Style</Label>
              <div className="flex flex-wrap gap-1.5">
                {([
                  { id: 'clean', label: 'Clean' },
                  { id: 'bold_viral', label: 'Bold' },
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

            {/* Text Size */}
            <div className="space-y-2">
              <Label className="text-xs font-medium">Size</Label>
              <div className="flex flex-wrap gap-1.5">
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

            {/* Position Slider */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <Label className="text-xs font-medium">Position</Label>
                <span className="text-xs font-medium text-primary bg-primary/10 px-2 py-0.5 rounded">
                  {getPositionLabel(localSettings.position_offset)}
                </span>
              </div>
              <Slider
                value={[localSettings.position_offset]}
                onValueChange={([value]) => updateSetting('position_offset', value)}
                min={5}
                max={35}
                step={5}
                className="w-full"
              />
            </div>

            {/* Highlight Mode */}
            <div className="space-y-2">
              <Label className="text-xs font-medium">Highlight</Label>
              <div className="flex flex-wrap gap-1.5">
                {(['plain', 'highlight_keywords'] as const).map((mode) => (
                  <OptionPill
                    key={mode}
                    selected={localSettings.emphasis_mode === mode}
                    onClick={() => updateSetting('emphasis_mode', mode)}
                  >
                    {mode === 'highlight_keywords' ? 'On' : 'Off'}
                  </OptionPill>
                ))}
              </div>
            </div>

            {localSettings.emphasis_mode === 'highlight_keywords' && (
              <>
                {/* Highlight Color */}
                <div className="space-y-2">
                  <Label className="text-xs font-medium">Color</Label>
                  <div className="flex flex-wrap gap-2">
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
                <div className="space-y-2">
                  <Label className="text-xs font-medium">Background</Label>
                  <div className="flex flex-wrap gap-1.5">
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
              </>
            )}

            {/* Animation */}
            <div className="space-y-2">
              <Label className="text-xs font-medium">Animation</Label>
              <div className="flex flex-wrap gap-1.5">
                {(['static', 'soft', 'punchy'] as const).map((motion) => (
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

            {/* Energy Level */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <Label className="text-xs font-medium">Intensity</Label>
                <span className="text-xs font-bold bg-primary text-primary-foreground w-6 h-6 rounded flex items-center justify-center">
                  {localSettings.energy_level}
                </span>
              </div>
              <Slider
                value={[localSettings.energy_level]}
                onValueChange={([value]) => updateSetting('energy_level', value)}
                min={0}
                max={10}
                step={1}
                className="w-full"
              />
            </div>
          </>
        )}

        {/* Save Button */}
        {hasChanges && (
          <Button
            onClick={handleSave}
            disabled={isSaving}
            size="sm"
            className="w-full"
          >
            {isSaving ? (
              <Loader2 className="h-4 w-4 animate-spin mr-2" />
            ) : (
              <Check className="h-4 w-4 mr-2" />
            )}
            Save Subtitle Settings
          </Button>
        )}
      </CollapsibleContent>
    </Collapsible>
  );
}
