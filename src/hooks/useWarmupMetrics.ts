/**
 * Hook for fetching warmup telemetry metrics with polling
 * Used by the Warm-up Telemetry Dashboard in Admin panel
 */

import { useState, useEffect, useCallback } from 'react';
import { useAdminApi } from './useAdminApi';

export interface WarmupServiceMetrics {
  total_warmups: number;
  total_skipped: number;
  success_rate: number;
  avg_response_ms: number | null;
  p95_response_ms: number | null;
  max_response_ms: number | null;
}

export interface WarmupStageBreakdown {
  stage: string;
  count: number;
  success_rate: number;
}

export interface SkipReasonBreakdown {
  reason: string;
  count: number;
}

export interface WarmupEvent {
  id: string;
  created_at: string;
  service: string;
  triggered: boolean;
  instances_requested: number;
  instances_warmed: number;
  errors: number;
  avg_response_ms: number | null;
  max_response_ms: number | null;
  trigger_stage: string | null;
  skip_reason: string | null;
  project_id: string | null;
}

export interface WarmupMetricsData {
  success_rate: number;
  total_warmups: number;
  total_skipped: number;
  by_service: {
    compositor: WarmupServiceMetrics;
    analyzer: WarmupServiceMetrics;
  };
  by_stage: WarmupStageBreakdown[];
  avg_response_ms: number | null;
  p95_response_ms: number | null;
  skip_reasons: SkipReasonBreakdown[];
  recent_events: WarmupEvent[];
  time_range_hours: number;
}

interface UseWarmupMetricsResult {
  data: WarmupMetricsData | null;
  isLoading: boolean;
  error: string | null;
  refetch: () => Promise<void>;
  lastFetchedAt: number | null;
}

export function useWarmupMetrics(pollInterval: number = 30000): UseWarmupMetricsResult {
  const { call } = useAdminApi();
  const [data, setData] = useState<WarmupMetricsData | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [lastFetchedAt, setLastFetchedAt] = useState<number | null>(null);

  const fetchMetrics = useCallback(async () => {
    try {
      const result = await call<WarmupMetricsData>('get_warmup_metrics');
      if (result.data) {
        setData(result.data);
        setError(null);
        setLastFetchedAt(Date.now());
      } else if (result.error) {
        setError(result.error);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to fetch warmup metrics');
    } finally {
      setIsLoading(false);
    }
  }, [call]);

  // Initial fetch
  useEffect(() => {
    fetchMetrics();
  }, [fetchMetrics]);

  // Polling with visibility awareness
  useEffect(() => {
    let intervalId: NodeJS.Timeout | null = null;
    
    const startPolling = () => {
      intervalId = setInterval(fetchMetrics, pollInterval);
    };
    
    const stopPolling = () => {
      if (intervalId) {
        clearInterval(intervalId);
        intervalId = null;
      }
    };
    
    const handleVisibilityChange = () => {
      if (document.hidden) {
        stopPolling();
      } else {
        fetchMetrics(); // Immediate refresh on tab focus
        startPolling();
      }
    };
    
    document.addEventListener('visibilitychange', handleVisibilityChange);
    
    if (!document.hidden) {
      startPolling();
    }
    
    return () => {
      stopPolling();
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [fetchMetrics, pollInterval]);

  return {
    data,
    isLoading,
    error,
    refetch: fetchMetrics,
    lastFetchedAt,
  };
}