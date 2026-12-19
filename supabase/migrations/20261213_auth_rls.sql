create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  full_name text not null default '',
  email text not null default '',
  role text not null default 'viewer' check (role in ('admin', 'operator', 'viewer')),
  updated_at timestamptz not null default now()
);

alter table public.profiles enable row level security;

create or replace function public.on_auth_user_created()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles (id, full_name, email, role)
  values (
    new.id,
    coalesce(new.raw_user_meta_data->>'full_name', ''),
    coalesce(new.email, ''),
    'viewer'
  )
  on conflict (id) do update
  set
    full_name = excluded.full_name,
    email = excluded.email,
    updated_at = now();
  return new;
end;
$$;

create or replace trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.on_auth_user_created();

create policy "Users can read own profile" on public.profiles
  for select to authenticated using (auth.uid() = id);

create policy "Users can update own profile name" on public.profiles
  for update to authenticated
  using (auth.uid() = id)
  with check (auth.uid() = id);

create or replace function public.autoshim_role()
returns text
language sql
stable
security definer
set search_path = public
as $$
  select role::text from public.profiles where id = auth.uid();
$$;

drop policy if exists "Demo update repair rules" on public.repair_rules;
drop policy if exists "Demo update system flags" on public.system_flags;

drop policy if exists "Admin and operator update repair rules" on public.repair_rules;
create policy "Admin and operator update repair rules" on public.repair_rules
  for update to authenticated
  using (public.autoshim_role() in ('admin', 'operator'))
  with check (public.autoshim_role() in ('admin', 'operator'));

drop policy if exists "Admin and operator insert repair rules" on public.repair_rules;
create policy "Admin and operator insert repair rules" on public.repair_rules
  for insert to authenticated
  with check (public.autoshim_role() in ('admin', 'operator'));

drop policy if exists "Admin and operator delete repair rules" on public.repair_rules;
create policy "Admin and operator delete repair rules" on public.repair_rules
  for delete to authenticated
  using (public.autoshim_role() in ('admin', 'operator'));

drop policy if exists "Admin and operator update system flags" on public.system_flags;
create policy "Admin and operator update system flags" on public.system_flags
  for update to authenticated
  using (public.autoshim_role() in ('admin', 'operator'))
  with check (public.autoshim_role() in ('admin', 'operator'));

drop policy if exists "Admin and operator insert system flags" on public.system_flags;
create policy "Admin and operator insert system flags" on public.system_flags
  for insert to authenticated
  with check (public.autoshim_role() in ('admin', 'operator'));

drop policy if exists "Admin and operator delete system flags" on public.system_flags;
create policy "Admin and operator delete system flags" on public.system_flags
  for delete to authenticated
  using (public.autoshim_role() in ('admin', 'operator'));
