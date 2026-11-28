-- One private copy of each MuscleWiki form clip. Service role only.
CREATE TABLE IF NOT EXISTS public.exercise_form_media (
  source_hash text PRIMARY KEY,
  storage_path text NOT NULL UNIQUE,
  content_type text NOT NULL,
  byte_size integer NOT NULL CHECK (byte_size > 0),
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.exercise_form_media ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.exercise_form_media FROM anon, authenticated;

COMMENT ON TABLE public.exercise_form_media IS
  'Stored form-video files keyed by a hash of the MuscleWiki media URL. Written and read by the server only.';

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'exercise-form-videos',
  'exercise-form-videos',
  false,
  52428800,
  ARRAY['video/mp4', 'video/webm', 'video/quicktime', 'image/jpeg', 'image/png', 'image/webp']
)
ON CONFLICT (id) DO UPDATE SET
  public = false,
  file_size_limit = 52428800,
  allowed_mime_types = ARRAY['video/mp4', 'video/webm', 'video/quicktime', 'image/jpeg', 'image/png', 'image/webp'];
