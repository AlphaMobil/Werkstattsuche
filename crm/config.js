/* Supabase-Zugang für das CRM. Der anon-Schlüssel ist öffentlich und darf im Repo stehen:
 * Daten gibt die Datenbank nur an angemeldete Team-Mitglieder heraus (Row Level Security).
 * Den service_role-Schlüssel NIE hier eintragen – der gehört nur in die GitHub-Secrets. */
window.AM_SUPABASE = {
  url: '',
  anonKey: ''
};
