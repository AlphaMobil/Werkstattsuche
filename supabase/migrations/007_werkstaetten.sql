-- Werkstätten (Servicepartner-Netz) – vorher Blatt „Werkstätten“ der Google-Tabelle.
-- Werkstattsuche (PLZ-Karte) und Tourenplaner lesen nur noch hier, gepflegt wird im CRM unter „Werkstätten“.
-- Zugriff nur für angemeldete Team-Mitglieder (is_team()), wie die übrigen CRM-Tabellen.

create table if not exists werkstaetten (
  id           uuid primary key default gen_random_uuid(),
  kundennr     text unique,                 -- Kundennummer aus JTL
  status       text,                        -- „Label“, z. B. „Aktiv, Nur Telefon, Eingetragen 2L“
  firma        text,
  nachname     text,
  vorname      text,
  telefon      text,
  mobil        text,
  email        text,
  fax          text,
  strasse      text,
  plz          text,
  ort          text,
  land         text default 'Deutschland',
  kundengruppe text default 'Werkstatt/Händler',
  notiz        text,
  lat          double precision,
  lon          double precision,
  geo_adresse  text,                        -- Adresse, zu der lat/lon ermittelt wurden
  erstellt     timestamptz not null default now(),
  aktualisiert timestamptz not null default now(),
  geaendert_von text
);
create index if not exists werkstaetten_plz on werkstaetten(plz);

create or replace function werkstaetten_touch() returns trigger
language plpgsql set search_path = public as $$
begin
  new.aktualisiert := now();
  new.geaendert_von := coalesce(auth.jwt() ->> 'email', new.geaendert_von);
  return new;
end $$;
drop trigger if exists werkstaetten_touch on werkstaetten;
create trigger werkstaetten_touch before insert or update on werkstaetten
  for each row execute function werkstaetten_touch();

alter table werkstaetten enable row level security;
drop policy if exists team_read on werkstaetten;
create policy team_read on werkstaetten for select to authenticated using (is_team());
drop policy if exists team_write on werkstaetten;
create policy team_write on werkstaetten for all to authenticated using (is_team()) with check (is_team());

grant select, insert, update, delete on werkstaetten to authenticated;
grant all on werkstaetten to service_role;
