-- Sicherheitsprüfung 16.12.: Hinweise des Supabase-Advisors
-- 1) Trigger-Funktion mit festem search_path (Advisor: function_search_path_mutable)
alter function public.touren_touch() set search_path = public;
-- 2) Trigger-Funktionen braucht niemand direkt aufzurufen
revoke execute on function public.touren_touch() from anon, public;
revoke execute on function public.werkstaetten_touch() from anon, public;
revoke execute on function public.crm_rechte_touch() from anon, public;
