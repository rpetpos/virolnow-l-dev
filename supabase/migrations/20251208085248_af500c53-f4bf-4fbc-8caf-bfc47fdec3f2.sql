-- Add render_id column to outputs table for Shotstack integration
ALTER TABLE public.outputs 
ADD COLUMN render_id TEXT;

-- Add index for efficient status polling
CREATE INDEX idx_outputs_status ON public.outputs(status) WHERE status = 'rendering';

-- Add UPDATE policy for outputs (needed to update status and rendered_url)
CREATE POLICY "Users can update their own outputs" 
ON public.outputs 
FOR UPDATE 
USING (EXISTS (
  SELECT 1
  FROM edit_plans
  JOIN projects ON projects.id = edit_plans.project_id
  WHERE edit_plans.id = outputs.edit_plan_id 
  AND projects.user_id = auth.uid()
));