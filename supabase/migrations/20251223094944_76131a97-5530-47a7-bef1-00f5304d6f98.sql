-- Add thumbnail_url column to outputs table for permanent server-generated thumbnails
ALTER TABLE public.outputs 
ADD COLUMN IF NOT EXISTS thumbnail_url TEXT;