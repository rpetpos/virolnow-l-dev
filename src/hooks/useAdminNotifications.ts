/**
 * @fileoverview Admin Notifications Hook
 * 
 * Fetches and manages DB-backed admin notifications for super admins.
 * Part of the Phase 2 Enterprise Monitoring system.
 */

import { useState, useCallback, useEffect } from "react";
import { useAdminApi } from "./useAdminApi";

export interface AdminNotification {
  id: string;
  created_at: string;
  min_role: string;
  title: string;
  description: string | null;
  severity: "info" | "warn" | "critical";
  category: string;
  dedup_key: string;
  link: string | null;
  metadata: Record<string, unknown> | null;
  is_seen: boolean;
  seen_at: string | null;
  seen_by: string | null;
}

interface UseAdminNotificationsResult {
  notifications: AdminNotification[];
  unseenCount: number;
  isLoading: boolean;
  error: string | null;
  refetch: () => Promise<void>;
  markAsSeen: (notificationId: string) => Promise<void>;
}

export function useAdminNotifications(): UseAdminNotificationsResult {
  const { call } = useAdminApi();
  const [notifications, setNotifications] = useState<AdminNotification[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const fetchNotifications = useCallback(async () => {
    try {
      const result = await call<{ notifications: AdminNotification[] }>("get_admin_notifications");
      
      if (result.error) {
        setError(result.error);
      } else if (result.data?.notifications) {
        setNotifications(result.data.notifications);
        setError(null);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to fetch notifications");
    } finally {
      setIsLoading(false);
    }
  }, [call]);

  const markAsSeen = useCallback(async (notificationId: string) => {
    try {
      const result = await call("mark_admin_notification_seen", { notification_id: notificationId });
      
      if (!result.error) {
        // Optimistically update local state
        setNotifications((prev) =>
          prev.map((n) =>
            n.id === notificationId ? { ...n, is_seen: true, seen_at: new Date().toISOString() } : n
          )
        );
      }
    } catch (err) {
      console.error("Failed to mark notification as seen:", err);
    }
  }, [call]);

  // Initial fetch
  useEffect(() => {
    fetchNotifications();
  }, [fetchNotifications]);

  // Poll every 60 seconds
  useEffect(() => {
    const interval = setInterval(fetchNotifications, 60000);
    return () => clearInterval(interval);
  }, [fetchNotifications]);

  const unseenCount = notifications.filter((n) => !n.is_seen).length;

  return {
    notifications,
    unseenCount,
    isLoading,
    error,
    refetch: fetchNotifications,
    markAsSeen,
  };
}
