-- 004: Board-Filter wie in der Team-Übersicht
-- Auswertung nach denselben Regeln wie die Team-Übersicht (index.html):
-- * gezählt werden nur Karten mit PLZ im Titel (ohne PLZ = Info-Karte)
-- * offen = nicht archiviert, nicht als erledigt abgehakt, nicht in einer ausgeschlossenen Liste
--   (TRELLO_EXCLUDED_LIST_RE: erledigt, fertig, storniert, gesperrt, keine Rückmeldung, keine Reaktion,
--    Kb an Kd, abgelehnt, Rechnung schreiben)
-- * überfällig = Fälligkeit überschritten ODER seit 6+ Wochen (42 Tage) im System
-- * ohne Bewegung = 7+ Tage keine Aktivität
-- p_boards: nur diese Trello-Boards (IDs oder Kurzlinks) zählen, wie die Team-Übersicht; leer = alle
drop function if exists public.crm_stats();
create or replace function public.crm_stats(p_boards text[] default null) returns json
language sql stable security invoker set search_path = public as $$
with c as (
  select *, (not archiviert and not coalesce(faellig_erledigt, false)
             and coalesce(liste, '') !~* 'erledigt|fertig|storniert|gesperrt|keine\s*r(ü|ue)ckmeldung|keine\s*reaktion|kb\s*an\s*kd|abgelehnt|rechnung\s*schreiben') as ist_offen
  from cases where titel ~ '\y\d{5}\y'
    and (p_boards is null or partner_id in (select id from partners where id = any(p_boards) or short_link = any(p_boards)))
)
select json_build_object(
  'stand', (select value from sync_state where key = 'letzter_abgleich'),
  'partner', (select coalesce(json_agg(t order by t.gesamt desc), '[]') from (
      select p.name, count(*) gesamt, count(*) filter (where c.ist_offen) offen,
             count(*) filter (where not c.ist_offen and c.status <> 'geschlossen') erledigt,
             count(*) filter (where not c.ist_offen and c.status = 'geschlossen') geschlossen,
             count(*) filter (where c.angelegt >= now() - interval '30 days') neu30
      from c join partners p on p.id = c.partner_id group by p.name) t),
  'monate', (select coalesce(json_agg(t order by t.m), '[]') from (
      select to_char(date_trunc('month', angelegt), 'YYYY-MM') m, count(*) neu, count(*) filter (where not ist_offen) abgeschlossen
      from c where angelegt >= date_trunc('month', now()) - interval '11 months' group by 1) t),
  'region', (select coalesce(json_agg(t order by t.r), '[]') from (
      select left(plz, 1) r, count(*) n from customers where plz ~ '^\d{5}$' group by 1) t),
  'status', json_build_object('offen', (select count(*) from c where ist_offen),
      'erledigt', (select count(*) from c where not ist_offen and status <> 'geschlossen'),
      'geschlossen', (select count(*) from c where not ist_offen and status = 'geschlossen')),
  'alter', (select json_build_object(
      'w2', count(*) filter (where angelegt > now() - interval '14 days'),
      'w6', count(*) filter (where angelegt <= now() - interval '14 days' and angelegt > now() - interval '42 days'),
      'w13', count(*) filter (where angelegt <= now() - interval '42 days' and angelegt > now() - interval '91 days'),
      'alt', count(*) filter (where angelegt <= now() - interval '91 days')) from c where ist_offen),
  'ueberfaellig', (select count(*) from c where ist_offen and ((faellig < now()) or angelegt <= now() - interval '42 days')),
  'ohne_bewegung', (select count(*) from c where ist_offen and letzte_aktivitaet < now() - interval '7 days'),
  'listen', (select coalesce(json_agg(t), '[]') from (
      select liste, count(*) n from c where ist_offen group by 1 order by 2 desc limit 8) t),
  'kunden', (select count(*) from customers),
  'verteilung', (select json_build_object('f1', count(*) filter (where n = 1), 'f2', count(*) filter (where n = 2),
      'f3', count(*) filter (where n = 3), 'f4', count(*) filter (where n >= 4)) from (
      select customer_id, count(*) n from cases where customer_id is not null group by 1) x),
  'dauer_tage', (select round(avg(extract(epoch from (letzte_aktivitaet - angelegt)) / 86400)::numeric, 1)
      from c where status = 'erledigt' and angelegt > now() - interval '180 days'),
  'ohne_konto', (select count(*) from cases where customer_id is null),
  'ohne_konto_offen', (select count(*) from c where customer_id is null and ist_offen)
);
$$;
revoke execute on function public.crm_stats(text[]) from public, anon;
grant execute on function public.crm_stats(text[]) to authenticated, service_role;
