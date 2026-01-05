/**
 * @fileoverview Deployment Status Card
 * 
 * Displays the deployment status of all Cloud Run services (compositor, analyzer,
 * subtitle-renderer, dispatchers).
 * Shows version, git SHA, revision, and whether the expected version is deployed.
 * 
 * Enterprise-grade deployment verification for at-a-glance confirmation that
 * Cloud Build has completed and new versions are live.
 */

import { useState, useCallback, useEffect } from "react";
import { useAdminApi } from "@/hooks/useAdminApi";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { 
  RefreshCw, CheckCircle2, XCircle, AlertTriangle, 
  Server, Clock, ChevronDown, ChevronRight, ExternalLink
} from "lucide-react";
import { cn } from "@/lib/utils";
import { formatDistanceToNow } from "date-fns";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";

// ============================================================================
// TYPES
// ============================================================================

interface ServiceHealth {
  name: string;
  displayName: string;
  category: string;
  url: string | null;
  available: boolean;
  status?: string;
  version?: string;
  gitSha?: string;
  revision?: string;
  ffmpegPath?: string;
  ffmpegVersionLine?: string;
  expectedVersion: string | null;
  versionMatch: boolean | null;
  additionalInfo?: Record<string, unknown>;
  error?: string;
  responseTimeMs?: number;
  checkedAt: string;
}

interface DeploymentStatus {
  success: boolean;
  overall: {
    status: 'deployed' | 'version_mismatch' | 'degraded' | 'unavailable';
    allServicesAvailable: boolean;
    allCoreAvailable: boolean;
    allCoreVersionsMatch: boolean;
    serviceCount: number;
    availableCount: number;
    versionMismatchCount: number;
  };
  services: ServiceHealth[];
  expectedVersions: Record<string, string>;
  checkedAt: string;
  deploymentNote: string | null;
}

// ============================================================================
// COMPONENT
// ============================================================================

export function DeploymentStatusCard() {
  const { call, loading } = useAdminApi();
  const [data, setData] = useState<DeploymentStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [lastChecked, setLastChecked] = useState<Date | null>(null);
  const [detailsOpen, setDetailsOpen] = useState(false);

  const checkDeployments = useCallback(async () => {
    setError(null);
    const result = await call<DeploymentStatus>('check_deployments');
    if (result.error) {
      setError(result.error);
    } else if (result.data) {
      setData(result.data);
      setLastChecked(new Date());
    }
  }, [call]);

  // Auto-check on mount
  useEffect(() => {
    checkDeployments();
  }, [checkDeployments]);

  const getOverallStatusBadge = () => {
    if (!data) return null;
    
    const { status } = data.overall;
    switch (status) {
      case 'deployed':
        return (
          <Badge variant="default" className="bg-green-500/90 text-white text-[10px] px-1.5">
            All Deployed
          </Badge>
        );
      case 'version_mismatch':
        return (
          <Badge variant="default" className="bg-yellow-500/90 text-white text-[10px] px-1.5">
            Version Mismatch
          </Badge>
        );
      case 'degraded':
        return (
          <Badge variant="default" className="bg-orange-500/90 text-white text-[10px] px-1.5">
            Degraded
          </Badge>
        );
      case 'unavailable':
        return (
          <Badge variant="destructive" className="text-[10px] px-1.5">
            Unavailable
          </Badge>
        );
    }
  };

  const getServiceIcon = (service: ServiceHealth) => {
    if (!service.available) {
      return <XCircle className="h-3.5 w-3.5 text-destructive flex-shrink-0" />;
    }
    if (service.versionMatch === false) {
      return <AlertTriangle className="h-3.5 w-3.5 text-yellow-500 flex-shrink-0" />;
    }
    return <CheckCircle2 className="h-3.5 w-3.5 text-green-500 flex-shrink-0" />;
  };

  const getServiceBorderClass = (service: ServiceHealth) => {
    if (!service.available) {
      return "border-destructive/30 bg-destructive/5";
    }
    if (service.versionMatch === false) {
      return "border-yellow-500/30 bg-yellow-500/5";
    }
    if (service.versionMatch === true) {
      return "border-green-500/30 bg-green-500/5";
    }
    // For services without version tracking (versionMatch === null)
    return service.available 
      ? "border-muted bg-muted/30" 
      : "border-destructive/30 bg-destructive/5";
  };

  // Group services by category
  const coreServices = data?.services.filter(s => s.category === 'core') || [];
  const dispatcherServices = data?.services.filter(s => s.category === 'dispatcher') || [];
  const supportServices = data?.services.filter(s => s.category === 'support') || [];

  return (
    <Card>
      <CardHeader className="pb-2">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <CardTitle className="text-sm sm:text-base font-semibold flex items-center gap-2">
              <Server className="h-4 w-4 text-primary" />
              Deployment Status
            </CardTitle>
            {getOverallStatusBadge()}
          </div>
          <Button 
            variant="ghost" 
            size="sm" 
            onClick={checkDeployments}
            disabled={loading}
            className="h-7 w-7 p-0"
          >
            <RefreshCw className={cn("h-3.5 w-3.5", loading && "animate-spin")} />
          </Button>
        </div>
        <CardDescription className="text-xs">
          Cloud Run service versions and deployment verification
        </CardDescription>
      </CardHeader>
      
      <CardContent className="pt-0 space-y-3">
        {/* Error State */}
        {error && (
          <div className="text-xs text-destructive bg-destructive/10 p-2 rounded border border-destructive/20">
            {error}
          </div>
        )}

        {/* Empty State */}
        {!data && !error && !loading && (
          <div className="text-sm text-muted-foreground text-center py-4">
            Click refresh to check deployment status
          </div>
        )}

        {/* Loading State */}
        {loading && !data && (
          <div className="flex items-center justify-center py-6">
            <RefreshCw className="h-5 w-5 animate-spin text-muted-foreground" />
          </div>
        )}

        {/* Deployment Note (version mismatch warning) */}
        {data?.deploymentNote && (
          <div className="text-xs text-yellow-700 dark:text-yellow-400 bg-yellow-500/10 p-2 rounded border border-yellow-500/20 flex items-start gap-2">
            <AlertTriangle className="h-3.5 w-3.5 flex-shrink-0 mt-0.5" />
            <span>{data.deploymentNote}</span>
          </div>
        )}

        {/* Core Services (always visible) */}
        {data && coreServices.length > 0 && (
          <div className="space-y-2">
            <div className="text-[10px] uppercase tracking-wider text-muted-foreground font-medium">
              Core Services
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              {coreServices.map((service) => (
                <div 
                  key={service.name} 
                  className={cn(
                    "p-2.5 rounded-lg border transition-colors",
                    getServiceBorderClass(service)
                  )}
                >
                  <div className="flex items-center justify-between mb-1.5">
                    <div className="flex items-center gap-1.5 min-w-0">
                      {getServiceIcon(service)}
                      <span className="font-medium text-xs truncate">{service.displayName}</span>
                    </div>
                    {service.responseTimeMs !== undefined && (
                      <span className="text-[10px] text-muted-foreground flex items-center gap-0.5 flex-shrink-0">
                        <Clock className="h-2.5 w-2.5" />
                        {service.responseTimeMs}ms
                      </span>
                    )}
                  </div>

                  {service.available ? (
                    <div className="space-y-0.5 text-[10px]">
                      <div className="flex justify-between items-center">
                        <span className="text-muted-foreground">Version:</span>
                        <span className={cn(
                          "font-mono",
                          service.versionMatch === true && "text-green-600 dark:text-green-400",
                          service.versionMatch === false && "text-yellow-600 dark:text-yellow-400"
                        )}>
                          {service.version || 'unknown'}
                        </span>
                      </div>
                      {service.versionMatch === false && service.expectedVersion && (
                        <div className="flex justify-between items-center text-yellow-600 dark:text-yellow-400">
                          <span>Expected:</span>
                          <span className="font-mono">{service.expectedVersion}</span>
                        </div>
                      )}
                      <div className="flex justify-between items-center">
                        <span className="text-muted-foreground">SHA:</span>
                        <span className="font-mono">{service.gitSha?.substring(0, 7) || '—'}</span>
                      </div>
                    </div>
                  ) : (
                    <div className="text-[10px] text-destructive">
                      {service.error || 'Unavailable'}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Expandable: Dispatcher & Support Services */}
        {data && (dispatcherServices.length > 0 || supportServices.length > 0) && (
          <Collapsible open={detailsOpen} onOpenChange={setDetailsOpen}>
            <CollapsibleTrigger asChild>
              <Button 
                variant="ghost" 
                size="sm" 
                className="w-full justify-between h-7 text-xs text-muted-foreground hover:text-foreground"
              >
                <span>
                  {detailsOpen ? 'Hide' : 'Show'} Infrastructure Services 
                  ({dispatcherServices.length + supportServices.length})
                </span>
                {detailsOpen ? (
                  <ChevronDown className="h-3.5 w-3.5" />
                ) : (
                  <ChevronRight className="h-3.5 w-3.5" />
                )}
              </Button>
            </CollapsibleTrigger>
            <CollapsibleContent className="space-y-2 pt-2">
              {/* Dispatcher Services */}
              {dispatcherServices.length > 0 && (
                <div className="space-y-2">
                  <div className="text-[10px] uppercase tracking-wider text-muted-foreground font-medium">
                    Dispatchers
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {dispatcherServices.map((service) => (
                      <div 
                        key={service.name} 
                        className={cn(
                          "p-2 rounded-lg border transition-colors",
                          getServiceBorderClass(service)
                        )}
                      >
                        <div className="flex items-center justify-between">
                          <div className="flex items-center gap-1.5">
                            {getServiceIcon(service)}
                            <span className="font-medium text-xs">{service.displayName}</span>
                          </div>
                          {service.available && service.additionalInfo?.queue && (
                            <Badge variant="outline" className="text-[9px] h-4">
                              {String(service.additionalInfo.queue)}
                            </Badge>
                          )}
                        </div>
                        {!service.available && (
                          <div className="text-[10px] text-destructive mt-1">
                            {service.error || 'Unavailable'}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Support Services */}
              {supportServices.length > 0 && (
                <div className="space-y-2">
                  <div className="text-[10px] uppercase tracking-wider text-muted-foreground font-medium">
                    Support
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {supportServices.map((service) => (
                      <div 
                        key={service.name} 
                        className={cn(
                          "p-2 rounded-lg border transition-colors",
                          getServiceBorderClass(service)
                        )}
                      >
                        <div className="flex items-center gap-1.5">
                          {getServiceIcon(service)}
                          <span className="font-medium text-xs">{service.displayName}</span>
                        </div>
                        {!service.available && (
                          <div className="text-[10px] text-destructive mt-1">
                            {service.error || 'Unavailable'}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </CollapsibleContent>
          </Collapsible>
        )}

        {/* Summary Footer */}
        {data && (
          <div className="flex items-center justify-between pt-1 border-t text-[10px] text-muted-foreground">
            <span>
              {data.overall.availableCount}/{data.overall.serviceCount} services online
              {data.overall.versionMismatchCount > 0 && (
                <span className="text-yellow-600 dark:text-yellow-400 ml-1">
                  • {data.overall.versionMismatchCount} version mismatch
                </span>
              )}
            </span>
            {lastChecked && (
              <span className="flex items-center gap-1">
                <Clock className="h-2.5 w-2.5" />
                {formatDistanceToNow(lastChecked, { addSuffix: true })}
              </span>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
