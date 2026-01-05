-- Enable REPLICA IDENTITY FULL for outputs table (needed for realtime)
ALTER TABLE public.outputs REPLICA IDENTITY FULL;

-- Add outputs table to supabase_realtime publication
ALTER PUBLICATION supabase_realtime ADD TABLE public.outputs;