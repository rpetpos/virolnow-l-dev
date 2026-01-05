import { ReactNode } from "react";

export interface TabItem {
  id: string;
  label: string;
  icon: ReactNode;
  disabled?: boolean;
}

interface TabNavProps {
  /** Array of tab items to display */
  tabs: TabItem[];
  /** Currently active tab ID */
  activeTab: string;
  /** Callback when a tab is selected */
  onTabChange: (tabId: string) => void;
  /** Sticky position offset (default: 57px for standard header) */
  topOffset?: string;
}

/**
 * Unified horizontal tab navigation component with consistent styling.
 * 
 * Features:
 * - Horizontal scrolling with hidden scrollbar
 * - Touch-optimized with 44px min-height targets
 * - Active state with primary color
 * - Disabled state support
 * - Consistent with design system
 */
export function TabNav({
  tabs,
  activeTab,
  onTabChange,
  topOffset = "57px",
}: TabNavProps) {
  return (
    <nav
      className="border-b border-border/40 bg-background/80 backdrop-blur-sm sticky z-30"
      style={{ top: topOffset }}
    >
      <div className="container-mobile">
        <div className="flex gap-1.5 py-2.5 overflow-x-auto scrollbar-hide -mx-4 px-4">
          {tabs.map((tab) => {
            const isActive = activeTab === tab.id;
            const isDisabled = tab.disabled === true;

            return (
              <button
                key={tab.id}
                onClick={() => !isDisabled && onTabChange(tab.id)}
                disabled={isDisabled}
                className={`
                  flex items-center gap-2 px-4 py-2.5 rounded-xl text-sm font-semibold transition-all duration-200
                  whitespace-nowrap flex-shrink-0 border min-h-[44px] touch-manipulation
                  ${isActive
                    ? "bg-primary text-primary-foreground border-primary shadow-sm"
                    : isDisabled
                      ? "bg-transparent text-muted-foreground/40 border-transparent cursor-not-allowed"
                      : "bg-transparent text-foreground/70 border-border/50 hover:bg-muted/50 hover:text-foreground hover:border-border active:scale-[0.98]"
                  }
                `}
              >
                <span className="flex-shrink-0">{tab.icon}</span>
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>
      </div>
    </nav>
  );
}
