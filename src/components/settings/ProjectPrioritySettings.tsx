import { useState, useEffect } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/hooks/useAuth';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Badge } from '@/components/ui/badge';
import { ArrowDown, Shuffle, Info, Loader2 } from 'lucide-react';
import { LoadingScreen } from '@/components/LoadingScreen';
import { useToast } from '@/hooks/use-toast';

interface PriorityOption {
  id: string;
  name: string;
  description: string;
  badge?: string;
  badgeVariant?: 'default' | 'secondary' | 'outline';
  icon: React.ReactNode;
}

const PRIORITY_OPTIONS: PriorityOption[] = [
  {
    id: 'fifo',
    name: 'First In, First Out',
    description: 'Projects are processed in the order they were created. Earlier projects complete first, later projects wait.',
    badge: 'Default',
    badgeVariant: 'secondary',
    icon: <ArrowDown className="h-5 w-5 text-blue-500" />,
  },
  {
    id: 'fair_share',
    name: 'Fair Share (Round-Robin)',
    description: 'Processing is distributed equally across all projects. All projects progress together and finish around the same time.',
    badge: 'Parallel',
    badgeVariant: 'outline',
    icon: <Shuffle className="h-5 w-5 text-primary" />,
  },
];

export default function ProjectPrioritySettings() {
  const { user } = useAuth();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [selectedMode, setSelectedMode] = useState<string>('fifo');

  // Fetch current user settings
  const { data: settings, isLoading } = useQuery({
    queryKey: ['user-settings-priority', user?.id],
    enabled: !!user?.id,
    queryFn: async () => {
      const { data, error } = await supabase
        .from('user_settings')
        .select('id, project_priority_mode')
        .eq('user_id', user!.id)
        .maybeSingle();
      
      if (error) throw error;
      return data;
    },
  });

  // Update local state when settings load
  useEffect(() => {
    if (settings?.project_priority_mode) {
      setSelectedMode(settings.project_priority_mode);
    }
  }, [settings]);

  // Mutation to save priority preference
  const saveMutation = useMutation({
    mutationFn: async (mode: string) => {
      if (!user?.id) throw new Error('Not authenticated');

      // Check if settings exist
      if (settings?.id) {
        // Update existing settings
        const { error } = await supabase
          .from('user_settings')
          .update({ project_priority_mode: mode, updated_at: new Date().toISOString() })
          .eq('id', settings.id);
        if (error) throw error;
      } else {
        // Create new settings with priority preference
        const { error } = await supabase
          .from('user_settings')
          .insert({
            user_id: user.id,
            project_priority_mode: mode,
          });
        if (error) throw error;
      }
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['user-settings-priority'] });
      toast({
        title: 'Priority mode saved',
        description: 'Your project priority preference has been updated.',
      });
    },
    onError: (error) => {
      console.error('Failed to save priority preference:', error);
      toast({
        variant: 'destructive',
        title: 'Error',
        description: 'Failed to save priority preference. Please try again.',
      });
    },
  });

  const handleModeChange = (mode: string) => {
    setSelectedMode(mode);
    saveMutation.mutate(mode);
  };

  if (isLoading) {
    return <LoadingScreen showLogo={false} fullPage={false} />;
  }

  return (
    <div className="space-y-6 animate-fade-in">
      <Card className="border-border/50 shadow-md">
        <CardHeader className="pb-4">
          <CardTitle className="text-lg font-bold">Project Processing Priority</CardTitle>
          <CardDescription>
            Choose how multiple projects are processed when you have several running at the same time.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <RadioGroup
            value={selectedMode}
            onValueChange={handleModeChange}
            className="space-y-3"
            disabled={saveMutation.isPending}
          >
            {PRIORITY_OPTIONS.map((option) => (
              <Label
                key={option.id}
                htmlFor={`priority-${option.id}`}
                className={`
                  flex items-start gap-4 p-4 rounded-xl border cursor-pointer transition-all
                  ${selectedMode === option.id 
                    ? 'border-primary bg-primary/5 ring-1 ring-primary/20' 
                    : 'border-border/50 hover:border-border hover:bg-muted/30'
                  }
                  ${saveMutation.isPending ? 'opacity-50 cursor-not-allowed' : ''}
                `}
              >
                <RadioGroupItem value={option.id} id={`priority-${option.id}`} className="mt-1" />
                <div className="flex-1 space-y-1">
                  <div className="flex items-center gap-2">
                    {option.icon}
                    <span className="font-semibold">{option.name}</span>
                    {option.badge && (
                      <Badge variant={option.badgeVariant} className="text-xs">
                        {option.badge}
                      </Badge>
                    )}
                  </div>
                  <p className="text-sm text-muted-foreground leading-relaxed">
                    {option.description}
                  </p>
                </div>
              </Label>
            ))}
          </RadioGroup>

          {/* Info box */}
          <div className="flex items-start gap-3 p-4 rounded-xl bg-muted/50 border border-border/30">
            <Info className="h-5 w-5 text-muted-foreground flex-shrink-0 mt-0.5" />
            <div className="text-sm text-muted-foreground space-y-1">
              <p className="font-medium text-foreground">When to use each mode:</p>
              <ul className="list-disc list-inside space-y-1 pl-1">
                <li><strong>FIFO:</strong> When you need one project finished ASAP before others</li>
                <li><strong>Fair Share:</strong> When all projects are equally important and you want them ready together</li>
              </ul>
            </div>
          </div>

          {saveMutation.isPending && (
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" />
              <span>Saving...</span>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
