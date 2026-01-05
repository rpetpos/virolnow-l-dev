import { useEffect, useRef, useState } from "react";
import { Bell, Trash2, X, CheckCircle2, AlertCircle, Info, ChevronDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import {
  useNotificationHistory,
  type NotificationHistoryItem,
} from "@/hooks/use-notification-history";
import { cn } from "@/lib/utils";
import { formatDistanceToNow } from "date-fns";

function NotificationIcon({ variant }: { variant?: string }) {
  switch (variant) {
    case "destructive":
      return <AlertCircle className="h-4 w-4 text-destructive flex-shrink-0" />;
    case "success":
      return <CheckCircle2 className="h-4 w-4 text-emerald-500 flex-shrink-0" />;
    default:
      return <Info className="h-4 w-4 text-primary flex-shrink-0" />;
  }
}

function NotificationItem({
  notification,
  onRemove,
  onMarkSeen,
}: {
  notification: NotificationHistoryItem;
  onRemove: () => void;
  onMarkSeen?: () => void;
}) {
  const handleClick = () => {
    if (!notification.isSeen && onMarkSeen) {
      onMarkSeen();
    }
  };

  return (
    <div
      onClick={handleClick}
      className={cn(
        "group relative flex gap-3 p-3 rounded-lg transition-colors hover:bg-muted/50 cursor-pointer",
        "border-b border-border/30 last:border-b-0",
        !notification.isSeen && notification.isImportant && "bg-primary/5"
      )}
    >
      <NotificationIcon variant={notification.variant} />
      <div className="flex-1 min-w-0 space-y-0.5">
        {notification.title && (
          <p className={cn(
            "text-sm leading-tight",
            !notification.isSeen && notification.isImportant ? "font-semibold text-foreground" : "font-medium text-foreground"
          )}>
            {notification.title}
          </p>
        )}
        {notification.description && (
          <p className="text-xs text-muted-foreground leading-snug line-clamp-2">
            {notification.description}
          </p>
        )}
        <p className="text-[10px] text-muted-foreground/70">
          {formatDistanceToNow(notification.timestamp, { addSuffix: true })}
        </p>
      </div>
      {!notification.isSeen && notification.isImportant && (
        <div className="absolute top-3 right-8 h-2 w-2 rounded-full bg-primary" />
      )}
      <Button
        variant="ghost"
        size="icon"
        className="h-5 w-5 opacity-0 group-hover:opacity-100 transition-opacity absolute top-2 right-2"
        onClick={(e) => {
          e.stopPropagation();
          onRemove();
        }}
      >
        <X className="h-3 w-3" />
      </Button>
    </div>
  );
}

export function NotificationCenter() {
  const {
    importantNotifications,
    regularNotifications,
    unseenImportantCount,
    clearHistory,
    clearRegularNotifications,
    removeNotification,
    markAsSeen,
    markAllImportantAsSeen,
  } = useNotificationHistory();
  
  const [isPulsing, setIsPulsing] = useState(false);
  const [isWiggling, setIsWiggling] = useState(false);
  const [regularOpen, setRegularOpen] = useState(false);
  const prevCountRef = useRef(unseenImportantCount);

  // Pulse the bell when new important notifications arrive
  useEffect(() => {
    if (unseenImportantCount > prevCountRef.current) {
      setIsPulsing(true);
      const timer = setTimeout(() => setIsPulsing(false), 600);
      return () => clearTimeout(timer);
    }
    prevCountRef.current = unseenImportantCount;
  }, [unseenImportantCount]);

  // Wiggle the bell when a toast arrives
  useEffect(() => {
    let wiggleTimer: ReturnType<typeof setTimeout>;
    
    const handleToastArrival = () => {
      setIsWiggling(true);
      wiggleTimer = setTimeout(() => setIsWiggling(false), 500);
    };
    
    window.addEventListener("toast-arrived-at-bell", handleToastArrival);
    return () => {
      window.removeEventListener("toast-arrived-at-bell", handleToastArrival);
      clearTimeout(wiggleTimer);
    };
  }, []);

  const hasAnyNotifications = importantNotifications.length > 0 || regularNotifications.length > 0;

  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          id="notification-bell-icon"
          variant="ghost"
          size="icon"
          className={cn(
            "h-8 w-8 sm:h-9 sm:w-9 text-muted-foreground hover:text-primary hover:bg-primary/10 transition-all relative notification-center-icon",
            isPulsing && "animate-[bell-pulse_0.4s_ease-out]"
          )}
        >
          <Bell 
            className={cn(
              "h-4 w-4 sm:h-[18px] sm:w-[18px] transition-transform", 
              (isPulsing || isWiggling) && "animate-[wiggle_0.4s_ease-in-out]"
            )} 
            style={{ willChange: (isPulsing || isWiggling) ? "transform" : "auto" }}
          />
          {unseenImportantCount > 0 && (
            <span className={cn(
              "absolute -top-0.5 -right-0.5 h-4 min-w-4 px-1 rounded-full bg-primary text-[10px] font-bold text-primary-foreground flex items-center justify-center transition-transform",
              isPulsing && "scale-125"
            )}>
              {unseenImportantCount > 99 ? "99+" : unseenImportantCount}
            </span>
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        className="w-[calc(100vw-1.5rem)] sm:w-80 max-w-80 p-0 bg-card/95 backdrop-blur-xl border-border/40 shadow-xl rounded-xl"
        sideOffset={8}
      >
        <div className="flex items-center justify-between px-4 py-3 border-b border-border/30">
          <h3 className="text-sm font-semibold text-foreground">
            Notifications
          </h3>
        </div>

        {!hasAnyNotifications ? (
          <div className="flex flex-col items-center justify-center py-8 px-4 text-center">
            <div className="h-10 w-10 rounded-full bg-muted/50 flex items-center justify-center mb-3">
              <Bell className="h-5 w-5 text-muted-foreground/50" />
            </div>
            <p className="text-sm text-muted-foreground">No notifications</p>
            <p className="text-xs text-muted-foreground/70 mt-1">
              Your notification history will appear here
            </p>
          </div>
        ) : (
          <ScrollArea className="h-[384px]" style={{ overscrollBehavior: 'contain' }}>
            {/* Important Notifications Section */}
            {importantNotifications.length > 0 && (
              <div className="border-b border-border/30">
                <div className="flex items-center justify-between px-4 py-2 bg-muted/30">
                  <span className="text-xs font-semibold text-foreground uppercase tracking-wide">
                    Important
                  </span>
                  {unseenImportantCount > 0 && (
                    <button
                      className="text-[10px] text-muted-foreground hover:text-foreground transition-colors"
                      onClick={markAllImportantAsSeen}
                    >
                      Mark all read
                    </button>
                  )}
                </div>
                <div className="p-1">
                  {importantNotifications.map((notification) => (
                    <NotificationItem
                      key={notification.id}
                      notification={notification}
                      onRemove={() => removeNotification(notification.id)}
                      onMarkSeen={() => markAsSeen(notification.id)}
                    />
                  ))}
                </div>
              </div>
            )}

            {/* Regular Notifications Section - Always shows preview */}
            {regularNotifications.length > 0 && (
              <div>
                <Collapsible open={regularOpen} onOpenChange={setRegularOpen}>
                  <div className="flex items-center justify-between px-4 py-2 bg-muted/20">
                    <span className="text-xs font-medium text-muted-foreground uppercase tracking-wide">
                      Activity ({regularNotifications.length})
                    </span>
                    {regularNotifications.length > 2 && (
                      <CollapsibleTrigger asChild>
                        <button className="text-xs text-muted-foreground hover:text-foreground transition-colors flex items-center gap-1">
                          {regularOpen ? "Show less" : "Show all"}
                          <ChevronDown className={cn(
                            "h-3 w-3 transition-transform",
                            regularOpen && "rotate-180"
                          )} />
                        </button>
                      </CollapsibleTrigger>
                    )}
                  </div>
                  
                  {/* Always show first 2 items as preview */}
                  <div className="p-1">
                    {regularNotifications.slice(0, 2).map((notification) => (
                      <NotificationItem
                        key={notification.id}
                        notification={notification}
                        onRemove={() => removeNotification(notification.id)}
                      />
                    ))}
                  </div>

                  {/* Show more items when expanded */}
                  {regularNotifications.length > 2 && (
                    <CollapsibleContent>
                      <div className="p-1 pt-0">
                        {regularNotifications.slice(2, 20).map((notification) => (
                          <NotificationItem
                            key={notification.id}
                            notification={notification}
                            onRemove={() => removeNotification(notification.id)}
                          />
                        ))}
                        {regularNotifications.length > 20 && (
                          <p className="text-xs text-muted-foreground text-center py-2">
                            +{regularNotifications.length - 20} more
                          </p>
                        )}
                      </div>
                    </CollapsibleContent>
                  )}
                </Collapsible>

                {/* Clear button at the very bottom, subtle */}
                <div className="border-t border-border/30 px-4 py-2 flex justify-center">
                  <button
                    className="text-[10px] text-muted-foreground/60 hover:text-destructive transition-colors"
                    onClick={clearHistory}
                  >
                    Clear all notifications
                  </button>
                </div>
              </div>
            )}

            {/* If only important notifications exist, still show clear button */}
            {regularNotifications.length === 0 && importantNotifications.length > 0 && (
              <div className="border-t border-border/30 px-4 py-2 flex justify-center">
                <button
                  className="text-[10px] text-muted-foreground/60 hover:text-destructive transition-colors"
                  onClick={clearHistory}
                >
                  Clear all notifications
                </button>
              </div>
            )}
          </ScrollArea>
        )}
      </PopoverContent>
    </Popover>
  );
}
