-- Werkstätten: Lesen weiter für alle Team-Mitglieder (Werkstattsuche auf der PLZ-Karte),
-- Anlegen/Bearbeiten/Löschen nur noch für die Werkstatt-Verwaltung (nn@alpha-mobil.com).

create or replace function is_werkstatt_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(lower(auth.jwt() ->> 'email') in ('nn@alpha-mobil.com'), false)
$$;
revoke execute on function is_werkstatt_admin() from public, anon;
grant execute on function is_werkstatt_admin() to authenticated;

drop policy if exists team_write on werkstaetten;
drop policy if exists admin_insert on werkstaetten;
drop policy if exists admin_update on werkstaetten;
drop policy if exists admin_delete on werkstaetten;
create policy admin_insert on werkstaetten for insert to authenticated with check (is_werkstatt_admin());
create policy admin_update on werkstaetten for update to authenticated using (is_werkstatt_admin()) with check (is_werkstatt_admin());
create policy admin_delete on werkstaetten for delete to authenticated using (is_werkstatt_admin());
