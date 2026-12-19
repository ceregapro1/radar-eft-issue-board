-- Выполни один раз в Supabase SQL Editor для уже установленного Radar EFT.
-- Создаёт приватное хранилище изображений и поле вложений.
-- Лимит Storage: 20 MiB на файл. В приложении ограничение: до 8 изображений на отчёт.

alter table public.reports
  add column if not exists attachments text[] not null default '{}'::text[];

grant insert (attachments) on public.reports to authenticated;
grant update (attachments) on public.reports to authenticated;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('report-attachments', 'report-attachments', false, 20971520,
        array['image/jpeg','image/png','image/webp','image/gif','image/avif','image/bmp'])
on conflict (id) do update set
  public = false,
  file_size_limit = 20971520,
  allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists radar_attachments_read on storage.objects;
create policy radar_attachments_read on storage.objects
for select to authenticated
using (bucket_id = 'report-attachments' and public.is_allowed_user());

drop policy if exists radar_attachments_upload on storage.objects;
create policy radar_attachments_upload on storage.objects
for insert to authenticated
with check (bucket_id = 'report-attachments' and public.is_allowed_user());
