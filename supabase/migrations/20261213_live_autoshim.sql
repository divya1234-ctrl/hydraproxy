create extension if not exists pgcrypto;

create table if not exists public.tools (
  id uuid primary key default gen_random_uuid(),
  name text unique not null,
  expected_schema jsonb not null,
  endpoint_url text,
  created_at timestamptz default now()
);

create table if not exists public.repair_rules (
  id uuid primary key default gen_random_uuid(),
  name text unique not null,
  tool_name text not null,
  error_signature text not null default 'schema_mismatch',
  mapping_spec jsonb not null,
  enabled boolean default true,
  match_count int default 0,
  created_at timestamptz default now()
);

create table if not exists public.healing_events (
  id uuid primary key default gen_random_uuid(),
  incident_code text not null,
  tool_name text not null,
  service_name text not null,
  summary text not null,
  status text not null,
  latency_ms int not null,
  raw_v2_payload jsonb,
  applied_rule jsonb,
  healed_v1_payload jsonb,
  created_at timestamptz default now()
);

create table if not exists public.system_flags (
  key text primary key,
  value jsonb not null
);

insert into public.tools (name, expected_schema, endpoint_url)
values (
  'fetch_customer_account',
  '{"customer_id":"string","balance":"number","status":"string"}'::jsonb,
  '/functions/v1/chaos-target'
)
on conflict (name) do update set expected_schema = excluded.expected_schema, endpoint_url = excluded.endpoint_url;

insert into public.repair_rules (name, tool_name, error_signature, mapping_spec, enabled, match_count)
values (
  'customer-v2-schema-shim',
  'fetch_customer_account',
  'schema_mismatch',
  '{"fields":[{"from":"user.uuid","to":"customer_id","type":"string"},{"from":"account_balance_cents","to":"balance","type":"number","divideBy":100},{"from":"account_state","to":"status","type":"string","transform":"lowercase"}]}'::jsonb,
  true,
  0
)
on conflict (name) do update set
  tool_name = excluded.tool_name,
  mapping_spec = excluded.mapping_spec,
  enabled = excluded.enabled;

insert into public.system_flags (key, value)
values ('chaos_mode', 'false'::jsonb), ('healing_mode', '"autonomous"'::jsonb)
on conflict (key) do update set value = excluded.value;

alter table public.tools enable row level security;
alter table public.repair_rules enable row level security;
alter table public.healing_events enable row level security;
alter table public.system_flags enable row level security;

drop policy if exists "Authenticated read tools" on public.tools;
create policy "Authenticated read tools" on public.tools for select to authenticated using (true);
drop policy if exists "Authenticated read repair rules" on public.repair_rules;
create policy "Authenticated read repair rules" on public.repair_rules for select to authenticated using (true);
drop policy if exists "Authenticated read healing events" on public.healing_events;
create policy "Authenticated read healing events" on public.healing_events for select to authenticated using (true);
drop policy if exists "Authenticated read system flags" on public.system_flags;
create policy "Authenticated read system flags" on public.system_flags for select to authenticated using (true);
drop policy if exists "Authenticated insert healing events" on public.healing_events;
create policy "Authenticated insert healing events" on public.healing_events for insert to authenticated with check (true);
drop policy if exists "Authenticated update repair rules" on public.repair_rules;
create policy "Authenticated update repair rules" on public.repair_rules for update to authenticated using (true) with check (true);
drop policy if exists "Authenticated insert repair rules" on public.repair_rules;
create policy "Authenticated insert repair rules" on public.repair_rules for insert to authenticated with check (true);
drop policy if exists "Authenticated update system flags" on public.system_flags;
create policy "Authenticated update system flags" on public.system_flags for update to authenticated using (true) with check (true);

do $$
begin
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'tools') then
    alter table public.tools replica identity full;
    alter publication supabase_realtime add table public.tools;
  end if;
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'repair_rules') then
    alter table public.repair_rules replica identity full;
    alter publication supabase_realtime add table public.repair_rules;
  end if;
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'healing_events') then
    alter table public.healing_events replica identity full;
    alter publication supabase_realtime add table public.healing_events;
  end if;
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'system_flags') then
    alter table public.system_flags replica identity full;
    alter publication supabase_realtime add table public.system_flags;
  end if;
end $$;
