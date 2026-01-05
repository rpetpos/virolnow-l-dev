/**
 * @fileoverview Global Render Status Listener Hook
 * 
 * This hook subscribes to real-time changes in the outputs table and triggers
 * notifications when renders complete or fail. It runs at the app level to
 * ensure notifications appear regardless of which page the user is on.
 * 
 * @module hooks/useGlobalRenderListener
 */

import { useEffect, useRef } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { useQueryClient } from '@tanstack/react-query';
import { useToast } from '@/hooks/use-toast';
import { addNotificationToHistory } from '@/hooks/use-notification-history';
import type { RealtimeChannel } from '@supabase/supabase-js';

interface OutputRecord {
  id: string;
  status: string;
  edit_plan_id: string;
  rendered_url?: string | null;
  error_message?: string | null;
}

// Track which outputs we've already notified about to avoid duplicates
const notifiedOutputs = new Set<string>();

/**
 * Global hook that listens for render completions across all projects
 * and triggers notifications + cache invalidation
 */
export function useGlobalRenderListener() {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const channelRef = useRef<RealtimeChannel | null>(null);

  useEffect(() => {
    // Clean up any existing channel
    if (channelRef.current) {
      supabase.removeChannel(channelRef.current);
    }

    // Subscribe to all output status changes
    const channel = supabase
      .channel('global-outputs-status')
      .on(
        'postgres_changes',
        {
          event: 'UPDATE',
          schema: 'public',
          table: 'outputs',
        },
        async (payload) => {
          const newRecord = payload.new as OutputRecord;
          const oldRecord = payload.old as OutputRecord;

          // Only care about status transitions to terminal states
          if (!newRecord || !oldRecord) return;
          
          const statusChanged = newRecord.status !== oldRecord.status;
          if (!statusChanged) return;

          const isCompleted = newRecord.status === 'ready';
          const isFailed = newRecord.status === 'failed';
          
          if (!isCompleted && !isFailed) return;

          // Avoid duplicate notifications
          const notificationKey = `${newRecord.id}-${newRecord.status}`;
          if (notifiedOutputs.has(notificationKey)) return;
          notifiedOutputs.add(notificationKey);

          // Fetch project name for the notification
          let projectName = 'Your project';
          let variantLabel = '';
          try {
            const { data: editPlan } = await supabase
              .from('edit_plans')
              .select('project_id, variant_label')
              .eq('id', newRecord.edit_plan_id)
              .single();

            if (editPlan) {
              variantLabel = editPlan.variant_label || '';
              const { data: project } = await supabase
                .from('projects')
                .select('name')
                .eq('id', editPlan.project_id)
                .single();
              
              if (project) {
                projectName = project.name;
              }

              // Invalidate project-specific queries
              queryClient.invalidateQueries({ queryKey: ['outputs', editPlan.project_id] });
            }
          } catch {
            // Continue with default project name
          }

          // Invalidate projects list to update any status indicators
          queryClient.invalidateQueries({ queryKey: ['projects'] });

          if (isCompleted) {
            // Success notification
            toast({
              title: 'Video ready',
              description: `${projectName}${variantLabel ? ` (${variantLabel})` : ''} has finished rendering.`,
              variant: 'default',
            });

            addNotificationToHistory({
              title: 'Video ready',
              description: `${projectName}${variantLabel ? ` (${variantLabel})` : ''} has finished rendering.`,
              variant: 'success',
              isImportant: true,
              relatedId: newRecord.id,
              relatedType: 'output',
            });
          } else if (isFailed) {
            // Failure notification
            const errorMsg = newRecord.error_message || 'Unknown error';
            toast({
              title: 'Render failed',
              description: `${projectName}${variantLabel ? ` (${variantLabel})` : ''}: ${errorMsg}`,
              variant: 'destructive',
            });

            addNotificationToHistory({
              title: 'Render failed',
              description: `${projectName}${variantLabel ? ` (${variantLabel})` : ''}: ${errorMsg}`,
              variant: 'destructive',
              isImportant: true,
              relatedId: newRecord.id,
              relatedType: 'output',
            });
          }
        }
      )
      .subscribe();

    channelRef.current = channel;

    return () => {
      if (channelRef.current) {
        supabase.removeChannel(channelRef.current);
        channelRef.current = null;
      }
    };
  }, [queryClient, toast]);
}
