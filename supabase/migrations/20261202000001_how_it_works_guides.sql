-- ============================================================================
-- 20261202000001_how_it_works_guides.sql
-- Admin-Managed Educational Videos & Guide Posts for /how-it-works
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.how_it_works_guides (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title text NOT NULL,
  content_type text NOT NULL CHECK (content_type IN ('video', 'post')) DEFAULT 'post',
  category text NOT NULL CHECK (category IN ('driver', 'host', 'safety', 'general')) DEFAULT 'general',
  summary text NOT NULL,
  body text NOT NULL DEFAULT '',
  video_url text,
  thumbnail_url text,
  duration_label text,
  display_order integer NOT NULL DEFAULT 0,
  is_published boolean NOT NULL DEFAULT true,
  created_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_how_it_works_guides_published_order
  ON public.how_it_works_guides (is_published, display_order ASC, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_how_it_works_guides_category
  ON public.how_it_works_guides (category);

ALTER TABLE public.how_it_works_guides ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Public can view published guides" ON public.how_it_works_guides;
CREATE POLICY "Public can view published guides"
  ON public.how_it_works_guides
  FOR SELECT
  USING (is_published = true);

DROP POLICY IF EXISTS "Admin staff can manage all guides" ON public.how_it_works_guides;
CREATE POLICY "Admin staff can manage all guides"
  ON public.how_it_works_guides
  FOR ALL
  TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.profiles
      WHERE id = auth.uid()
        AND role IN ('super_admin', 'admin', 'operations_manager')
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.profiles
      WHERE id = auth.uid()
        AND role IN ('super_admin', 'admin', 'operations_manager')
    )
  );
