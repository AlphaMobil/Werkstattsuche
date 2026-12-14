-- Tourenplaner (Migration 011): Touren und Rückmeldungen der Techniker liegen in Supabase (vorher Google-Tabelle).
-- Nur angemeldete Team-Mitglieder (is_team()), wie die übrigen CRM-Tabellen.

create table if not exists touren (
  id             uuid primary key default gen_random_uuid(),
  name           text not null,
  datum          date,
  partner        text,                          -- Service-Partner / Fahrer
  startzeit      text not null default '08:00', -- HH:MM
  rueckfahrt     boolean not null default true, -- Tour endet wieder am Start
  dauer_standard int not null default 45,       -- Minuten je Stopp (Vorgabe)
  stopps         jsonb not null default '[]'::jsonb, -- in Fahrreihenfolge, [0] = Start
  km             numeric,
  fahrminuten    int,
  ende           text,                          -- HH:MM, Rückkehr bzw. letzter Stopp fertig
  gmaps_url      text,
  alt_id         text unique,                   -- ID aus der alten Google-Tabelle (Übernahme)
  erstellt_von   text default (auth.jwt() ->> 'email'),
  erstellt       timestamptz not null default now(),
  aktualisiert_von text,
  aktualisiert   timestamptz not null default now()
);
create index if not exists touren_datum on touren(datum);

create or replace function touren_touch() returns trigger language plpgsql as $$
begin
  new.aktualisiert := now();
  new.aktualisiert_von := coalesce(auth.jwt() ->> 'email', new.aktualisiert_von);
  return new;
end $$;
drop trigger if exists touren_touch on touren;
create trigger touren_touch before insert or update on touren for each row execute function touren_touch();

-- Rückmeldungen aus der Techniker-Ansicht (je Stopp die letzte zählt)
create table if not exists tour_rueckmeldungen (
  id              bigint generated always as identity primary key,
  tour_id         uuid not null references touren(id) on delete cascade,
  stopp           int not null,                 -- Index in touren.stopps
  card_id         text,                         -- Trello-Karte des Stopps (falls verknüpft)
  status          text not null check (status in ('erledigt', 'nicht_angetroffen', 'offen')),
  notiz           text,
  wer             text default (auth.jwt() ->> 'email'),
  zeit            timestamptz not null default now(),
  trello_gesendet timestamptz                   -- Kommentar auf der Trello-Karte geschrieben
);
create index if not exists tour_rueckmeldungen_tour on tour_rueckmeldungen(tour_id, zeit);

do $$
declare t text;
begin
  foreach t in array array['touren','tour_rueckmeldungen'] loop
    execute format('alter table %I enable row level security', t);
    execute format('drop policy if exists team_all on %I', t);
    execute format('create policy team_all on %I for all to authenticated using (is_team()) with check (is_team())', t);
    execute format('grant select, insert, update, delete on %I to authenticated', t);
    execute format('grant all on %I to service_role', t);
  end loop;
end $$;

-- Fortschritt live im Tourenplaner
do $$ begin
  alter publication supabase_realtime add table tour_rueckmeldungen;
exception when others then null; end $$;
