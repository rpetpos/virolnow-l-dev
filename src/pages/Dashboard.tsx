/**
 * @fileoverview Dashboard Page Component
 * 
 * This is the main landing page for authenticated users in ViralNow.
 * It provides an overview of all projects and allows users to:
 * - View existing projects with their status and metadata
 * - Create new projects via a dialog form
 * - Delete projects with confirmation
 * - Navigate to individual project detail pages
 * - Sign out of the application
 * 
 * @module pages/Dashboard
 * @requires react - Core React hooks
 * @requires react-router-dom - For navigation
 * @requires @tanstack/react-query - For data fetching and caching
 * @requires @/hooks/useAuth - Authentication hook
 * @requires @/integrations/supabase/client - Supabase client
 * 
 * @security All database operations are protected by RLS policies
 * @security Only the authenticated user's projects are visible
 */

import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/hooks/useAuth';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger, DialogDescription, DialogFooter } from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { useToast } from '@/hooks/use-toast';
import { Plus, Folder, Loader2, LogOut, ChevronRight, Trash2, Settings, Shield } from 'lucide-react';
import { LoadingScreen } from '@/components/LoadingScreen';
import { useAdminRole } from '@/hooks/useAdminRole';
import { PageHeader } from '@/components/PageHeader';
import { getCachedBrief } from '@/components/settings/BriefCacheSettings';
import { toTitleCase } from '@/lib/utils';
import { createProjectSchema, LIMITS } from '@/lib/validation';

/**
 * Dashboard Page Component
 * 
 * Displays a grid of project cards and provides project management functionality.
 * Protected by ProtectedRoute wrapper - only accessible to authenticated users.
 * 
 * @component
 * @returns {JSX.Element} The dashboard page UI
 * 
 * @example
 * // Route: /dashboard
 * <Route path="/dashboard" element={<ProtectedRoute><Dashboard /></ProtectedRoute>} />
 */
export default function Dashboard() {
  // =============================================
  // AUTHENTICATION & NAVIGATION
  // =============================================
  
  /** Current authenticated user and sign out function from auth hook */
  const { user, signOut } = useAuth();
  
  /** Admin role check - determines if Admin button should be shown */
  const { canAccessAdminConsole } = useAdminRole();
  
  /** React Router navigation function */
  const navigate = useNavigate();
  
  /** Toast notification hook for user feedback */
  const { toast } = useToast();
  
  /** React Query client for cache invalidation */
  const queryClient = useQueryClient();
  
  // =============================================
  // LOCAL STATE
  // =============================================
  
  /** Name input for new project creation */
  const [newProjectName, setNewProjectName] = useState('');
  
  /** Controls visibility of create project dialog */
  const [dialogOpen, setDialogOpen] = useState(false);
  
  /** Controls visibility of delete confirmation dialog */
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  
  /** Project selected for deletion (id and name for display) */
  const [projectToDelete, setProjectToDelete] = useState<{ id: string; name: string } | null>(null);

  // =============================================
  // DATA FETCHING - PROJECTS LIST
  // =============================================
  
  /**
   * Fetches all projects belonging to the current user
   * Ordered by creation date (newest first)
   * Protected by RLS - only user's own projects are returned
   */
  const { data: projects, isLoading } = useQuery({
    queryKey: ['projects'],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('projects')
        .select('*')
        .order('created_at', { ascending: false });
      if (error) throw error;
      return data;
    },
  });

  // =============================================
  // MUTATIONS - CREATE PROJECT
  // =============================================
  
  /**
   * Creates a new project for the current user
   * On success: closes dialog, clears form, navigates to new project
   */
  const createProject = useMutation({
    mutationFn: async (name: string) => {
      // Get cached brief settings if available
      // getCachedBrief() already filters out null/undefined/invalid values
      const cachedBrief = getCachedBrief();
      
      // Build project data with required fields
      const projectData: {
        name: string;
        user_id: string;
        video_type?: string;
        target_platform?: string;
        target_duration_seconds?: number;
        tone?: string;
        call_to_action?: string;
        num_variants?: number;
      } = { 
        name: toTitleCase(name.trim()), 
        user_id: user!.id,
      };
      
      // Apply cached brief settings if available and valid
      if (cachedBrief) {
        if (cachedBrief.video_type) {
          projectData.video_type = cachedBrief.video_type;
        }
        if (cachedBrief.target_platform) {
          projectData.target_platform = cachedBrief.target_platform;
        }
        if (cachedBrief.target_duration_seconds) {
          projectData.target_duration_seconds = cachedBrief.target_duration_seconds;
        }
        if (cachedBrief.tone) {
          projectData.tone = cachedBrief.tone;
        }
        if (cachedBrief.call_to_action) {
          projectData.call_to_action = cachedBrief.call_to_action;
        }
        if (cachedBrief.num_variants) {
          projectData.num_variants = cachedBrief.num_variants;
        }
      }
      
      const { data, error } = await supabase
        .from('projects')
        .insert(projectData)
        .select()
        .single();
      if (error) throw error;
      return data;
    },
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ['projects'] });
      setDialogOpen(false);
      setNewProjectName('');
      toast({ title: 'Project created', description: `"${data.name}" is ready.` });
      navigate(`/project/${data.id}`);
    },
    onError: (error: Error) => {
      toast({ title: 'Error', description: error.message, variant: 'destructive' });
    },
  });

  // =============================================
  // MUTATIONS - DELETE PROJECT
  // =============================================
  
  /**
   * Deletes a project and all its associated data
   * First cancels all running jobs to avoid resource wastage (Cloud Run, Shotstack, TTS)
   * Then cascade deletes: clips, analyses, edit plans, outputs, jobs
   * Protected by RLS - only project owner can delete
   */
  const deleteProject = useMutation({
    mutationFn: async (projectId: string) => {
      // Step 1: Cancel all running/pending jobs to avoid wastage
      console.log('[Delete] Cancelling running jobs for project:', projectId);
      await supabase
        .from('jobs')
        .update({ status: 'cancelled', error: 'Project deleted' })
        .eq('project_id', projectId)
        .in('status', ['pending', 'running']);
      
      // Step 2: Mark any analyzing clips as cancelled
      await supabase
        .from('clips')
        .update({ status: 'cancelled' })
        .eq('project_id', projectId)
        .eq('status', 'analyzing');
      
      // Step 3: Mark any pending/rendering outputs as cancelled
      const { data: projectPlans } = await supabase
        .from('edit_plans')
        .select('id')
        .eq('project_id', projectId);
      
      if (projectPlans && projectPlans.length > 0) {
        const planIds = projectPlans.map(p => p.id);
        // CRITICAL: Set BOTH status AND cancelled_at for cancel-before-success enforcement
        await supabase
          .from('outputs')
          .update({ status: 'cancelled', cancelled_at: new Date().toISOString() })
          .in('edit_plan_id', planIds)
          .in('status', ['pending', 'rendering', 'queued']);
      }
      
      // Step 4: Delete the project (cascade deletes all related data)
      console.log('[Delete] Deleting project:', projectId);
      const { error } = await supabase
        .from('projects')
        .delete()
        .eq('id', projectId);
      if (error) throw error;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['projects'] });
      setDeleteDialogOpen(false);
      setProjectToDelete(null);
      toast({ title: 'Project deleted', description: 'All running processes cancelled.' });
    },
    onError: (error: Error) => {
      toast({ title: 'Error', description: error.message, variant: 'destructive' });
    },
  });

  // =============================================
  // EVENT HANDLERS
  // =============================================
  
  /**
   * Handles project creation form submission
   * Validates that project name is not empty
   * 
   * @param {React.FormEvent} e - Form submission event
   */
  const handleCreateProject = (e: React.FormEvent) => {
    e.preventDefault();
    
    // Validate project name with Zod schema
    const validation = createProjectSchema.safeParse({ name: newProjectName });
    if (!validation.success) {
      const firstError = validation.error.errors[0];
      toast({ title: 'Validation Error', description: firstError.message, variant: 'destructive' });
      return;
    }
    
    createProject.mutate(validation.data.name);
  };

  /**
   * Opens delete confirmation dialog for a specific project
   * Stops event propagation to prevent card click navigation
   * 
   * @param {React.MouseEvent} e - Click event
   * @param {Object} project - Project to delete (id and name)
   */
  const handleDeleteClick = (e: React.MouseEvent, project: { id: string; name: string }) => {
    e.stopPropagation();
    setProjectToDelete(project);
    setDeleteDialogOpen(true);
  };

  // =============================================
  // RENDER
  // =============================================
  
  return (
    <div className="min-h-dvh bg-background flex flex-col">
      {/* Header */}
      <PageHeader
        actions={
          <>
            <Button 
              variant="ghost" 
              size="icon" 
              onClick={() => navigate('/settings')}
              className="h-9 w-9 text-muted-foreground hover:text-foreground hover:bg-muted/50 transition-colors"
            >
              <Settings className="h-4 w-4" />
            </Button>
            {canAccessAdminConsole && (
              <Button 
                variant="ghost" 
                size="icon" 
                onClick={() => navigate('/admin')}
                className="h-9 w-9 text-muted-foreground hover:text-foreground hover:bg-muted/50 transition-colors"
              >
                <Shield className="h-4 w-4" />
              </Button>
            )}
            <Button 
              variant="ghost" 
              size="icon" 
              onClick={async () => {
                await signOut();
                navigate('/auth');
              }}
              className="h-9 w-9 text-muted-foreground hover:text-foreground hover:bg-muted/50 transition-colors"
            >
              <LogOut className="h-4 w-4" />
            </Button>
          </>
        }
      />

      {/* Main Content */}
      <main className="flex-1 container-mobile py-6 sm:py-8 relative overflow-hidden">
        {/* Decorative orb - top right */}
        <div className="absolute -top-32 -right-32 w-96 h-96 bg-gradient-to-br from-primary/15 to-accent-vibrant/10 rounded-full blur-3xl pointer-events-none" />
        {/* Title Section */}
        <div className="flex items-center justify-between gap-4 mb-8 sm:mb-10 animate-fade-in-up">
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-foreground">
            Projects
          </h1>
          
          {/* Create Project Dialog */}
          <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
            <DialogTrigger asChild>
              <Button 
                size="sm" 
                className="h-10 px-5 flex-shrink-0 font-semibold gradient-vibrant animate-gradient text-white shadow-glow hover:shadow-glow-lg hover:scale-[1.02] active:scale-[0.98] transition-all duration-200 btn-glow"
              >
                <Plus className="h-4 w-4 mr-1.5" />
                New Project
              </Button>
            </DialogTrigger>
            <DialogContent className="w-[calc(100%-2rem)] max-w-sm mx-auto rounded-2xl border-border/40 shadow-xl bg-card/95 backdrop-blur-xl">
              <DialogHeader className="pb-2">
                <DialogTitle className="text-xl font-bold">New Project</DialogTitle>
                <DialogDescription className="text-sm text-muted-foreground">
                  Enter a name for your project
                </DialogDescription>
              </DialogHeader>
              <form onSubmit={handleCreateProject} className="space-y-5 pt-1">
                <div className="space-y-2">
                  <Label htmlFor="project-name" className="text-sm font-medium text-foreground/80">Name</Label>
                  <Input
                    id="project-name"
                    placeholder="My Viral Video"
                    value={newProjectName}
                    onChange={(e) => setNewProjectName(e.target.value)}
                    required
                    maxLength={LIMITS.MAX_PROJECT_NAME_LENGTH}
                    className="h-12 bg-muted/30 border-border/40 focus:border-primary focus:ring-2 focus:ring-primary/20 rounded-xl transition-all"
                    autoFocus
                  />
                </div>
                <Button 
                  type="submit" 
                  className="w-full h-11 font-semibold gradient-vibrant animate-gradient text-white shadow-glow hover:shadow-glow-lg transition-all btn-glow" 
                  disabled={createProject.isPending}
                >
                  {createProject.isPending && <Loader2 className="h-4 w-4 animate-spin mr-2" />}
                  Create Project
                </Button>
              </form>
            </DialogContent>
          </Dialog>
        </div>

        {/* Projects List */}
        {isLoading ? (
          <LoadingScreen showLogo={false} fullPage={false} />
        ) : projects?.length === 0 ? (
          <div className="text-center py-20 animate-fade-in-up">
            {/* Minimalist icon with subtle float animation */}
            <div className="relative inline-flex items-center justify-center mb-8">
              {/* Soft ambient glow */}
              <div className="absolute h-24 w-24 rounded-2xl bg-primary/5 blur-2xl" />
              
              {/* Icon container with breathing animation */}
              <div className="relative h-14 w-14 rounded-xl bg-card flex items-center justify-center border border-border/50 animate-breathe">
                <Folder className="h-6 w-6 text-primary" />
              </div>
            </div>
            
            <h3 className="text-lg font-bold text-foreground mb-2">No projects yet</h3>
            <p className="text-sm text-muted-foreground mb-6 max-w-[280px] mx-auto">
              Create your first project to start making viral videos
            </p>
            <Button 
              onClick={() => setDialogOpen(true)}
              className="h-10 px-5 font-semibold gradient-vibrant animate-gradient text-white shadow-glow hover:shadow-glow-lg hover:scale-[1.02] active:scale-[0.98] transition-all btn-glow"
            >
              <Plus className="h-4 w-4 mr-1.5" />
              Create Project
            </Button>
          </div>
        ) : (
          <div className="space-y-2.5">
            {projects?.map((project, index) => {
              const createdDate = new Date(project.created_at);
              const formattedDate = createdDate.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
              
              const formatLabel = (str: string) => str.split('_').map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
              
              return (
                <div
                  key={project.id}
                  className="group relative bg-card rounded-xl border border-border/50 overflow-hidden cursor-pointer hover:border-primary/30 hover:shadow-card-hover transition-all duration-300 animate-fade-in-up"
                  style={{ animationDelay: `${index * 0.04}s` }}
                  onClick={() => navigate(`/project/${project.id}`)}
                >
                  {/* Left accent bar */}
                  <div className="absolute left-0 top-0 bottom-0 w-1 bg-gradient-to-b from-primary via-primary-light to-accent-vibrant opacity-0 group-hover:opacity-100 transition-opacity duration-300" />
                  
                  <div className="flex items-center gap-3.5 p-4 pl-4 group-hover:pl-5 transition-all duration-300">
                    {/* Icon */}
                    <div className="h-11 w-11 rounded-xl bg-primary-muted flex items-center justify-center flex-shrink-0 group-hover:bg-primary/15 transition-colors duration-300">
                      <Folder className="h-5 w-5 text-primary group-hover:scale-105 transition-transform duration-300" />
                    </div>
                    
                    {/* Content */}
                    <div className="flex-1 min-w-0">
                      <p className="text-[15px] font-semibold text-foreground truncate group-hover:text-primary transition-colors duration-200">{project.name}</p>
                      <div className="flex items-center gap-2 mt-1">
                        <span className="text-xs text-muted-foreground">{formattedDate}</span>
                        {project.target_platform && (
                          <>
                            <span className="text-muted-foreground/40">·</span>
                            <span className="text-xs text-muted-foreground/80 bg-muted/50 px-2 py-0.5 rounded-full">{formatLabel(project.target_platform)}</span>
                          </>
                        )}
                      </div>
                    </div>
                    
                    {/* Actions */}
                    <div className="flex items-center gap-1 flex-shrink-0">
                      <Button
                        variant="ghost"
                        size="icon"
                        onClick={(e) => handleDeleteClick(e, project)}
                        className="h-8 w-8 text-muted-foreground/40 hover:text-destructive hover:bg-destructive/10 opacity-100 sm:opacity-0 sm:group-hover:opacity-100 transition-all rounded-lg"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                      <ChevronRight className="h-4 w-4 text-muted-foreground/30 group-hover:text-primary group-hover:translate-x-0.5 transition-all duration-300" />
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </main>

      {/* Delete Confirmation Dialog */}
      <Dialog open={deleteDialogOpen} onOpenChange={setDeleteDialogOpen}>
        <DialogContent className="w-[calc(100%-2rem)] max-w-sm mx-auto rounded-xl border-border/60 shadow-lg">
          <DialogHeader className="pb-2">
            <DialogTitle className="text-lg font-semibold">Delete Project</DialogTitle>
            <DialogDescription className="text-sm text-muted-foreground">
              Delete "{projectToDelete?.name}"? This action cannot be undone.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="flex-col gap-2 pt-3">
            <Button
              variant="destructive"
              onClick={() => projectToDelete && deleteProject.mutate(projectToDelete.id)}
              disabled={deleteProject.isPending}
              className="w-full h-10 font-medium"
            >
              {deleteProject.isPending && <Loader2 className="h-4 w-4 animate-spin mr-2" />}
              Delete
            </Button>
            <Button
              variant="ghost"
              onClick={() => setDeleteDialogOpen(false)}
              className="w-full h-10 text-muted-foreground"
            >
              Cancel
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Bottom Safe Area for Mobile */}
      <div className="safe-bottom" />
    </div>
  );
}
