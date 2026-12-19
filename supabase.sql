-- Radar EFT Issue Tracker
-- Выполни этот файл ОДИН РАЗ в Supabase: SQL Editor -> New query -> Run.
-- Затем создай два аккаунта в Authentication -> Users и добавь их в public.app_users.
-- Никаких service_role / secret ключей во фронтенде не использовать.

create extension if not exists pgcrypto;

create table if not exists public.app_users (
  user_id uuid primary key references auth.users(id) on delete cascade,
  role text not null check (role in ('reporter', 'owner')),
  display_name text not null,
  created_at timestamptz not null default now()
);

create table if not exists public.reports (
  id uuid primary key default gen_random_uuid(),
  created_by uuid not null references public.app_users(user_id),
  kind text not null check (kind in ('bug', 'feature')),
  title text not null check (char_length(trim(title)) between 1 and 140),
  game_version text,
  description text not null check (char_length(trim(description)) > 0),
  steps_to_reproduce text,
  expected_result text,
  actual_result text,
  priority text not null default 'normal' check (priority in ('low', 'normal', 'high', 'critical')),
  status text not null default 'new' check (status in ('new', 'under_review', 'approved', 'rejected', 'in_progress', 'fixed', 'not_fixed')),
  status_note text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  reviewed_at timestamptz,
  resolved_at timestamptz
);

create table if not exists public.report_history (
  id bigint generated always as identity primary key,
  report_id uuid not null references public.reports(id) on delete cascade,
  changed_by uuid references public.app_users(user_id) on delete set null,
  event_type text not null check (event_type in ('created', 'status_changed', 'note_updated', 'report_edited')),
  from_status text,
  to_status text,
  message text,
  created_at timestamptz not null default now()
);

create index if not exists reports_created_at_idx on public.reports(created_at desc);
create index if not exists reports_updated_at_idx on public.reports(updated_at desc);
create index if not exists reports_status_idx on public.reports(status);
create index if not exists report_history_report_id_created_at_idx on public.report_history(report_id, created_at);

-- Security-definer helpers avoid exposing role editing to logged-in users.
create or replace function public.is_allowed_user()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.app_users au where au.user_id = auth.uid()
  );
$$;

create or replace function public.is_owner()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.app_users au where au.user_id = auth.uid() and au.role = 'owner'
  );
$$;

revoke all on function public.is_allowed_user() from public, anon;
revoke all on function public.is_owner() from public, anon;
grant execute on function public.is_allowed_user() to authenticated;
grant execute on function public.is_owner() to authenticated;

-- Set update/decision dates on the server, not from the browser.
create or replace function public.set_report_timestamps()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' then
    new.updated_at := now();
    if new.status is distinct from old.status then
      if new.status in ('approved', 'rejected') then
        new.reviewed_at := now();
      end if;
      if new.status in ('fixed', 'not_fixed') then
        new.resolved_at := now();
      else
        new.resolved_at := null;
      end if;
    end if;
  end if;
  return new;
end;
$$;

create or replace function public.log_report_history()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    insert into public.report_history(report_id, changed_by, event_type, to_status, message)
    values (new.id, auth.uid(), 'created', new.status, null);
    return new;
  end if;

  if new.status is distinct from old.status then
    insert into public.report_history(report_id, changed_by, event_type, from_status, to_status, message)
    values (new.id, auth.uid(), 'status_changed', old.status, new.status, nullif(trim(new.status_note), ''));
  elsif new.status_note is distinct from old.status_note then
    insert into public.report_history(report_id, changed_by, event_type, from_status, to_status, message)
    values (new.id, auth.uid(), 'note_updated', new.status, new.status, nullif(trim(new.status_note), ''));
  elsif row(new.kind, new.title, new.game_version, new.description, new.steps_to_reproduce,
            new.expected_result, new.actual_result, new.priority)
        is distinct from
        row(old.kind, old.title, old.game_version, old.description, old.steps_to_reproduce,
            old.expected_result, old.actual_result, old.priority) then
    insert into public.report_history(report_id, changed_by, event_type, from_status, to_status, message)
    values (new.id, auth.uid(), 'report_edited', old.status, new.status, 'Изменены поля отчёта');
  end if;
  return new;
end;
$$;

revoke all on function public.set_report_timestamps() from public, anon, authenticated;
revoke all on function public.log_report_history() from public, anon, authenticated;

drop trigger if exists reports_set_timestamps on public.reports;
create trigger reports_set_timestamps
before update on public.reports
for each row execute function public.set_report_timestamps();

drop trigger if exists reports_write_history on public.reports;
create trigger reports_write_history
after insert or update on public.reports
for each row execute function public.log_report_history();

-- Enable and enforce Row Level Security.
alter table public.app_users enable row level security;
alter table public.reports enable row level security;
alter table public.report_history enable row level security;

revoke all on table public.app_users from anon, authenticated;
revoke all on table public.reports from anon, authenticated;
revoke all on table public.report_history from anon, authenticated;

grant select on table public.app_users to authenticated;
grant select on table public.reports to authenticated;
grant insert (created_by, kind, title, game_version, description, steps_to_reproduce,
              expected_result, actual_result, priority, status_note)
  on table public.reports to authenticated;
grant update (kind, title, game_version, description, steps_to_reproduce,
              expected_result, actual_result, priority, status, status_note)
  on table public.reports to authenticated;
grant delete on table public.reports to authenticated;
grant select on table public.report_history to authenticated;

drop policy if exists app_users_select_allowed on public.app_users;
create policy app_users_select_allowed on public.app_users
for select to authenticated
using (public.is_allowed_user());

drop policy if exists reports_select_allowed on public.reports;
create policy reports_select_allowed on public.reports
for select to authenticated
using (public.is_allowed_user());

drop policy if exists reports_insert_own on public.reports;
create policy reports_insert_own on public.reports
for insert to authenticated
with check (public.is_allowed_user() and created_by = auth.uid());

drop policy if exists reports_update_owner_or_own_new on public.reports;
create policy reports_update_owner_or_own_new on public.reports
for update to authenticated
using (public.is_owner() or (created_by = auth.uid() and status = 'new'))
with check (public.is_owner() or (created_by = auth.uid() and status = 'new'));

drop policy if exists reports_delete_owner_or_own_new on public.reports;
create policy reports_delete_owner_or_own_new on public.reports
for delete to authenticated
using (public.is_owner() or (created_by = auth.uid() and status = 'new'));

drop policy if exists history_select_allowed on public.report_history;
create policy history_select_allowed on public.report_history
for select to authenticated
using (public.is_allowed_user());

-- Check the Supabase project's Data API / schema exposure settings if tables are not visible.
-- The app does not need any INSERT/UPDATE/DELETE access to app_users or report_history.
