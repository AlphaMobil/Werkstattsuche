-- Ersatzteile, die der Abgleich aus den Trello-Kommentaren erkennt (tools/crm/teile.py).
-- Wird bei jedem Abgleich komplett neu ausgewertet; nur lesbar fürs Team.
create table if not exists case_parts (
  id         text primary key,                 -- <Kommentar-ID>:<laufende Nr.>
  case_id    text not null references cases(id) on delete cascade,
  work_id    text,                             -- Kommentar in case_work
  teil       text not null,
  menge      int,
  status     text,                             -- ausgebucht | verbaut | versendet | bestellt | benötigt
  lf         text,                             -- Lieferschein-Nr.
  re         text,                             -- Rechnungs-Nr.
  umlagerung text,
  satz       text,                             -- Satz aus dem Kommentar, aus dem das Teil stammt
  datum      timestamptz,
  synced_at  timestamptz not null default now()
);
create index if not exists case_parts_case on case_parts(case_id);
create index if not exists case_parts_synced on case_parts(synced_at);
alter table case_parts enable row level security;
drop policy if exists team_read on case_parts;
create policy team_read on case_parts for select to authenticated using (is_team());
grant select on case_parts to authenticated;
grant all on case_parts to service_role;
