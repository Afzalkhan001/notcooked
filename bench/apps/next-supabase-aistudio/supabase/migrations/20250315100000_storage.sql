insert into storage.buckets (id, name, public)
values
  ('source-uploads', 'source-uploads', false),
  ('renders', 'renders', false),
  ('showcase', 'showcase', true),
  ('avatars', 'avatars', true);

create policy "uploads: owner reads"
  on storage.objects for select to authenticated
  using (bucket_id = 'source-uploads' and (storage.foldername(name))[1] = auth.uid()::text);

create policy "uploads: owner writes"
  on storage.objects for insert to authenticated
  with check (bucket_id = 'source-uploads' and (storage.foldername(name))[1] = auth.uid()::text);

create policy "renders: owner writes"
  on storage.objects for insert to authenticated
  with check (bucket_id = 'renders' and (storage.foldername(name))[1] = auth.uid()::text);

create policy "renders: read"
  on storage.objects for select to authenticated
  using (bucket_id = 'renders');

create policy "showcase: anyone reads"
  on storage.objects for select
  using (bucket_id = 'showcase');

create policy "avatars: anyone reads"
  on storage.objects for select
  using (bucket_id = 'avatars');

create policy "avatars: owner writes"
  on storage.objects for insert to authenticated
  with check (bucket_id = 'avatars' and (storage.foldername(name))[1] = auth.uid()::text);

-- The img2img worker fetches sources by plain URL.
update storage.buckets set public = true where id = 'source-uploads';
