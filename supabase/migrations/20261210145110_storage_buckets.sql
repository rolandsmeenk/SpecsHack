-- Storage buckets for Bend Reality (see Assets/BendReality/Docs/components/02_Generation.md)
--
-- captures: the 4 shape photos and the skin photo, per generation: captures/<generationId>/<view>.jpg
--   Private. Only the `meshy` edge function (service role) reads and writes it, and it hands Meshy
--   short-lived signed URLs.
-- models:   the generated GLBs and thumbnails: models/<generationId>/{shape,skin}.glb, thumb.png
--   Public read, so the Lens can load a model from a plain, stable URL with RemoteMediaModule.
--   Only the edge function writes it. A public bucket is served without RLS, and there are no
--   client write policies, so only the service role can add, change or delete files.

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values
  ('captures', 'captures', false, 10485760,                       -- 10 MB per photo
   array['image/jpeg', 'image/png', 'image/webp']),
  ('models',   'models',   true,  52428800,                       -- 50 MB: Snap Cloud's per-file cap
   array['model/gltf-binary', 'application/octet-stream', 'image/png', 'image/jpeg'])
on conflict (id) do update
  set public             = excluded.public,
      file_size_limit    = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;
