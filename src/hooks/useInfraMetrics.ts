/**
 * @fileoverview Infrastructure Metrics Hook
 * 
 * Fetches GCP infrastructure metrics from admin-api with caching.
 * Provides Cloud Tasks queue depth/delay and Scaling Advisor recommendations.
 */

import { useState, useCallback, useEffect, useRef } from "react";
import { useAdminApi } from "./useAdminApi";
import type { AdvisorResult, ScalingRecommendation } from "@/components/admin/ScalingAdvisorCard";
import type { ScalingCommand } from "@/components/admin/ScalingCommandsSheet";

interface CloudTasksMetrics {
  queue_id: string;
  depth: number | null;
  delay_p99_seconds: number | null;
  error?: string;
}

interface InfraMetricsData {
  available: boolean;
  from_cache: boolean;
  fetched_at: number;
  cache_age_seconds: number;
  error?: string;
  cloud_tasks: {
    renders: CloudTasksMetrics;
    analysis: CloudTasksMetrics;
  } | null;
  db_signals: {
    oldest_pending_minutes: number | null;
    stuck_total: number;
  } | null;
  advisor: AdvisorResult | null;
  commands: ScalingCommand[];
}

interface UseInfraMetricsResult {
  data: InfraMetricsData | null;
  isLoading: boolean;
  error: string | null;
  refetch: () => Promise<void>;
  lastFetchedAt: Date | null;
}

export function useInfraMetrics(pollInterval: number = 15000): UseInfraMetricsResult {
  const { call } = useAdminApi();
  const [data, setData] = useState<InfraMetricsData | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [lastFetchedAt, setLastFetchedAt] = useState<Date | null>(null);
  const pollingRef = useRef<NodeJS.Timeout | null>(null);

  const fetchMetrics = useCallback(async () => {
    try {
      const result = await call<InfraMetricsData>("get_infra_metrics");
      
      if (result.error) {
        setError(result.error);
        setData(null);
      } else if (result.data) {
        setData(result.data);
        setError(null);
        setLastFetchedAt(new Date());
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to fetch infrastructure metrics");
      setData(null);
    } finally {
      setIsLoading(false);
    }
  }, [call]);

  // Initial fetch
  useEffect(() => {
    fetchMetrics();
  }, [fetchMetrics]);

  // Polling with visibility handling
  useEffect(() => {
    const startPolling = () => {
      if (pollingRef.current) clearInterval(pollingRef.current);
      pollingRef.current = setInterval(fetchMetrics, pollInterval);
    };

    const stopPolling = () => {
      if (pollingRef.current) {
        clearInterval(pollingRef.current);
        pollingRef.current = null;
      }
    };

    const handleVisibility = () => {
      if (document.hidden) {
        stopPolling();
      } else {
        fetchMetrics();
        startPolling();
      }
    };

    startPolling();
    document.addEventListener("visibilitychange", handleVisibility);

    return () => {
      stopPolling();
      document.removeEventListener("visibilitychange", handleVisibility);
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
