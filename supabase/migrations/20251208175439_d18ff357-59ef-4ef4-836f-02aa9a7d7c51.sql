-- Add missing UPDATE/DELETE RLS policies for clip_analysis
CREATE POLICY "Users can update analysis for their clips"
ON public.clip_analysis
FOR UPDATE
USING (EXISTS (
  SELECT 1 FROM clips
  JOIN projects ON projects.id = clips.project_id
  WHERE clips.id = clip_analysis.clip_id AND projects.user_id = auth.uid()
));

CREATE POLICY "Users can delete analysis for their clips"
ON public.clip_analysis
FOR DELETE
USING (EXISTS (
  SELECT 1 FROM clips
  JOIN projects ON projects.id = clips.project_id
  WHERE clips.id = clip_analysis.clip_id AND projects.user_id = auth.uid()
));

-- Add missing UPDATE policy for edit_plans
CREATE POLICY "Users can update edit plans in their projects"
ON public.edit_plans
FOR UPDATE
USING (EXISTS (
  SELECT 1 FROM projects
  WHERE projects.id = edit_plans.project_id AND projects.user_id = auth.uid()
));

-- Add missing UPDATE/DELETE policies for jobs
CREATE POLICY "Users can update jobs in their projects"
ON public.jobs
FOR UPDATE
USING (EXISTS (
  SELECT 1 FROM projects
  WHERE projects.id = jobs.project_id AND projects.user_id = auth.uid()
));

CREATE POLICY "Users can delete jobs in their projects"
ON public.jobs
FOR DELETE
USING (EXISTS (
  SELECT 1 FROM projects
  WHERE projects.id = jobs.project_id AND projects.user_id = auth.uid()
));

-- Add missing DELETE policy for outputs
CREATE POLICY "Users can delete their own outputs"
ON public.outputs
FOR DELETE
USING (EXISTS (
  SELECT 1 FROM edit_plans
  JOIN projects ON projects.id = edit_plans.project_id
  WHERE edit_plans.id = outputs.edit_plan_id AND projects.user_id = auth.uid()
));

-- Performance indexes for millions of users
CREATE INDEX IF NOT EXISTS idx_projects_user_id ON public.projects(user_id);
CREATE INDEX IF NOT EXISTS idx_projects_created_at ON public.projects(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_clips_project_id ON public.clips(project_id);
CREATE INDEX IF NOT EXISTS idx_clips_status ON public.clips(status);
CREATE INDEX IF NOT EXISTS idx_clip_analysis_clip_id ON public.clip_analysis(clip_id);
CREATE INDEX IF NOT EXISTS idx_edit_plans_project_id ON public.edit_plans(project_id);
CREATE INDEX IF NOT EXISTS idx_jobs_project_id ON public.jobs(project_id);
CREATE INDEX IF NOT EXISTS idx_jobs_status ON public.jobs(status);
CREATE INDEX IF NOT EXISTS idx_jobs_type_status ON public.jobs(type, status);
CREATE INDEX IF NOT EXISTS idx_outputs_edit_plan_id ON public.outputs(edit_plan_id);
CREATE INDEX IF NOT EXISTS idx_outputs_status ON public.outputs(status);