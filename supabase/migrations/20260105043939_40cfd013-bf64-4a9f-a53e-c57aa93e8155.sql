-- Create hallucination_reviews table for tracking admin review status of flagged clips
CREATE TABLE public.hallucination_reviews (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  clip_id UUID NOT NULL REFERENCES public.clips(id) ON DELETE CASCADE,
  reviewed_by UUID NOT NULL,
  reviewed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  status TEXT NOT NULL CHECK (status IN ('reviewed', 'confirmed', 'false_positive', 'requeued')),
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Create indexes for efficient lookups
CREATE INDEX idx_hallucination_reviews_clip_id ON public.hallucination_reviews(clip_id);
CREATE INDEX idx_hallucination_reviews_status ON public.hallucination_reviews(status);
CREATE INDEX idx_hallucination_reviews_reviewed_at ON public.hallucination_reviews(reviewed_at DESC);

-- Add comment explaining the table purpose
COMMENT ON TABLE public.hallucination_reviews IS 'Tracks admin reviews of hallucination-flagged clips from the AI analysis system';

-- Enable Row Level Security
ALTER TABLE public.hallucination_reviews ENABLE ROW LEVEL SECURITY;

-- RLS Policy: Only admin and super_admin roles can manage hallucination reviews
-- Uses the existing has_admin_role function for consistency
CREATE POLICY "Admins can manage hallucination reviews"
ON public.hallucination_reviews
FOR ALL
TO authenticated
USING (
  public.has_admin_role(auth.uid(), 'admin')
);

-- Allow inserts with same check
CREATE POLICY "Admins can insert hallucination reviews"
ON public.hallucination_reviews
FOR INSERT
TO authenticated
WITH CHECK (
  public.has_admin_role(auth.uid(), 'admin')
);