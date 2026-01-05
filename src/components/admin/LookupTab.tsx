/**
 * @fileoverview LookupTab Component
 * 
 * Admin lookup tab for searching users by email or projects by ID.
 * Displays full job history with clips, renders, and their statuses.
 */

import { useState, useCallback } from "react";
import { Search, User, FolderOpen, Film, Video, Briefcase, Copy, ExternalLink, ChevronDown, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { useAdminApi } from "@/hooks/useAdminApi";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { formatDistanceToNow } from "date-fns";

// Types
interface UserResult {
  id: string;
  email: string;
  created_at: string;
  last_sign_in_at: string | null;
}

interface ProjectSummary {
  id: string;
  name: string;
  created_at: string;
  updated_at: string;
  clips: { total: number; by_status: Record<string, number> };
  renders: { total: number; by_status: Record<string, number> };
  jobs: { total: number; by_status: Record<string, number> };
}

interface ClipDetail {
  id: string;
  original_filename: string;
  status: string;
  created_at: string;
  error_message: string | null;
  processing_attempt: number | null;
  file_size_bytes: number | null;
}

interface RenderDetail {
  id: string;
  edit_plan_id: string;
  status: string;
  render_engine: string;
  created_at: string;
  error_message: string | null;
  rendered_url: string | null;
  variant_label: string | null;
}

interface JobDetail {
  id: string;
  type: string;
  status: string;
  created_at: string;
  error: string | null;
}

interface ProjectDetail {
  id: string;
  name: string;
  created_at: string;
  updated_at: string;
}

interface UserLookupResult {
  user: UserResult | null;
  projects: ProjectSummary[];
}

interface ProjectLookupResult {
  project: ProjectDetail | null;
  user: { id: string; email: string | null } | null;
  clips: ClipDetail[];
  renders: RenderDetail[];
  jobs: JobDetail[];
}

// Status color mapping
function getStatusColor(status: string): string {
  const normalized = status.toLowerCase();
  if (["ready", "analyzed", "completed", "complete"].includes(normalized)) {
    return "bg-emerald-500/15 text-emerald-600 border-emerald-500/30";
  }
  if (["pending", "uploading", "analyzing", "rendering", "processing", "claimed", "queued", "uploaded"].includes(normalized)) {
    return "bg-amber-500/15 text-amber-600 border-amber-500/30";
  }
  if (["failed", "error", "cancelled"].includes(normalized)) {
    return "bg-destructive/15 text-destructive border-destructive/30";
  }
  return "bg-muted text-muted-foreground border-border";
}

// Detect search type
function detectSearchType(query: string): "email" | "uuid" | "invalid" {
  if (query.includes("@")) return "email";
  const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (uuidPattern.test(query)) return "uuid";
  return "invalid";
}

// Copy to clipboard helper
function copyToClipboard(text: string, label: string) {
  navigator.clipboard.writeText(text);
  toast.success(`${label} copied`);
}

// Format file size
function formatBytes(bytes: number | null): string {
  if (!bytes) return "—";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

// Truncate UUID for display
function truncateId(id: string): string {
  return `${id.slice(0, 8)}…`;
}

export function LookupTab() {
  const { call, loading } = useAdminApi();
  const [searchQuery, setSearchQuery] = useState("");
  const [searchType, setSearchType] = useState<"email" | "uuid" | null>(null);
  const [userResult, setUserResult] = useState<UserLookupResult | null>(null);
  const [projectResult, setProjectResult] = useState<ProjectLookupResult | null>(null);
  const [searched, setSearched] = useState(false);
  const [expandedProjects, setExpandedProjects] = useState<Set<string>>(new Set());

  const handleSearch = useCallback(async () => {
    const query = searchQuery.trim();
    if (!query) {
      toast.error("Enter an email or project ID");
      return;
    }

    const type = detectSearchType(query);
    if (type === "invalid") {
      toast.error("Enter a valid email or UUID");
      return;
    }

    setSearchType(type);
    setUserResult(null);
    setProjectResult(null);
    setSearched(true);

    if (type === "email") {
      const response = await call<UserLookupResult>("lookup_user", { email: query });
      if (response.error) {
        toast.error(response.error);
        return;
      }
      setUserResult(response.data);
    } else {
      const response = await call<ProjectLookupResult>("lookup_project", { project_id: query });
      if (response.error) {
        toast.error(response.error);
        return;
      }
      setProjectResult(response.data);
    }
  }, [searchQuery, call]);

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter") {
      handleSearch();
    }
  };

  const toggleProject = (projectId: string) => {
    setExpandedProjects((prev) => {
      const next = new Set(prev);
      if (next.has(projectId)) {
        next.delete(projectId);
      } else {
        next.add(projectId);
      }
      return next;
    });
  };

  const drillIntoProject = async (projectId: string) => {
    setSearchQuery(projectId);
    setSearchType("uuid");
    setUserResult(null);
    setProjectResult(null);
    setSearched(true);

    const response = await call<ProjectLookupResult>("lookup_project", { project_id: projectId });
    if (response.error) {
      toast.error(response.error);
      return;
    }
    setProjectResult(response.data);
  };

  return (
    <div className="space-y-6">
      {/* Search Bar */}
      <Card className="border-border/50 bg-card/50 backdrop-blur-sm">
        <CardContent className="pt-6">
          <div className="flex gap-3">
            <div className="relative flex-1">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <Input
                placeholder="Search by email or project ID..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                onKeyDown={handleKeyDown}
                className="pl-10 h-11"
              />
            </div>
            <Button onClick={handleSearch} disabled={loading} className="h-11 px-6">
              {loading ? "Searching..." : "Search"}
            </Button>
          </div>
          <p className="text-xs text-muted-foreground mt-2">
            Enter a user email (e.g. user@example.com) or a project UUID
          </p>
        </CardContent>
      </Card>

      {/* Loading State */}
      {loading && (
        <div className="space-y-4">
          <Skeleton className="h-32 w-full" />
          <Skeleton className="h-48 w-full" />
        </div>
      )}

      {/* No Results */}
      {searched && !loading && !userResult?.user && !projectResult?.project && (
        <Card className="border-border/50 bg-card/50">
          <CardContent className="py-12 text-center">
            <Search className="h-12 w-12 text-muted-foreground/50 mx-auto mb-4" />
            <p className="text-muted-foreground">No results found for "{searchQuery}"</p>
          </CardContent>
        </Card>
      )}

      {/* User Lookup Results */}
      {userResult?.user && (
        <div className="space-y-4 animate-fade-in">
          {/* User Card */}
          <Card className="border-border/50 bg-card/50 backdrop-blur-sm">
            <CardHeader className="pb-3">
              <div className="flex items-center gap-3">
                <div className="h-10 w-10 rounded-full bg-primary/10 flex items-center justify-center">
                  <User className="h-5 w-5 text-primary" />
                </div>
                <div className="flex-1 min-w-0">
                  <CardTitle className="text-lg truncate">{userResult.user.email}</CardTitle>
                  <div className="flex items-center gap-2 text-xs text-muted-foreground">
                    <span className="font-mono">{truncateId(userResult.user.id)}</span>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-5 w-5"
                      onClick={() => copyToClipboard(userResult.user!.id, "User ID")}
                    >
                      <Copy className="h-3 w-3" />
                    </Button>
                  </div>
                </div>
              </div>
            </CardHeader>
            <CardContent className="pt-0">
              <div className="grid grid-cols-2 gap-4 text-sm">
                <div>
                  <span className="text-muted-foreground">Joined</span>
                  <p className="font-medium">
                    {formatDistanceToNow(new Date(userResult.user.created_at), { addSuffix: true })}
                  </p>
                </div>
                <div>
                  <span className="text-muted-foreground">Last Sign In</span>
                  <p className="font-medium">
                    {userResult.user.last_sign_in_at
                      ? formatDistanceToNow(new Date(userResult.user.last_sign_in_at), { addSuffix: true })
                      : "Never"}
                  </p>
                </div>
              </div>
            </CardContent>
          </Card>

          {/* Projects List */}
          <div className="space-y-3">
            <h3 className="text-sm font-medium text-muted-foreground">
              {userResult.projects.length} Project{userResult.projects.length !== 1 ? "s" : ""}
            </h3>
            
            {userResult.projects.map((project) => (
              <Card key={project.id} className="border-border/50 bg-card/50 backdrop-blur-sm">
                <CardHeader className="pb-2">
                  <div className="flex items-center gap-3">
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-6 w-6 shrink-0"
                      onClick={() => toggleProject(project.id)}
                    >
                      {expandedProjects.has(project.id) ? (
                        <ChevronDown className="h-4 w-4" />
                      ) : (
                        <ChevronRight className="h-4 w-4" />
                      )}
                    </Button>
                    <FolderOpen className="h-4 w-4 text-muted-foreground shrink-0" />
                    <div className="flex-1 min-w-0">
                      <CardTitle className="text-base truncate">{project.name}</CardTitle>
                      <p className="text-xs text-muted-foreground">
                        Created {formatDistanceToNow(new Date(project.created_at), { addSuffix: true })}
                      </p>
                    </div>
                    <Button
                      variant="outline"
                      size="sm"
                      className="shrink-0"
                      onClick={() => drillIntoProject(project.id)}
                    >
                      <ExternalLink className="h-3 w-3 mr-1" />
                      Details
                    </Button>
                  </div>
                </CardHeader>
                
                {expandedProjects.has(project.id) && (
                  <CardContent className="pt-2 border-t border-border/50">
                    <div className="grid grid-cols-3 gap-4 text-sm">
                      <div>
                        <div className="flex items-center gap-1 text-muted-foreground mb-1">
                          <Film className="h-3 w-3" />
                          <span>Clips ({project.clips.total})</span>
                        </div>
                        <div className="flex flex-wrap gap-1">
                          {Object.entries(project.clips.by_status).map(([status, count]) => (
                            <Badge key={status} variant="outline" className={cn("text-xs", getStatusColor(status))}>
                              {status}: {count}
                            </Badge>
                          ))}
                          {project.clips.total === 0 && (
                            <span className="text-xs text-muted-foreground">None</span>
                          )}
                        </div>
                      </div>
                      <div>
                        <div className="flex items-center gap-1 text-muted-foreground mb-1">
                          <Video className="h-3 w-3" />
                          <span>Renders ({project.renders.total})</span>
                        </div>
                        <div className="flex flex-wrap gap-1">
                          {Object.entries(project.renders.by_status).map(([status, count]) => (
                            <Badge key={status} variant="outline" className={cn("text-xs", getStatusColor(status))}>
                              {status}: {count}
                            </Badge>
                          ))}
                          {project.renders.total === 0 && (
                            <span className="text-xs text-muted-foreground">None</span>
                          )}
                        </div>
                      </div>
                      <div>
                        <div className="flex items-center gap-1 text-muted-foreground mb-1">
                          <Briefcase className="h-3 w-3" />
                          <span>Jobs ({project.jobs.total})</span>
                        </div>
                        <div className="flex flex-wrap gap-1">
                          {Object.entries(project.jobs.by_status).map(([status, count]) => (
                            <Badge key={status} variant="outline" className={cn("text-xs", getStatusColor(status))}>
                              {status}: {count}
                            </Badge>
                          ))}
                          {project.jobs.total === 0 && (
                            <span className="text-xs text-muted-foreground">None</span>
                          )}
                        </div>
                      </div>
                    </div>
                  </CardContent>
                )}
              </Card>
            ))}
          </div>
        </div>
      )}

      {/* Project Lookup Results */}
      {projectResult?.project && (
        <div className="space-y-4 animate-fade-in">
          {/* Project Header */}
          <Card className="border-border/50 bg-card/50 backdrop-blur-sm">
            <CardHeader className="pb-3">
              <div className="flex items-center gap-3">
                <div className="h-10 w-10 rounded-full bg-primary/10 flex items-center justify-center">
                  <FolderOpen className="h-5 w-5 text-primary" />
                </div>
                <div className="flex-1 min-w-0">
                  <CardTitle className="text-lg truncate">{projectResult.project.name}</CardTitle>
                  <div className="flex items-center gap-2 text-xs text-muted-foreground">
                    <span className="font-mono">{truncateId(projectResult.project.id)}</span>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-5 w-5"
                      onClick={() => copyToClipboard(projectResult.project!.id, "Project ID")}
                    >
                      <Copy className="h-3 w-3" />
                    </Button>
                  </div>
                </div>
              </div>
            </CardHeader>
            <CardContent className="pt-0">
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-4 text-sm">
                <div>
                  <span className="text-muted-foreground">Owner</span>
                  <p className="font-medium truncate">{projectResult.user?.email || "Unknown"}</p>
                </div>
                <div>
                  <span className="text-muted-foreground">Created</span>
                  <p className="font-medium">
                    {formatDistanceToNow(new Date(projectResult.project.created_at), { addSuffix: true })}
                  </p>
                </div>
                <div>
                  <span className="text-muted-foreground">Updated</span>
                  <p className="font-medium">
                    {formatDistanceToNow(new Date(projectResult.project.updated_at), { addSuffix: true })}
                  </p>
                </div>
              </div>
            </CardContent>
          </Card>

          {/* Clips Section */}
          <Card className="border-border/50 bg-card/50 backdrop-blur-sm">
            <CardHeader className="pb-2">
              <CardTitle className="text-base flex items-center gap-2">
                <Film className="h-4 w-4" />
                Clips ({projectResult.clips.length})
              </CardTitle>
            </CardHeader>
            <CardContent className="pt-0">
              {projectResult.clips.length === 0 ? (
                <p className="text-sm text-muted-foreground py-4 text-center">No clips</p>
              ) : (
                <div className="space-y-2">
                  {projectResult.clips.map((clip) => (
                    <div
                      key={clip.id}
                      className="flex items-center gap-3 p-3 rounded-lg bg-muted/30 border border-border/30"
                    >
                      <div className="flex-1 min-w-0">
                        <p className="font-medium text-sm truncate">{clip.original_filename}</p>
                        <div className="flex items-center gap-2 text-xs text-muted-foreground">
                          <span className="font-mono">{truncateId(clip.id)}</span>
                          <span>•</span>
                          <span>{formatBytes(clip.file_size_bytes)}</span>
                          <span>•</span>
                          <span>{formatDistanceToNow(new Date(clip.created_at), { addSuffix: true })}</span>
                        </div>
                        {clip.error_message && (
                          <p className="text-xs text-destructive mt-1 truncate">{clip.error_message}</p>
                        )}
                      </div>
                      <Badge variant="outline" className={cn("shrink-0", getStatusColor(clip.status))}>
                        {clip.status}
                      </Badge>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-7 w-7 shrink-0"
                        onClick={() => copyToClipboard(clip.id, "Clip ID")}
                      >
                        <Copy className="h-3 w-3" />
                      </Button>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>

          {/* Renders Section */}
          <Card className="border-border/50 bg-card/50 backdrop-blur-sm">
            <CardHeader className="pb-2">
              <CardTitle className="text-base flex items-center gap-2">
                <Video className="h-4 w-4" />
                Renders ({projectResult.renders.length})
              </CardTitle>
            </CardHeader>
            <CardContent className="pt-0">
              {projectResult.renders.length === 0 ? (
                <p className="text-sm text-muted-foreground py-4 text-center">No renders</p>
              ) : (
                <div className="space-y-2">
                  {projectResult.renders.map((render) => (
                    <div
                      key={render.id}
                      className="flex items-center gap-3 p-3 rounded-lg bg-muted/30 border border-border/30"
                    >
                      <div className="flex-1 min-w-0">
                        <p className="font-medium text-sm">
                          {render.variant_label || "Render"}
                          <span className="text-muted-foreground font-normal ml-2">
                            via {render.render_engine}
                          </span>
                        </p>
                        <div className="flex items-center gap-2 text-xs text-muted-foreground">
                          <span className="font-mono">{truncateId(render.id)}</span>
                          <span>•</span>
                          <span>{formatDistanceToNow(new Date(render.created_at), { addSuffix: true })}</span>
                        </div>
                        {render.error_message && (
                          <p className="text-xs text-destructive mt-1 truncate">{render.error_message}</p>
                        )}
                      </div>
                      <Badge variant="outline" className={cn("shrink-0", getStatusColor(render.status))}>
                        {render.status}
                      </Badge>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-7 w-7 shrink-0"
                        onClick={() => copyToClipboard(render.id, "Render ID")}
                      >
                        <Copy className="h-3 w-3" />
                      </Button>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>

          {/* Jobs Section */}
          <Card className="border-border/50 bg-card/50 backdrop-blur-sm">
            <CardHeader className="pb-2">
              <CardTitle className="text-base flex items-center gap-2">
                <Briefcase className="h-4 w-4" />
                Jobs ({projectResult.jobs.length})
              </CardTitle>
            </CardHeader>
            <CardContent className="pt-0">
              {projectResult.jobs.length === 0 ? (
                <p className="text-sm text-muted-foreground py-4 text-center">No jobs</p>
              ) : (
                <div className="space-y-2">
                  {projectResult.jobs.map((job) => (
                    <div
                      key={job.id}
                      className="flex items-center gap-3 p-3 rounded-lg bg-muted/30 border border-border/30"
                    >
                      <div className="flex-1 min-w-0">
                        <p className="font-medium text-sm capitalize">{job.type}</p>
                        <div className="flex items-center gap-2 text-xs text-muted-foreground">
                          <span className="font-mono">{truncateId(job.id)}</span>
                          <span>•</span>
                          <span>{formatDistanceToNow(new Date(job.created_at), { addSuffix: true })}</span>
                        </div>
                        {job.error && (
                          <p className="text-xs text-destructive mt-1 truncate">{job.error}</p>
                        )}
                      </div>
                      <Badge variant="outline" className={cn("shrink-0", getStatusColor(job.status))}>
                        {job.status}
                      </Badge>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-7 w-7 shrink-0"
                        onClick={() => copyToClipboard(job.id, "Job ID")}
                      >
                        <Copy className="h-3 w-3" />
                      </Button>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        </div>
      )}
    </div>
  );
}
