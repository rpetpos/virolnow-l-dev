/**
 * @fileoverview Scaling Commands Sheet
 * 
 * Displays copy-to-clipboard gcloud commands for infrastructure scaling.
 * Part of the Phase 2 Enterprise Monitoring system.
 */

import { useState } from "react";
import { Copy, Check, Terminal, AlertTriangle, RotateCcw, ExternalLink } from "lucide-react";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Separator } from "@/components/ui/separator";
import { cn } from "@/lib/utils";

export interface ScalingCommand {
  id: string;
  category: "warm" | "scale" | "quota" | "emergency";
  title: string;
  description: string;
  command: string;
  rollbackCommand?: string;
  warning?: string;
  externalLink?: string;
}

interface ScalingCommandsSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  commands: ScalingCommand[];
  projectId?: string;
}

function CommandBlock({ 
  command, 
  label,
  variant = "default" 
}: { 
  command: string; 
  label?: string;
  variant?: "default" | "rollback";
}) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(command);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch (err) {
      console.error("Failed to copy:", err);
    }
  };

  return (
    <div className="space-y-1.5">
      {label && (
        <div className={cn(
          "text-[10px] font-medium uppercase tracking-wide flex items-center gap-1.5",
          variant === "rollback" ? "text-muted-foreground" : "text-primary"
        )}>
          {variant === "rollback" && <RotateCcw className="h-3 w-3" />}
          {label}
        </div>
      )}
      <div className="relative group">
        <pre className={cn(
          "p-3 rounded-lg text-xs font-mono overflow-x-auto whitespace-pre-wrap break-all",
          variant === "rollback" 
            ? "bg-muted/30 text-muted-foreground" 
            : "bg-muted/50 text-foreground"
        )}>
          {command}
        </pre>
        <Button
          variant="ghost"
          size="icon"
          className={cn(
            "absolute top-1.5 right-1.5 h-7 w-7 opacity-0 group-hover:opacity-100 transition-opacity",
            copied && "opacity-100"
          )}
          onClick={handleCopy}
        >
          {copied ? (
            <Check className="h-3.5 w-3.5 text-green-500" />
          ) : (
            <Copy className="h-3.5 w-3.5" />
          )}
        </Button>
      </div>
    </div>
  );
}

export function ScalingCommandsSheet({
  open,
  onOpenChange,
  commands,
  projectId,
}: ScalingCommandsSheetProps) {
  const categorizedCommands = {
    warm: commands.filter((c) => c.category === "warm"),
    scale: commands.filter((c) => c.category === "scale"),
    quota: commands.filter((c) => c.category === "quota"),
    emergency: commands.filter((c) => c.category === "emergency"),
  };

  const categoryLabels = {
    warm: { label: "Warm Instances", icon: Terminal, description: "Temporary capacity boost" },
    scale: { label: "Scale Adjustments", icon: Terminal, description: "Modify max instances" },
    quota: { label: "Quota Increases", icon: ExternalLink, description: "Request higher limits" },
    emergency: { label: "Emergency Procedures", icon: AlertTriangle, description: "Use with caution" },
  };

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="w-full sm:max-w-lg">
        <SheetHeader>
          <SheetTitle className="flex items-center gap-2">
            <Terminal className="h-5 w-5" />
            Scaling Commands
          </SheetTitle>
          <SheetDescription>
            Copy-paste gcloud commands for infrastructure scaling.
            {projectId && (
              <span className="block mt-1 font-mono text-xs text-primary">
                Project: {projectId}
              </span>
            )}
          </SheetDescription>
        </SheetHeader>

        <ScrollArea className="h-[calc(100vh-180px)] mt-4 pr-4">
          <div className="space-y-6">
            {(Object.entries(categorizedCommands) as [keyof typeof categoryLabels, ScalingCommand[]][]).map(
              ([category, cmds]) => {
                if (cmds.length === 0) return null;
                
                const { label, icon: Icon, description } = categoryLabels[category];
                const isEmergency = category === "emergency";

                return (
                  <div key={category}>
                    <div className="flex items-center gap-2 mb-3">
                      <Icon className={cn(
                        "h-4 w-4",
                        isEmergency ? "text-destructive" : "text-primary"
                      )} />
                      <div>
                        <h3 className={cn(
                          "font-semibold text-sm",
                          isEmergency && "text-destructive"
                        )}>
                          {label}
                        </h3>
                        <p className="text-xs text-muted-foreground">{description}</p>
                      </div>
                    </div>

                    <div className="space-y-4">
                      {cmds.map((cmd) => (
                        <div
                          key={cmd.id}
                          className={cn(
                            "p-3 rounded-xl border",
                            isEmergency 
                              ? "border-destructive/30 bg-destructive/5" 
                              : "border-border/50 bg-card/50"
                          )}
                        >
                          <div className="flex items-start justify-between gap-2 mb-2">
                            <div>
                              <h4 className="font-medium text-sm">{cmd.title}</h4>
                              <p className="text-xs text-muted-foreground mt-0.5">
                                {cmd.description}
                              </p>
                            </div>
                            {isEmergency && (
                              <Badge variant="destructive" className="text-[9px] shrink-0">
                                Caution
                              </Badge>
                            )}
                          </div>

                          {cmd.warning && (
                            <div className="flex items-start gap-2 p-2 mb-3 rounded-lg bg-yellow-500/10 text-yellow-600 dark:text-yellow-500 text-xs">
                              <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                              {cmd.warning}
                            </div>
                          )}

                          <CommandBlock command={cmd.command} label="Execute" />

                          {cmd.rollbackCommand && (
                            <div className="mt-3">
                              <CommandBlock
                                command={cmd.rollbackCommand}
                                label="Rollback"
                                variant="rollback"
                              />
                            </div>
                          )}

                          {cmd.externalLink && (
                            <a
                              href={cmd.externalLink}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="mt-3 flex items-center gap-1.5 text-xs text-primary hover:underline"
                            >
                              <ExternalLink className="h-3 w-3" />
                              Open in Cloud Console
                            </a>
                          )}
                        </div>
                      ))}
                    </div>

                    <Separator className="mt-6" />
                  </div>
                );
              }
            )}

            {commands.length === 0 && (
              <div className="py-8 text-center text-muted-foreground">
                <Terminal className="h-8 w-8 mx-auto mb-3 opacity-50" />
                <p className="text-sm">No scaling commands needed</p>
                <p className="text-xs mt-1">System is operating within normal parameters</p>
              </div>
            )}
          </div>
        </ScrollArea>
      </SheetContent>
    </Sheet>
  );
}
