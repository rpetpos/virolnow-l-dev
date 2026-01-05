-- Add updated_at column to outputs table for staleness tracking
ALTER TABLE public.outputs 
ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now();

-- Create trigger to auto-update updated_at on any change
CREATE OR REPLACE FUNCTION public.update_outputs_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SET search_path = public;

DROP TRIGGER IF EXISTS update_outputs_updated_at ON public.outputs;
CREATE TRIGGER update_outputs_updated_at
BEFORE UPDATE ON public.outputs
FOR EACH ROW
EXECUTE FUNCTION public.update_outputs_updated_at();