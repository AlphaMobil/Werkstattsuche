-- GitHub lässt stündliche Zeitpläne oft ausfallen (CRM-Abgleich lief am 09.12. mittags gar nicht,
-- die Fallübersicht nur etwa zweimal am Tag). Deshalb stößt Supabase den Abgleich stündlich selbst an.
--
-- Einmalig im Supabase SQL-Editor ausführen:
--   1. Diese Datei.
--   2. Den GitHub-Token als Vault-Secret speichern (Token mit „Actions: Read and write“ auf AlphaMobil/Werkstattsuche,
--      z. B. derselbe wie FU_DISPATCH_TOKEN):
--        select vault.create_secret('<TOKEN>', 'github_dispatch_token');
create extension if not exists pg_cron;
create extension if not exists pg_net;

create or replace function public.crm_abgleich_starten() returns void
language plpgsql security definer set search_path = public, extensions as $$
declare t text;
begin
  select decrypted_secret into t from vault.decrypted_secrets where name = 'github_dispatch_token';
  if t is null then return; end if;
  perform net.http_post(
    url := 'https://api.github.com/repos/AlphaMobil/Werkstattsuche/actions/workflows/crm-sync.yml/dispatches',
    headers := jsonb_build_object('Authorization', 'Bearer ' || t, 'Accept', 'application/vnd.github+json',
                                  'X-GitHub-Api-Version', '2022-11-28', 'User-Agent', 'alpha-crm', 'Content-Type', 'application/json'),
    body := '{"ref":"main"}'::jsonb);
end $$;
revoke all on function public.crm_abgleich_starten() from public, anon, authenticated;

select cron.schedule('crm-abgleich', '41 * * * *', 'select public.crm_abgleich_starten()');
