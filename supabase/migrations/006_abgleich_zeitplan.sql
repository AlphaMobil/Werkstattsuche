-- GitHub lässt stündliche Zeitpläne oft ausfallen (CRM-Abgleich und Fallübersicht laufen nur unregelmäßig).
-- Deshalb stößt Supabase beide Abläufe stündlich selbst per workflow_dispatch an.
--
-- Einmalig im Supabase SQL-Editor ausführen:
--   1. Diese Datei.
--   2. Den GitHub-Token als Vault-Secret speichern (fine-grained Token, nur Repo AlphaMobil/Werkstattsuche,
--      Berechtigung „Actions: Read and write“; z. B. derselbe wie FU_DISPATCH_TOKEN):
--        select vault.create_secret('<TOKEN>', 'github_dispatch_token');
-- Ohne Secret tut der Job nichts.
create extension if not exists pg_cron;
create extension if not exists pg_net;

create or replace function public.github_ablauf_starten(p_workflow text) returns void
language plpgsql security definer set search_path = public, extensions as $$
declare t text;
begin
  select decrypted_secret into t from vault.decrypted_secrets where name = 'github_dispatch_token';
  if t is null then return; end if;
  perform net.http_post(
    url := 'https://api.github.com/repos/AlphaMobil/Werkstattsuche/actions/workflows/' || p_workflow || '/dispatches',
    headers := jsonb_build_object('Authorization', 'Bearer ' || t, 'Accept', 'application/vnd.github+json',
                                  'X-GitHub-Api-Version', '2022-11-28', 'User-Agent', 'alpha-crm', 'Content-Type', 'application/json'),
    body := '{"ref":"main"}'::jsonb);
end $$;
revoke all on function public.github_ablauf_starten(text) from public, anon, authenticated;

select cron.schedule('crm-abgleich', '41 * * * *', $c$select public.github_ablauf_starten('crm-sync.yml')$c$);
select cron.schedule('falluebersicht', '18 * * * *', $c$select public.github_ablauf_starten('falluebersicht.yml')$c$);
