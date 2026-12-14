-- Wiedervorlagen (nächster Schritt je Fall), Verlauf im Kundenkonto, Nachrichtenvorlagen
-- und das Zusammenführen doppelter Kundenkonten.
-- Alles nur für angemeldete Team-Mitglieder (is_team()), wie die übrigen CRM-Tabellen.

-- Nächster Schritt je Fall: höchstens einer pro Fall, „Erledigt“ löscht ihn und schreibt einen Verlaufseintrag
create table if not exists crm_wiedervorlagen (
  case_id      text primary key references cases(id) on delete cascade,
  aufgabe      text not null,
  faellig      date not null,
  wer          text,
  erstellt_von text default (auth.jwt() ->> 'email'),
  erstellt     timestamptz not null default now()
);
create index if not exists crm_wiedervorlagen_faellig on crm_wiedervorlagen(faellig);

-- Einträge aus dem CRM selbst (Nachrichten, Anrufe, Wiedervorlagen, Zusammenführungen)
create table if not exists crm_verlauf (
  id          bigint generated always as identity primary key,
  customer_id uuid references customers(id) on delete cascade,
  case_id     text references cases(id) on delete set null,
  art         text not null,          -- nachricht | anruf | wiedervorlage | erledigt | zusammengefuehrt
  text        text,
  wer         text default (auth.jwt() ->> 'email'),
  erstellt    timestamptz not null default now()
);
create index if not exists crm_verlauf_kunde on crm_verlauf(customer_id, erstellt desc);

-- Textvorlagen für WhatsApp und E-Mail; Platzhalter {name} {fahrzeug} {termin} {teil} {fall}
create table if not exists crm_vorlagen (
  id     uuid primary key default gen_random_uuid(),
  titel  text not null,
  betreff text,
  text   text not null,
  sort   int not null default 0
);

-- Paare, die jemand als „kein Duplikat“ markiert hat (a < b)
create table if not exists crm_keine_dubletten (
  a uuid not null references customers(id) on delete cascade,
  b uuid not null references customers(id) on delete cascade,
  wer text default (auth.jwt() ->> 'email'),
  erstellt timestamptz not null default now(),
  primary key (a, b)
);

do $$
declare t text;
begin
  foreach t in array array['crm_wiedervorlagen','crm_verlauf','crm_vorlagen','crm_keine_dubletten'] loop
    execute format('alter table %I enable row level security', t);
    execute format('drop policy if exists team_all on %I', t);
    execute format('create policy team_all on %I for all to authenticated using (is_team()) with check (is_team())', t);
    execute format('grant select, insert, update, delete on %I to authenticated', t);
    execute format('grant all on %I to service_role', t);
  end loop;
end $$;

insert into crm_vorlagen (titel, betreff, text, sort)
select * from (values
  ('Terminbestätigung', 'Ihr Termin bei Alpha-Mobil', E'Guten Tag {name},\n\nwir bestätigen Ihren Termin für Ihren {fahrzeug} am {termin}. Unser Techniker kommt zu Ihnen.\n\nViele Grüße\nIhr Alpha-Mobil-Team', 1),
  ('Ersatzteil ist da', 'Ihr Ersatzteil ist eingetroffen', E'Guten Tag {name},\n\n{teil} für Ihren {fahrzeug} ist eingetroffen. Wann passt es Ihnen für den Einbau?\n\nViele Grüße\nIhr Alpha-Mobil-Team', 2),
  ('Rückrufbitte', 'Bitte um Rückruf', E'Guten Tag {name},\n\nwir haben Sie leider nicht erreicht. Bitte rufen Sie uns kurz zurück, es geht um Ihren {fahrzeug}.\n\nViele Grüße\nIhr Alpha-Mobil-Team', 3),
  ('Auftrag erledigt', 'Ihr Auftrag ist abgeschlossen', E'Guten Tag {name},\n\ndie Arbeiten an Ihrem {fahrzeug} sind abgeschlossen. Vielen Dank für Ihr Vertrauen!\n\nViele Grüße\nIhr Alpha-Mobil-Team', 4)
) v(titel, betreff, text, sort)
where not exists (select 1 from crm_vorlagen);

-- Mögliche Dubletten: gleiche Telefonnummer, E-Mail, FIN oder gleicher Name mit gleicher PLZ
create or replace function crm_dubletten()
returns table (a uuid, b uuid, gruende text[], punkte int, name_passt boolean)
language sql stable security invoker set search_path = public as $$
  with k as (
    select id,
           nullif(regexp_replace(regexp_replace(coalesce(telefon, ''), '\D', '', 'g'), '^(0049|49)0*', '0'), '') as tel,
           nullif(lower(trim(email)), '') as mail,
           nullif(trim(regexp_replace(lower(coalesce(name, '')), '[^a-zäöüß ]', ' ', 'g')), '') as nm,
           nullif(substring(coalesce(plz, '') from '\d{5}'), '') as plz5
    from customers
  ),
  f as (
    select distinct customer_id,
           translate(upper(regexp_replace(fin, '[^A-Za-z0-9]', '', 'g')), 'OIQ', '010') as fin
    from vehicles where length(regexp_replace(coalesce(fin, ''), '[^A-Za-z0-9]', '', 'g')) >= 11
  ),
  p as (
    select x.id a, y.id b, 'Telefon' g, 2 w from k x join k y on x.tel = y.tel and x.id < y.id where length(x.tel) >= 7
    union all
    select x.id, y.id, 'E-Mail', 2 from k x join k y on x.mail = y.mail and x.id < y.id where x.mail like '%@%'
    union all
    select x.customer_id, y.customer_id, 'FIN', 3 from f x join f y on x.fin = y.fin and x.customer_id < y.customer_id
    union all
    select x.id, y.id, 'Name und PLZ', 1 from k x join k y on x.nm = y.nm and x.plz5 = y.plz5 and x.id < y.id where length(x.nm) >= 5
  ),
  s as (
    select d.a, d.b, array_agg(d.g order by d.g) gruende, sum(d.w)::int punkte
    from (select distinct * from p) d group by d.a, d.b
  )
  select s.a, s.b, s.gruende, s.punkte,
         exists (select 1 from unnest(string_to_array(ka.nm, ' ')) t1 join unnest(string_to_array(kb.nm, ' ')) t2 on t1 = t2 and length(t1) >= 3) as name_passt
  from s
  join k ka on ka.id = s.a
  join k kb on kb.id = s.b
  where not exists (select 1 from crm_keine_dubletten n where n.a = s.a and n.b = s.b)
  order by s.punkte desc, s.a
  limit 500
$$;
grant execute on function crm_dubletten() to authenticated;
revoke execute on function crm_dubletten() from public, anon;

-- Zwei Konten zusammenführen. p_felder: gewählte Stammdaten (name, firma, strasse, plz, ort, telefon, email).
-- Alle Fälle beider Konten werden fest (zuordnung = manuell) dem behaltenen Konto zugeordnet, damit der
-- stündliche Trello-Abgleich sie nicht wieder trennt. Merkmale (Telefon, E-Mail, FIN) wandern mit, damit
-- neue Karten im behaltenen Konto landen.
create or replace function crm_zusammenfuehren(p_behalten uuid, p_weg uuid, p_felder jsonb default '{}'::jsonb)
returns void language plpgsql security definer set search_path = public as $$
declare
  weg customers%rowtype;
begin
  if not is_team() then raise exception 'Kein Zugriff'; end if;
  if p_behalten = p_weg then raise exception 'Zweimal dasselbe Konto'; end if;
  select * into weg from customers where id = p_weg;
  if not found or not exists (select 1 from customers where id = p_behalten) then raise exception 'Konto nicht gefunden'; end if;

  update customers c set
    name    = coalesce(p_felder ->> 'name', c.name),
    firma   = coalesce(p_felder ->> 'firma', c.firma),
    strasse = coalesce(p_felder ->> 'strasse', c.strasse),
    plz     = coalesce(p_felder ->> 'plz', c.plz),
    ort     = coalesce(p_felder ->> 'ort', c.ort),
    telefon = coalesce(p_felder ->> 'telefon', c.telefon),
    email   = coalesce(p_felder ->> 'email', c.email),
    notiz   = nullif(concat_ws(E'\n\n', nullif(c.notiz, ''), nullif(weg.notiz, '')), ''),
    manuell = true,
    aktualisiert = now()
  where c.id = p_behalten;

  update cases set customer_id = p_behalten, zuordnung = 'manuell' where customer_id in (p_behalten, p_weg);
  update vehicles v set customer_id = p_behalten
    where v.customer_id = p_weg
      and not exists (select 1 from vehicles w where w.customer_id = p_behalten and w.schluessel = v.schluessel);
  update customer_keys set customer_id = p_behalten where customer_id = p_weg;
  update crm_verlauf set customer_id = p_behalten where customer_id = p_weg;
  delete from crm_keine_dubletten where a = p_weg or b = p_weg;

  insert into crm_verlauf (customer_id, art, text)
  values (p_behalten, 'zusammengefuehrt', 'Konto ' || weg.kunden_nr || ' (' || coalesce(weg.name, weg.firma, 'ohne Namen') || ') übernommen');

  delete from customers where id = p_weg;
end $$;
grant execute on function crm_zusammenfuehren(uuid, uuid, jsonb) to authenticated;
revoke execute on function crm_zusammenfuehren(uuid, uuid, jsonb) from public, anon;
