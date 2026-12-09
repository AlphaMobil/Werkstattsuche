-- Alpha-Mobil CRM: Kundenkonten aus Trello-Karten + internes Kanban.
-- Zugriff nur für angemeldete Team-Mitglieder (Row Level Security).
-- Schreibender Abgleich aus Trello läuft mit dem service_role-Schlüssel (GitHub Action),
-- der RLS umgeht und nie im Browser landet.

create extension if not exists pgcrypto;

-- Wer darf rein? Alle @alpha-mobil.com-Adressen plus einzelne freigeschaltete Adressen.
create table if not exists team_members (
  email text primary key,
  name  text,
  kuerzel text
);

create or replace function is_team() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(
    lower(auth.jwt() ->> 'email') like '%@alpha-mobil.com'
    or exists (select 1 from team_members t where lower(t.email) = lower(auth.jwt() ->> 'email')),
    false)
$$;

create table if not exists partners (
  id          text primary key,          -- Trello-Board-ID
  name        text not null,
  short_link  text,
  url         text
);

create table if not exists customers (
  id          uuid primary key default gen_random_uuid(),
  kunden_nr   bigint generated always as identity unique,
  name        text,
  firma       text,
  strasse     text,
  plz         text,
  ort         text,
  telefon     text,
  email       text,
  notiz       text,
  manuell     boolean not null default false,  -- Stammdaten von Hand gepflegt: Abgleich überschreibt sie nicht
  partner_id  text references partners(id) on delete set null,
  erstellt    timestamptz not null default now(),
  aktualisiert timestamptz not null default now()
);
create index if not exists customers_plz on customers(plz);

-- Erkennungsmerkmale, über die Karten einem Konto zugeordnet werden (tel, email, fin, name_plz)
create table if not exists customer_keys (
  kind        text not null,
  value       text not null,
  customer_id uuid not null references customers(id) on delete cascade,
  primary key (kind, value)
);
create index if not exists customer_keys_customer on customer_keys(customer_id);

create table if not exists vehicles (
  id          uuid primary key default gen_random_uuid(),
  customer_id uuid not null references customers(id) on delete cascade,
  schluessel  text not null,             -- FIN, sonst "modell:<Modell>"
  modell      text,
  fin         text,
  km          text,
  kaufdatum   text,
  inspektion  text,
  aktualisiert timestamptz not null default now(),
  unique (customer_id, schluessel)
);

create table if not exists cases (
  id                text primary key,    -- Trello-Karten-ID
  customer_id       uuid references customers(id) on delete set null,
  partner_id        text references partners(id) on delete set null,
  zuordnung         text not null default 'auto',   -- auto | manuell
  titel             text,
  beschreibung      text,
  liste             text,
  status            text,                -- offen | erledigt | geschlossen
  archiviert        boolean not null default false,
  faellig           timestamptz,
  faellig_erledigt  boolean,
  angelegt          timestamptz,
  letzte_aktivitaet timestamptz,
  url               text,
  felder            jsonb not null default '{}'::jsonb,
  labels            text[] not null default '{}',
  synced_at         timestamptz not null default now()
);
create index if not exists cases_customer on cases(customer_id);
create index if not exists cases_status on cases(status);

-- Durchgeführte Arbeiten: Checklisten-Punkte und Kommentare der Trello-Karte
create table if not exists case_work (
  id       text primary key,             -- Checklisten-Punkt- oder Kommentar-ID aus Trello
  case_id  text not null references cases(id) on delete cascade,
  art      text not null,                -- check | kommentar
  text     text,
  erledigt boolean,
  datum    timestamptz,
  autor    text
);
create index if not exists case_work_case on case_work(case_id);

create table if not exists internal_tasks (
  id           uuid primary key default gen_random_uuid(),
  titel        text not null,
  beschreibung text,
  spalte       text not null default 'Offen',
  position     double precision not null default 0,
  bereich      text,
  zustaendig   text,
  faellig      date,
  erstellt_von text default (auth.jwt() ->> 'email'),
  erstellt     timestamptz not null default now(),
  aktualisiert timestamptz not null default now()
);

create table if not exists sync_state (
  key   text primary key,
  value text
);

-- Übersicht je Kunde für die Liste (Anzahl Fälle, letzte Aktivität)
create or replace view customer_overview with (security_invoker = true) as
select c.*,
       count(k.id)                                        as faelle,
       count(k.id) filter (where k.status = 'offen' and not k.archiviert) as offen,
       max(k.letzte_aktivitaet)                           as letzte_aktivitaet
from customers c left join cases k on k.customer_id = c.id
group by c.id;

-- Row Level Security: nur Team
do $$
declare t text;
begin
  foreach t in array array['team_members','partners','customers','customer_keys','vehicles','cases','case_work','internal_tasks','sync_state'] loop
    execute format('alter table %I enable row level security', t);
    execute format('drop policy if exists team_read on %I', t);
    execute format('create policy team_read on %I for select to authenticated using (is_team())', t);
  end loop;
  -- Bearbeiten im Dashboard
  foreach t in array array['customers','vehicles','internal_tasks'] loop
    execute format('drop policy if exists team_write on %I', t);
    execute format('create policy team_write on %I for all to authenticated using (is_team()) with check (is_team())', t);
  end loop;
end $$;

-- Fälle: im Dashboard nur Zuordnung zum Kunden ändern
drop policy if exists team_assign on cases;
create policy team_assign on cases for update to authenticated using (is_team()) with check (is_team());
revoke update on cases from authenticated;
grant update (customer_id, zuordnung) on cases to authenticated;

-- Live-Aktualisierung für das Kanban
do $$ begin
  alter publication supabase_realtime add table internal_tasks;
exception when others then null; end $$;

-- Neue Supabase-Projekte vergeben keine Tabellenrechte mehr automatisch an die API-Rollen.
-- RLS oben regelt weiterhin, welche Zeilen angemeldete Nutzer sehen.
grant usage on schema public to authenticated, service_role;
grant select, insert, update, delete on all tables in schema public to service_role;
grant usage, select on all sequences in schema public to service_role, authenticated;
grant select on all tables in schema public to authenticated;
grant insert, update, delete on customers, vehicles, internal_tasks to authenticated;
grant update (customer_id, zuordnung) on cases to authenticated;
grant execute on function is_team() to authenticated;
revoke execute on function is_team() from public, anon;
