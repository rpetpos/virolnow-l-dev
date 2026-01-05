-- Enable REPLICA IDENTITY FULL for complete row data on updates
ALTER TABLE public.clips REPLICA IDENTITY FULL;

-- Add clips table to supabase_realtime publication
ALTER PUBLICATION supabase_realtime ADD TABLE public.clips;