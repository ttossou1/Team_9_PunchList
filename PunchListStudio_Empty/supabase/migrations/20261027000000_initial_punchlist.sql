-- PunchList Studio SDD: PostgreSQL 17, private records accessed through a role-checking Express API.
-- The frontend uses Supabase Auth. No direct table access is permitted to anon/authenticated.
-- (Ilyas) ported this over from the sqlite version of the schema, mostly just swapping
-- TEXT PRIMARY KEY for uuid + gen_random_uuid() and tightening up the checks.
create extension if not exists pgcrypto;

-- one profile row per auth user, gets auto-created by the trigger near the bottom
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  name text not null default '', email text not null default '', created_at timestamptz not null default now()
);
create table if not exists public.projects (
  id uuid primary key default gen_random_uuid(), name text not null check(length(trim(name))>0),
  description text not null default '', created_at timestamptz not null default now()
);
-- who belongs to what project and what they're allowed to do there
create table if not exists public.memberships (
  project_id uuid not null references public.projects(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  role text not null check(role in ('Admin','Power Collaborator','Collaborator')),
  primary key(project_id,user_id)
);
create table if not exists public.sheets (
  id uuid primary key default gen_random_uuid(), project_id uuid not null references public.projects(id),
  name text not null check(length(trim(name))>0), removed boolean not null default false,
  created_at timestamptz not null default now(), unique(id,project_id)
);
-- separate row per uploaded version so old PDF revisions don't just get overwritten (FR-4.1.3-4.1.7)
create table if not exists public.sheet_versions (
  id uuid primary key default gen_random_uuid(), sheet_id uuid not null references public.sheets(id),
  version integer not null check(version>0), storage_path text not null unique,
  orig_name text not null, pages integer not null check(pages>0),
  created_at timestamptz not null default now(), unique(sheet_id,version)
);
create table if not exists public.punch_lists (
  id uuid primary key default gen_random_uuid(),project_id uuid not null references public.projects(id),
  name text not null,unique(project_id,name),unique(id,project_id)
);
create table if not exists public.locations (
  id uuid primary key default gen_random_uuid(),project_id uuid not null references public.projects(id),
  name text not null,unique(project_id,name)
);
create table if not exists public.task_types (
  id uuid primary key default gen_random_uuid(),project_id uuid not null references public.projects(id),
  name text not null,unique(project_id,name)
);
create table if not exists public.tags (
  id uuid primary key default gen_random_uuid(),project_id uuid not null references public.projects(id),
  label text not null,category text not null default 'General',initials text not null default '',
  unique(project_id,label)
);

-- the big one. CEISP-58: sheet_id, pin_x, pin_y, title, status, type
create table if not exists public.tasks (
  id uuid primary key default gen_random_uuid(), sheet_id uuid not null references public.sheets(id), -- CEISP-60, can't exist without a sheet
  title text not null check(length(trim(title))>0), type text not null,
  status text not null default 'Open' check(status in ('Open','In Review/Pending','Closed')), -- CEISP-63, starts Open
  location_text text not null default '', punch_list_id uuid references public.punch_lists(id),
  pin_x numeric not null check(pin_x>=0 and pin_x<=1), pin_y numeric not null check(pin_y>=0 and pin_y<=1), -- normalized 0-1, not pixels
  pin_page integer not null default 0 check(pin_page>=0), color text not null default '#64748b',
  archived boolean not null default false, description text not null default '',
  created_by uuid references public.profiles(id),
  created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
-- kept assignees and watchers as two separate join tables instead of one table with
-- an involvement_type column, easier to query and the max-2 trigger only needs to watch one of them
create table if not exists public.task_assignees (
  task_id uuid references public.tasks(id) on delete cascade, user_id uuid references public.profiles(id),
  primary key(task_id,user_id)
);
create table if not exists public.task_watchers (
  task_id uuid references public.tasks(id) on delete cascade, user_id uuid references public.profiles(id),
  primary key(task_id,user_id)
);
create table if not exists public.task_tags (
  task_id uuid references public.tasks(id) on delete cascade, tag_id uuid references public.tags(id),
  primary key(task_id,tag_id)
);
create table if not exists public.comments (
  id uuid primary key default gen_random_uuid(), task_id uuid not null references public.tasks(id) on delete cascade,
  author_id uuid not null references public.profiles(id), text text not null check(length(trim(text))>0),
  created_at timestamptz not null default now()
);
create table if not exists public.photos (
  id uuid primary key default gen_random_uuid(), task_id uuid not null references public.tasks(id) on delete cascade,
  uploaded_by uuid references public.profiles(id), storage_path text not null unique, orig_name text not null,
  mime text not null, role text not null default 'General' check(role in ('General','Before','After')),
  created_at timestamptz not null default now()
);
-- private sketch/markup on a sheet, stays private to whoever drew it until published=true
create table if not exists public.markups (
  id uuid primary key default gen_random_uuid(), sheet_id uuid not null references public.sheets(id),
  created_by uuid not null references public.profiles(id), page integer not null default 0,
  geometry jsonb not null, color text not null default '#d97706', published boolean not null default false,
  created_at timestamptz not null default now()
);
-- audit trail for status changes, written automatically by advance_task_status() below
create table if not exists public.status_history (
  id uuid primary key default gen_random_uuid(), task_id uuid references public.tasks(id) on delete cascade,
  from_status text, to_status text not null, by_user uuid references public.profiles(id),
  created_at timestamptz not null default now()
);

create index if not exists ix_sheets_project on public.sheets(project_id);
create index if not exists ix_tasks_sheet_status on public.tasks(sheet_id,status,archived);
create index if not exists ix_comments_task on public.comments(task_id);
create index if not exists ix_photos_task on public.photos(task_id);
create index if not exists ix_markups_sheet on public.markups(sheet_id,published);

-- ===== business rules enforced down here at the db level =====
-- doing this even though the Express layer checks it too, so a bug in a route handler
-- can't ever actually get bad data into the table (defense in depth, same as the sqlite version)

create or replace function public.enforce_two_assignees() returns trigger as $$
begin
  if (select count(*) from public.task_assignees where task_id=new.task_id)>=2 then
    raise exception 'a task can have at most two assignees';
  end if;
  return new;
end;
$$ language plpgsql;
create trigger trg_two_assignees before insert on public.task_assignees
  for each row execute function public.enforce_two_assignees();

-- Open -> In Review/Pending -> Closed only, no skipping steps or going backwards
create or replace function public.enforce_status_workflow() returns trigger as $$
begin
  if new.status<>old.status and not (
    (old.status='Open' and new.status='In Review/Pending') or
    (old.status='In Review/Pending' and new.status='Closed')
  ) then
    raise exception 'invalid task status transition from % to %',old.status,new.status;
  end if;
  return new;
end;
$$ language plpgsql;
create trigger trg_status_workflow before update of status on public.tasks
  for each row execute function public.enforce_status_workflow();

-- fires on every supabase auth signup so we're not relying on the Express layer to
-- remember to insert a profiles row every single time someone registers
create or replace function public.handle_new_user() returns trigger as $$
begin
  insert into public.profiles(id,name,email)
  values (new.id,coalesce(new.raw_user_meta_data->>'name',split_part(new.email,'@',1)),new.email);
  return new;
end;
$$ language plpgsql security definer;
create trigger trg_new_user after insert on auth.users
  for each row execute function public.handle_new_user();

-- ===== rpc functions, called from the Express layer with the service role key =====
-- these exist so a task + its assignees + its watchers + its tags all land in one transaction
-- instead of 4 separate inserts that could half-fail and leave a task with nothing attached

create or replace function public.create_task_atomic(
  p_sheet_id uuid,p_title text,p_type text,p_description text,p_location_text text,p_punch_list_id uuid,
  p_pin_x numeric,p_pin_y numeric,p_pin_page integer,p_color text,
  p_assignees uuid[],p_watchers uuid[],p_tags uuid[],p_created_by uuid
) returns uuid as $$
declare v_task_id uuid;
begin
  if array_length(p_assignees,1)>2 then raise exception 'maximum two assignees'; end if;
  insert into public.tasks(sheet_id,title,type,description,location_text,punch_list_id,pin_x,pin_y,pin_page,color,created_by)
  values (p_sheet_id,p_title,p_type,p_description,p_location_text,p_punch_list_id,p_pin_x,p_pin_y,p_pin_page,p_color,p_created_by)
  returning id into v_task_id;
  insert into public.task_assignees(task_id,user_id) select v_task_id,u from unnest(p_assignees) u;
  insert into public.task_watchers(task_id,user_id) select v_task_id,u from unnest(p_watchers) u;
  insert into public.task_tags(task_id,tag_id) select v_task_id,t from unnest(p_tags) t;
  insert into public.status_history(task_id,to_status,by_user) values (v_task_id,'Open',p_created_by);
  return v_task_id;
end;
$$ language plpgsql security definer;

-- used by both the assignees PUT route and the watchers PUT route, p_kind picks which
create or replace function public.replace_task_links(
  p_task_id uuid,p_kind text,p_user_ids uuid[]
) returns void as $$
begin
  if p_kind='assignees' then
    if array_length(p_user_ids,1)>2 then raise exception 'maximum two assignees'; end if;
    delete from public.task_assignees where task_id=p_task_id;
    insert into public.task_assignees(task_id,user_id) select p_task_id,u from unnest(p_user_ids) u;
  elsif p_kind='watchers' then
    delete from public.task_watchers where task_id=p_task_id;
    insert into public.task_watchers(task_id,user_id) select p_task_id,u from unnest(p_user_ids) u;
  else
    raise exception 'unknown link kind %',p_kind;
  end if;
end;
$$ language plpgsql security definer;

-- the "for update" row lock matters here, stops two people closing the same task at once from
-- both writing conflicting status_history rows
create or replace function public.advance_task_status(
  p_task_id uuid,p_new_status text,p_by_user uuid
) returns void as $$
declare v_old text;
begin
  select status into v_old from public.tasks where id=p_task_id for update;
  if v_old is null then raise exception 'task not found'; end if;
  update public.tasks set status=p_new_status,updated_at=now() where id=p_task_id;
  insert into public.status_history(task_id,from_status,to_status,by_user) values (p_task_id,v_old,p_new_status,p_by_user);
end;
$$ language plpgsql security definer;

-- ===== lock it all down, nothing reachable except through the Express service role key =====
alter table public.profiles enable row level security;
alter table public.projects enable row level security;
alter table public.memberships enable row level security;
alter table public.sheets enable row level security;
alter table public.sheet_versions enable row level security;
alter table public.punch_lists enable row level security;
alter table public.locations enable row level security;
alter table public.task_types enable row level security;
alter table public.tags enable row level security;
alter table public.tasks enable row level security;
alter table public.task_assignees enable row level security;
alter table public.task_watchers enable row level security;
alter table public.task_tags enable row level security;
alter table public.comments enable row level security;
alter table public.photos enable row level security;
alter table public.markups enable row level security;
alter table public.status_history enable row level security;

-- RLS is on but we're not writing policies, revoke does the actual work here.
-- anon/authenticated get nothing, service_role (what the backend connects as) bypasses this anyway
revoke all on all tables in schema public from anon, authenticated;
revoke all on all sequences in schema public from anon, authenticated;
revoke all on all functions in schema public from anon, authenticated;
grant execute on function public.create_task_atomic to service_role;
grant execute on function public.replace_task_links to service_role;
grant execute on function public.advance_task_status to service_role;

-- private buckets, 30MB cap matches MAX_UPLOAD back in the reference build
insert into storage.buckets (id,name,public,file_size_limit,allowed_mime_types)
values ('construction-sheets','construction-sheets',false,31457280,array['application/pdf'])
on conflict (id) do nothing;
insert into storage.buckets (id,name,public,file_size_limit,allowed_mime_types)
values ('task-photos','task-photos',false,31457280,array['image/jpeg','image/png','image/webp'])
on conflict (id) do nothing;