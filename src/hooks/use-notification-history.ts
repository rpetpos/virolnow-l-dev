import * as React from "react";

export interface NotificationHistoryItem {
  id: string;
  title?: string;
  description?: string;
  variant?: "default" | "destructive" | "success";
  timestamp: Date;
  isImportant: boolean;
  isSeen: boolean;
  // For linking notifications to specific content (e.g., output ID, project ID)
  relatedId?: string;
  relatedType?: "output" | "project" | "clip";
}

interface NotificationHistoryState {
  notifications: NotificationHistoryItem[];
}

const STORAGE_KEY = "notification-history";
const MAX_NOTIFICATIONS = 100;

// In-memory state
let memoryState: NotificationHistoryState = { notifications: [] };
const listeners: Array<(state: NotificationHistoryState) => void> = [];

// Load from localStorage on init
function loadFromStorage(): NotificationHistoryItem[] {
  if (typeof window === "undefined") return [];
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (stored) {
      const parsed = JSON.parse(stored);
      return parsed.map((item: NotificationHistoryItem) => ({
        ...item,
        timestamp: new Date(item.timestamp),
        isImportant: item.isImportant ?? false,
        isSeen: item.isSeen ?? false,
      }));
    }
  } catch {
    // Ignore parse errors
  }
  return [];
}

// Save to localStorage
function saveToStorage(notifications: NotificationHistoryItem[]) {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(notifications));
  } catch {
    // Ignore storage errors
  }
}

// Initialize from storage
memoryState = { notifications: loadFromStorage() };

function dispatch(notifications: NotificationHistoryItem[]) {
  memoryState = { notifications };
  saveToStorage(notifications);
  listeners.forEach((listener) => listener(memoryState));
}

export interface AddNotificationOptions {
  title?: string;
  description?: string;
  variant?: "default" | "destructive" | "success";
  isImportant?: boolean;
  relatedId?: string;
  relatedType?: "output" | "project" | "clip";
}

export function addNotificationToHistory(notification: AddNotificationOptions) {
  const newNotification: NotificationHistoryItem = {
    ...notification,
    id: `${Date.now()}-${Math.random().toString(36).substr(2, 9)}`,
    timestamp: new Date(),
    isImportant: notification.isImportant ?? false,
    isSeen: false,
  };

  const updated = [newNotification, ...memoryState.notifications].slice(
    0,
    MAX_NOTIFICATIONS
  );
  dispatch(updated);
}

export function clearNotificationHistory() {
  dispatch([]);
}

export function clearRegularNotifications() {
  const updated = memoryState.notifications.filter((n) => n.isImportant);
  dispatch(updated);
}

export function removeNotificationFromHistory(id: string) {
  const updated = memoryState.notifications.filter((n) => n.id !== id);
  dispatch(updated);
}

export function markNotificationAsSeen(id: string) {
  const updated = memoryState.notifications.map((n) =>
    n.id === id ? { ...n, isSeen: true } : n
  );
  dispatch(updated);
}

export function markAllImportantAsSeen() {
  const updated = memoryState.notifications.map((n) =>
    n.isImportant ? { ...n, isSeen: true } : n
  );
  dispatch(updated);
}

// Mark notifications as seen by related content (e.g., when user views a rendered video)
export function markRelatedNotificationsAsSeen(
  relatedId: string,
  relatedType?: "output" | "project" | "clip"
) {
  const updated = memoryState.notifications.map((n) => {
    if (n.relatedId === relatedId && (!relatedType || n.relatedType === relatedType)) {
      return { ...n, isSeen: true };
    }
    return n;
  });
  dispatch(updated);
}

export function useNotificationHistory() {
  const [state, setState] = React.useState<NotificationHistoryState>(memoryState);

  React.useEffect(() => {
    listeners.push(setState);
    // Sync with current state
    setState(memoryState);

    return () => {
      const index = listeners.indexOf(setState);
      if (index > -1) {
        listeners.splice(index, 1);
      }
    };
  }, []);

  const importantNotifications = state.notifications.filter((n) => n.isImportant);
  const regularNotifications = state.notifications.filter((n) => !n.isImportant);
  const unseenImportantCount = importantNotifications.filter((n) => !n.isSeen).length;

  return {
    notifications: state.notifications,
    importantNotifications,
    regularNotifications,
    unseenImportantCount,
    addNotification: addNotificationToHistory,
    clearHistory: clearNotificationHistory,
    clearRegularNotifications,
    removeNotification: removeNotificationFromHistory,
    markAsSeen: markNotificationAsSeen,
    markAllImportantAsSeen,
    markRelatedAsSeen: markRelatedNotificationsAsSeen,
  };
}
