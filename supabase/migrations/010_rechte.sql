-- Rechte pro E-Mail (Admin-Bereich). Ersetzt die hart kodierten Sonderrechte für nn@alpha-mobil.com.
-- Rechte = Menüpunkte: plz, dashboard, customers, schnellaktionen, werkstaetten, cases, tour.
-- Zeile mit email '*' = Standard für alle Team-Adressen ohne eigene Zeile.
-- Admins sehen alles und verwalten die Rechte. nn@alpha-mobil.com ist immer Admin (Schutz vor Aussperren).

create table if not exists crm_rechte (
  email         text primary key check (email = lower(trim(email)) and email <> ''),
  name          text,
  rechte        text[] not null default '{}',
  admin         boolean not null default false,
  aktualisiert  timestamptz not null default now(),
  geaendert_von text
);
alter table crm_rechte enable row level security;
grant select, insert, update, delete on crm_rechte to authenticated;
grant all on crm_rechte to service_role;

create or replace function crm_rechte_touch() returns trigger
language plpgsql set search_path = public as $$
begin
  new.aktualisiert := now();
  new.geaendert_von := coalesce(auth.jwt() ->> 'email', new.geaendert_von);
  return new;
end $$;
drop trigger if exists crm_rechte_touch on crm_rechte;
create trigger crm_rechte_touch before insert or update on crm_rechte
  for each row execute function crm_rechte_touch();

create or replace function ist_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(
    lower(auth.jwt() ->> 'email') = 'nn@alpha-mobil.com'
    or exists (select 1 from crm_rechte r where r.email = lower(auth.jwt() ->> 'email') and r.admin),
    false)
$$;

-- Team = Alpha-Mobil-Adresse, Eintrag in team_members oder eigene Zeile in den Rechten
create or replace function is_team() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(
    lower(auth.jwt() ->> 'email') like '%@alpha-mobil.com'
    or exists (select 1 from team_members t where lower(t.email) = lower(auth.jwt() ->> 'email'))
    or exists (select 1 from crm_rechte r where r.email = lower(auth.jwt() ->> 'email')),
    false)
$$;

create or replace function meine_rechte() returns text[]
language sql stable security definer set search_path = public as $$
  select case
    when ist_admin() then array['plz','dashboard','customers','schnellaktionen','werkstaetten','cases','tour','admin']
    when not is_team() then '{}'::text[]
    else coalesce(
      (select rechte from crm_rechte where email = lower(auth.jwt() ->> 'email')),
      (select rechte from crm_rechte where email = '*'),
      '{}'::text[])
  end
$$;

create or replace function hat_recht(p_recht text) returns boolean
language sql stable security definer set search_path = public as $$
  select p_recht = any(meine_rechte())
$$;

revoke execute on function ist_admin(), meine_rechte(), hat_recht(text) from public, anon;
grant execute on function ist_admin(), meine_rechte(), hat_recht(text) to authenticated;

-- Rechte-Tabelle: nur Admins
drop policy if exists admin_all on crm_rechte;
create policy admin_all on crm_rechte for all to authenticated
  using ((select ist_admin())) with check ((select ist_admin()));

-- Angemeldete Nutzer (für die Liste im Admin-Bereich, nur Admins)
create or replace function crm_nutzer() returns table (email text, zuletzt timestamptz, angelegt timestamptz)
language sql stable security definer set search_path = public, auth as $$
  select lower(u.email)::text, u.last_sign_in_at, u.created_at from auth.users u
  where ist_admin() and u.email is not null order by 1
$$;
revoke execute on function crm_nutzer() from public, anon;
grant execute on function crm_nutzer() to authenticated;

-- Startwerte: Standard = bisheriger Stand fürs Team; Nick = Admin
insert into crm_rechte (email, name, rechte, admin) values
  ('*', 'Standard für alle anderen', array['plz','dashboard','customers','cases','tour'], false),
  ('nn@alpha-mobil.com', null, array['plz','dashboard','customers','schnellaktionen','werkstaetten','cases','tour'], true)
on conflict (email) do nothing;

-- Kundendaten: nur mit Recht „Kunden“
do $$ declare t text; begin
  foreach t in array array['customers','vehicles','cases','case_work','case_parts','customer_keys'] loop
    execute format('drop policy if exists team_read on %I', t);
    execute format('create policy team_read on %I for select to authenticated using ((select hat_recht(''customers'')))', t);
  end loop;
  foreach t in array array['customers','vehicles'] loop
    execute format('drop policy if exists team_write on %I', t);
    execute format('create policy team_write on %I for all to authenticated using ((select hat_recht(''customers''))) with check ((select hat_recht(''customers'')))', t);
  end loop;
  foreach t in array array['crm_verlauf','crm_vorlagen','crm_wiedervorlagen','crm_keine_dubletten'] loop
    execute format('drop policy if exists team_all on %I', t);
    execute format('create policy team_all on %I for all to authenticated using ((select hat_recht(''customers''))) with check ((select hat_recht(''customers'')))', t);
  end loop;
end $$;
drop policy if exists team_assign on cases;
create policy team_assign on cases for update to authenticated
  using ((select hat_recht('customers'))) with check ((select hat_recht('customers')));

-- Werkstätten: Lesen für PLZ-Karte oder Werkstätten, Schreiben nur mit Recht „Werkstätten“
create or replace function is_werkstatt_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select hat_recht('werkstaetten')
$$;
drop policy if exists team_read on werkstaetten;
create policy team_read on werkstaetten for select to authenticated
  using ((select hat_recht('plz')) or (select hat_recht('werkstaetten')));

-- Zusammenführen von Dubletten: nur mit Recht „Kunden“
do $$ begin
  execute replace(pg_get_functiondef('public.crm_zusammenfuehren(uuid,uuid,jsonb)'::regprocedure),
    'if not is_team() then', 'if not hat_recht(''customers'') then');
end $$;

-- Auswertung (Dashboard und Kunden): Funktion läuft mit Rechteprüfung, Rohdaten bleiben geschützt
do $$ begin
  if not exists (select 1 from pg_proc where proname = 'crm_stats_daten') then
    alter function public.crm_stats(text[]) rename to crm_stats_daten;
  end if;
end $$;
revoke execute on function public.crm_stats_daten(text[]) from public, anon, authenticated;
create or replace function public.crm_stats(p_boards text[] default null) returns json
language plpgsql stable security definer set search_path = public as $$
begin
  if not (hat_recht('dashboard') or hat_recht('customers')) then raise exception 'Kein Zugriff'; end if;
  return crm_stats_daten(p_boards);
end $$;
revoke execute on function public.crm_stats(text[]) from public, anon;
grant execute on function public.crm_stats(text[]) to authenticated, service_role;
