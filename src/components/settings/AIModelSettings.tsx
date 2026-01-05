import { useState, useEffect } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/hooks/useAuth';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Badge } from '@/components/ui/badge';
import { Zap, Sparkles, Info, Loader2 } from 'lucide-react';
import { LoadingScreen } from '@/components/LoadingScreen';
import { useToast } from '@/hooks/use-toast';

interface ModelOption {
  id: string;
  name: string;
  description: string;
  badge?: string;
  badgeVariant?: 'default' | 'secondary' | 'outline';
  icon: React.ReactNode;
}

const MODEL_OPTIONS: ModelOption[] = [
  {
    id: 'gemini-2.5-flash',
    name: 'Gemini 2.5 Flash',
    description: 'Fast & cost-effective. Best for most use cases with quick turnaround.',
    badge: 'Default',
    badgeVariant: 'secondary',
    icon: <Zap className="h-5 w-5 text-yellow-500" />,
  },
  {
    id: 'gemini-2.5-pro',
    name: 'Gemini 2.5 Pro',
    description: 'Higher quality reasoning. Better for complex multi-clip edits with nuanced storytelling.',
    badge: 'Premium',
    badgeVariant: 'default',
    icon: <Sparkles className="h-5 w-5 text-primary" />,
  },
];

export default function AIModelSettings() {
  const { user } = useAuth();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [selectedModel, setSelectedModel] = useState<string>('gemini-2.5-flash');

  // Fetch current user settings
  const { data: settings, isLoading } = useQuery({
    queryKey: ['user-settings-ai', user?.id],
    enabled: !!user?.id,
    queryFn: async () => {
      const { data, error } = await supabase
        .from('user_settings')
        .select('id, stage2_model')
        .eq('user_id', user!.id)
        .maybeSingle();
      
      if (error) throw error;
      return data;
    },
  });

  // Update local state when settings load
  useEffect(() => {
    if (settings?.stage2_model) {
      setSelectedModel(settings.stage2_model);
    }
  }, [settings]);

  // Mutation to save model preference
  const saveMutation = useMutation({
    mutationFn: async (model: string) => {
      if (!user?.id) throw new Error('Not authenticated');

      // Check if settings exist
      if (settings?.id) {
        // Update existing settings
        const { error } = await supabase
          .from('user_settings')
          .update({ stage2_model: model, updated_at: new Date().toISOString() })
          .eq('id', settings.id);
        if (error) throw error;
      } else {
        // Create new settings with model preference
        const { error } = await supabase
          .from('user_settings')
          .insert({
            user_id: user.id,
            stage2_model: model,
          });
        if (error) throw error;
      }
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['user-settings-ai'] });
      toast({
        title: 'Model preference saved',
        description: 'Your AI model preference has been updated.',
      });
    },
    onError: (error) => {
      console.error('Failed to save model preference:', error);
      toast({
        variant: 'destructive',
        title: 'Error',
        description: 'Failed to save model preference. Please try again.',
      });
    },
  });

  const handleModelChange = (model: string) => {
    setSelectedModel(model);
    saveMutation.mutate(model);
  };

  if (isLoading) {
    return <LoadingScreen showLogo={false} fullPage={false} />;
  }

  return (
    <div className="space-y-6 animate-fade-in">
      <Card className="border-border/50 shadow-md">
        <CardHeader className="pb-4">
          <CardTitle className="text-lg font-bold">AI Model for Plan Generation</CardTitle>
          <CardDescription>
            Choose which Gemini model to use for Stage 2 (edit plan generation). This affects quality and speed of plan creation.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <RadioGroup
            value={selectedModel}
            onValueChange={handleModelChange}
            className="space-y-3"
            disabled={saveMutation.isPending}
          >
            {MODEL_OPTIONS.map((option) => (
              <Label
                key={option.id}
                htmlFor={option.id}
                className={`
                  flex items-start gap-4 p-4 rounded-xl border cursor-pointer transition-all
                  ${selectedModel === option.id 
                    ? 'border-primary bg-primary/5 ring-1 ring-primary/20' 
                    : 'border-border/50 hover:border-border hover:bg-muted/30'
                  }
                  ${saveMutation.isPending ? 'opacity-50 cursor-not-allowed' : ''}
                `}
              >
                <RadioGroupItem value={option.id} id={option.id} className="mt-1" />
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
              <p className="font-medium text-foreground">When to use each model:</p>
              <ul className="list-disc list-inside space-y-1 pl-1">
                <li><strong>Flash:</strong> Quick iterations, simple projects, testing ideas</li>
                <li><strong>Pro:</strong> Final production, complex multi-clip edits, nuanced storytelling</li>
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
