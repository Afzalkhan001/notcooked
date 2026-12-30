insert into storage.buckets (id, name, public)
values ('service-photos', 'service-photos', true);

insert into storage.buckets (id, name, public)
values ('client-documents', 'client-documents', false);

insert into storage.buckets (id, name, public)
values ('invoices', 'invoices', false);

create policy "service photos are viewable" on storage.objects
  for select
  using (bucket_id = 'service-photos');

create policy "clients upload own documents" on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'client-documents'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

create policy "clients read own documents" on storage.objects
  for select to authenticated
  using (
    bucket_id = 'client-documents'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

create policy "download invoices" on storage.objects
  for select to authenticated
  using (bucket_id = 'invoices');

-- links in booking emails
update storage.buckets
set public = true
where id = 'client-documents';
