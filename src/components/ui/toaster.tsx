import { useEffect, useState, useRef, useLayoutEffect } from "react";
import { useToast } from "@/hooks/use-toast";
import { CheckCircle2, AlertCircle, X } from "lucide-react";
import { cn } from "@/lib/utils";
import gsap from "gsap";

interface ToastItemProps {
  id: string;
  title?: React.ReactNode;
  description?: React.ReactNode;
  variant?: "default" | "destructive" | "success";
  isFlying?: boolean;
  onClose: () => void;
}

function ToastItem({ id, title, description, variant = "default", isFlying, onClose }: ToastItemProps) {
  const [animState, setAnimState] = useState<"enter" | "visible" | "fly">("enter");
  const toastRef = useRef<HTMLDivElement>(null);
  const hasStartedFlying = useRef(false);

  // Enter animation
  useEffect(() => {
    const timer = requestAnimationFrame(() => {
      setAnimState("visible");
    });
    return () => cancelAnimationFrame(timer);
  }, []);

  // GSAP fly animation when isFlying becomes true
  useLayoutEffect(() => {
    if (!isFlying || hasStartedFlying.current || !toastRef.current) return;
    
    hasStartedFlying.current = true;
    const element = toastRef.current;
    const bellIcon = document.getElementById("notification-bell-icon");
    
    if (!bellIcon) {
      setAnimState("fly");
      return;
    }
    
    const toastRect = element.getBoundingClientRect();
    const bellRect = bellIcon.getBoundingClientRect();
    
    // Calculate target position
    const toastCenterX = toastRect.left + toastRect.width / 2;
    const toastCenterY = toastRect.top + toastRect.height / 2;
    const bellCenterX = bellRect.left + bellRect.width / 2;
    const bellCenterY = bellRect.top + bellRect.height / 2;
    
    const deltaX = bellCenterX - toastCenterX;
    const deltaY = bellCenterY - toastCenterY;
    
    // Disable pointer events immediately
    element.style.pointerEvents = "none";
    element.style.transformOrigin = "center center";
    
    const duration = 0.55;
    
    // Kill any existing animations on this element
    gsap.killTweensOf(element);
    
    // Smooth curved path using different easing for X and Y
    gsap.to(element, {
      x: deltaX,
      duration: duration,
      ease: "power2.inOut"
    });
    
    gsap.to(element, {
      y: deltaY,
      duration: duration,
      ease: "power3.in"
    });
    
    // Smooth continuous scale shrink
    gsap.to(element, {
      scale: 0.08,
      duration: duration,
      ease: "power2.in"
    });
    
    // Single smooth rotation arc - no wiggle, just a gentle arc
    gsap.to(element, {
      rotation: -8,
      duration: duration * 0.6,
      ease: "power1.out"
    });
    
    // Then settle back to 0 at the end
    gsap.to(element, {
      rotation: 0,
      duration: duration * 0.4,
      delay: duration * 0.6,
      ease: "power2.in"
    });
    
    // Opacity - stays solid until very end
    gsap.to(element, {
      opacity: 0,
      duration: duration * 0.12,
      delay: duration * 0.88,
      ease: "power1.in",
      onComplete: () => {
        window.dispatchEvent(new CustomEvent("toast-arrived-at-bell"));
      }
    });
    
    setAnimState("fly");
    
    return () => {
      gsap.killTweensOf(element);
    };
  }, [isFlying]);

  const variantStyles = {
    default: "border-border/30 bg-card/98 text-foreground",
    destructive: "border-destructive/30 bg-card/98 text-foreground",
    success: "border-success/30 bg-card/98 text-foreground",
  };

  const iconColor = {
    default: "text-primary",
    destructive: "text-destructive",
    success: "text-success",
  };

  return (
    <div
      ref={toastRef}
      data-toast-id={id}
      className={cn(
        "pointer-events-auto relative flex w-full max-w-[300px] sm:max-w-[320px] items-start gap-3 overflow-hidden rounded-xl border p-3 shadow-lg shadow-black/20 backdrop-blur-xl",
        variantStyles[variant],
        // Animation states
        animState === "enter" && "translate-x-full opacity-0",
        animState === "visible" && "translate-x-0 opacity-100 transition-all duration-300 ease-out"
      )}
    >
      {/* Icon */}
      <div className="flex-shrink-0 mt-0.5">
        {variant === "destructive" ? (
          <AlertCircle className={cn("h-5 w-5", iconColor[variant])} />
        ) : (
          <CheckCircle2 className={cn("h-5 w-5", iconColor[variant])} />
        )}
      </div>

      {/* Content */}
      <div className="flex-1 min-w-0 grid gap-0.5 pr-5">
        {title && <p className="text-sm font-semibold text-foreground">{title}</p>}
        {description && (
          <p className="text-xs text-muted-foreground">
            {description}
          </p>
        )}
      </div>

      {/* Close button */}
      <button
        onClick={onClose}
        className="absolute right-2 top-2 rounded-lg p-1.5 text-muted-foreground transition-all hover:text-foreground hover:bg-muted/50 focus:outline-none"
      >
        <X className="h-4 w-4" />
      </button>
    </div>
  );
}

export function Toaster() {
  const { toasts, dismiss } = useToast();

  return (
    <div className="fixed top-0 right-0 z-[100] flex flex-col gap-2 p-3 sm:p-4 pointer-events-none max-w-[calc(100vw-1rem)] sm:max-w-none">
      {toasts.map(({ id, title, description, variant, isFlying }) => (
        <ToastItem
          key={id}
          id={id}
          title={title}
          description={description}
          variant={variant as "default" | "destructive" | "success"}
          isFlying={isFlying}
          onClose={() => dismiss(id)}
        />
      ))}
    </div>
  );
}
