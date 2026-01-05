import * as React from "react";

import type { ToastActionElement, ToastProps } from "@/components/ui/toast";
import { addNotificationToHistory, type AddNotificationOptions } from "@/hooks/use-notification-history";

const TOAST_LIMIT = 3;
const TOAST_REMOVE_DELAY = 50;
const TOAST_AUTO_DISMISS_DELAY = 2000; // Shortened - users can view in notification center
const TOAST_FLY_ANIMATION_DURATION = 600; // Match CSS animation duration + buffer

type ToasterToast = ToastProps & {
  id: string;
  title?: React.ReactNode;
  description?: React.ReactNode;
  action?: ToastActionElement;
  isFlying?: boolean;
};

const actionTypes = {
  ADD_TOAST: "ADD_TOAST",
  UPDATE_TOAST: "UPDATE_TOAST",
  DISMISS_TOAST: "DISMISS_TOAST",
  REMOVE_TOAST: "REMOVE_TOAST",
  SET_FLYING: "SET_FLYING",
} as const;

let count = 0;

function genId() {
  count = (count + 1) % Number.MAX_SAFE_INTEGER;
  return count.toString();
}

type ActionType = typeof actionTypes;

type Action =
  | {
      type: ActionType["ADD_TOAST"];
      toast: ToasterToast;
    }
  | {
      type: ActionType["UPDATE_TOAST"];
      toast: Partial<ToasterToast>;
    }
  | {
      type: ActionType["DISMISS_TOAST"];
      toastId?: ToasterToast["id"];
    }
  | {
      type: ActionType["REMOVE_TOAST"];
      toastId?: ToasterToast["id"];
    }
  | {
      type: ActionType["SET_FLYING"];
      toastId: ToasterToast["id"];
    };

interface State {
  toasts: ToasterToast[];
}

const toastTimeouts = new Map<string, ReturnType<typeof setTimeout>>();
const autoDismissTimeouts = new Map<string, ReturnType<typeof setTimeout>>();

const addToRemoveQueue = (toastId: string) => {
  if (toastTimeouts.has(toastId)) {
    clearTimeout(toastTimeouts.get(toastId));
    toastTimeouts.delete(toastId);
  }

  const timeout = setTimeout(() => {
    toastTimeouts.delete(toastId);
    dispatch({
      type: "REMOVE_TOAST",
      toastId: toastId,
    });
  }, TOAST_REMOVE_DELAY);

  toastTimeouts.set(toastId, timeout);
};

const cancelAutoDismiss = (toastId: string) => {
  if (autoDismissTimeouts.has(toastId)) {
    clearTimeout(autoDismissTimeouts.get(toastId));
    autoDismissTimeouts.delete(toastId);
  }
};

export const reducer = (state: State, action: Action): State => {
  switch (action.type) {
    case "ADD_TOAST":
      return {
        ...state,
        toasts: [action.toast, ...state.toasts].slice(0, TOAST_LIMIT),
      };

    case "UPDATE_TOAST":
      return {
        ...state,
        toasts: state.toasts.map((t) => (t.id === action.toast.id ? { ...t, ...action.toast } : t)),
      };

    case "SET_FLYING":
      return {
        ...state,
        toasts: state.toasts.map((t) => 
          t.id === action.toastId ? { ...t, isFlying: true } : t
        ),
      };

    case "DISMISS_TOAST":
      // Pure reducer - side effects handled by dismissToast function
      return state;
    
    case "REMOVE_TOAST":
      if (action.toastId === undefined) {
        return {
          ...state,
          toasts: [],
        };
      }
      return {
        ...state,
        toasts: state.toasts.filter((t) => t.id !== action.toastId),
      };
  }
};

const listeners: Array<(state: State) => void> = [];

let memoryState: State = { toasts: [] };

function dispatch(action: Action) {
  memoryState = reducer(memoryState, action);
  listeners.forEach((listener) => {
    listener(memoryState);
  });
}

// Handle dismiss with fly animation
function dismissToast(toastId?: string) {
  const toasts = toastId 
    ? memoryState.toasts.filter(t => t.id === toastId)
    : [...memoryState.toasts];
  
  toasts.forEach((toast) => {
    cancelAutoDismiss(toast.id);
    
    // Set flying state to trigger animation
    dispatch({ type: "SET_FLYING", toastId: toast.id });
    
    // Remove after animation completes
    setTimeout(() => {
      addToRemoveQueue(toast.id);
    }, TOAST_FLY_ANIMATION_DURATION);
  });
}

// Schedule auto-dismiss for a toast
function scheduleAutoDismiss(toastId: string) {
  if (autoDismissTimeouts.has(toastId)) {
    clearTimeout(autoDismissTimeouts.get(toastId));
  }

  const timeout = setTimeout(() => {
    autoDismissTimeouts.delete(toastId);
    dismissToast(toastId);
  }, TOAST_AUTO_DISMISS_DELAY);

  autoDismissTimeouts.set(toastId, timeout);
}

type Toast = Omit<ToasterToast, "id"> & {
  isImportant?: boolean;
  relatedId?: string;
  relatedType?: "output" | "project" | "clip";
};

function toast({ isImportant, relatedId, relatedType, ...props }: Toast) {
  const id = genId();

  const update = (props: ToasterToast) =>
    dispatch({
      type: "UPDATE_TOAST",
      toast: { ...props, id },
    });
  const dismiss = () => dismissToast(id);

  // Add to notification history
  const historyOptions: AddNotificationOptions = {
    title: typeof props.title === 'string' ? props.title : undefined,
    description: typeof props.description === 'string' ? props.description : undefined,
    variant: props.variant as "default" | "destructive" | "success" | undefined,
    isImportant: isImportant ?? false,
    relatedId,
    relatedType,
  };
  addNotificationToHistory(historyOptions);

  dispatch({
    type: "ADD_TOAST",
    toast: {
      ...props,
      id,
      open: true,
      onOpenChange: (open) => {
        if (!open) dismiss();
      },
    },
  });

  // Schedule auto-dismiss after adding
  scheduleAutoDismiss(id);

  return {
    id: id,
    dismiss,
    update,
  };
}

function useToast() {
  const [state, setState] = React.useState<State>(memoryState);

  React.useEffect(() => {
    listeners.push(setState);
    return () => {
      const index = listeners.indexOf(setState);
      if (index > -1) {
        listeners.splice(index, 1);
      }
    };
  }, []);

  return {
    ...state,
    toast,
    dismiss: (toastId?: string) => dismissToast(toastId),
  };
}

export { useToast, toast };
