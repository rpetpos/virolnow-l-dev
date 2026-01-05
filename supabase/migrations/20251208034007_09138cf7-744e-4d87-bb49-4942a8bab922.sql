-- Create projects table
CREATE TABLE public.projects (
  id UUID NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  user_id UUID NOT NULL,
  name TEXT NOT NULL,
  video_type TEXT,
  target_platform TEXT,
  target_duration_seconds INTEGER,
  tone TEXT,
  call_to_action TEXT,
  num_variants INTEGER DEFAULT 1,
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
  updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now()
);

-- Create clips table
CREATE TABLE public.clips (
  id UUID NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  project_id UUID NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  original_filename TEXT NOT NULL,
  gcs_uri TEXT,
  status TEXT NOT NULL DEFAULT 'uploaded',
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now()
);

-- Create clip_analysis table
CREATE TABLE public.clip_analysis (
  id UUID NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  clip_id UUID NOT NULL REFERENCES public.clips(id) ON DELETE CASCADE,
  analysis_json JSONB,
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now()
);

-- Create edit_plans table
CREATE TABLE public.edit_plans (
  id UUID NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  project_id UUID NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  edit_plan_json JSONB,
  variant_label TEXT,
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now()
);

-- Create outputs table
CREATE TABLE public.outputs (
  id UUID NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  edit_plan_id UUID NOT NULL REFERENCES public.edit_plans(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'pending',
  rendered_url TEXT,
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now()
);

-- Create jobs table
CREATE TABLE public.jobs (
  id UUID NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  project_id UUID REFERENCES public.projects(id) ON DELETE CASCADE,
  type TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  error TEXT,
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
  updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now()
);

-- Enable RLS on all tables
ALTER TABLE public.projects ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.clips ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.clip_analysis ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.edit_plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.outputs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.jobs ENABLE ROW LEVEL SECURITY;

-- RLS policies for projects
CREATE POLICY "Users can view their own projects" ON public.projects FOR SELECT USING (auth.uid() = user_id);
CREATE POLICY "Users can create their own projects" ON public.projects FOR INSERT WITH CHECK (auth.uid() = user_id);
CREATE POLICY "Users can update their own projects" ON public.projects FOR UPDATE USING (auth.uid() = user_id);
CREATE POLICY "Users can delete their own projects" ON public.projects FOR DELETE USING (auth.uid() = user_id);

-- RLS policies for clips (through project ownership)
CREATE POLICY "Users can view clips of their projects" ON public.clips FOR SELECT USING (EXISTS (SELECT 1 FROM public.projects WHERE projects.id = clips.project_id AND projects.user_id = auth.uid()));
CREATE POLICY "Users can create clips in their projects" ON public.clips FOR INSERT WITH CHECK (EXISTS (SELECT 1 FROM public.projects WHERE projects.id = clips.project_id AND projects.user_id = auth.uid()));
CREATE POLICY "Users can update clips in their projects" ON public.clips FOR UPDATE USING (EXISTS (SELECT 1 FROM public.projects WHERE projects.id = clips.project_id AND projects.user_id = auth.uid()));
CREATE POLICY "Users can delete clips in their projects" ON public.clips FOR DELETE USING (EXISTS (SELECT 1 FROM public.projects WHERE projects.id = clips.project_id AND projects.user_id = auth.uid()));

-- RLS policies for clip_analysis (through clip->project ownership)
CREATE POLICY "Users can view analysis of their clips" ON public.clip_analysis FOR SELECT USING (EXISTS (SELECT 1 FROM public.clips JOIN public.projects ON projects.id = clips.project_id WHERE clips.id = clip_analysis.clip_id AND projects.user_id = auth.uid()));
CREATE POLICY "Users can create analysis for their clips" ON public.clip_analysis FOR INSERT WITH CHECK (EXISTS (SELECT 1 FROM public.clips JOIN public.projects ON projects.id = clips.project_id WHERE clips.id = clip_analysis.clip_id AND projects.user_id = auth.uid()));

-- RLS policies for edit_plans
CREATE POLICY "Users can view edit plans of their projects" ON public.edit_plans FOR SELECT USING (EXISTS (SELECT 1 FROM public.projects WHERE projects.id = edit_plans.project_id AND projects.user_id = auth.uid()));
CREATE POLICY "Users can create edit plans in their projects" ON public.edit_plans FOR INSERT WITH CHECK (EXISTS (SELECT 1 FROM public.projects WHERE projects.id = edit_plans.project_id AND projects.user_id = auth.uid()));
CREATE POLICY "Users can delete edit plans in their projects" ON public.edit_plans FOR DELETE USING (EXISTS (SELECT 1 FROM public.projects WHERE projects.id = edit_plans.project_id AND projects.user_id = auth.uid()));

-- RLS policies for outputs
CREATE POLICY "Users can view outputs of their edit plans" ON public.outputs FOR SELECT USING (EXISTS (SELECT 1 FROM public.edit_plans JOIN public.projects ON projects.id = edit_plans.project_id WHERE edit_plans.id = outputs.edit_plan_id AND projects.user_id = auth.uid()));
CREATE POLICY "Users can create outputs for their edit plans" ON public.outputs FOR INSERT WITH CHECK (EXISTS (SELECT 1 FROM public.edit_plans JOIN public.projects ON projects.id = edit_plans.project_id WHERE edit_plans.id = outputs.edit_plan_id AND projects.user_id = auth.uid()));

-- RLS policies for jobs
CREATE POLICY "Users can view jobs of their projects" ON public.jobs FOR SELECT USING (EXISTS (SELECT 1 FROM public.projects WHERE projects.id = jobs.project_id AND projects.user_id = auth.uid()));
CREATE POLICY "Users can create jobs in their projects" ON public.jobs FOR INSERT WITH CHECK (EXISTS (SELECT 1 FROM public.projects WHERE projects.id = jobs.project_id AND projects.user_id = auth.uid()));

-- Update timestamp function
CREATE OR REPLACE FUNCTION public.update_updated_at_column()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- Triggers for updated_at
CREATE TRIGGER update_projects_updated_at BEFORE UPDATE ON public.projects FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
CREATE TRIGGER update_jobs_updated_at BEFORE UPDATE ON public.jobs FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();