-- Rôles de connexion séparés (audit 2026-12-10, lot D / S3). En production, l'application se connectait avec le
-- propriétaire (superutilisateur dans l'image Postgres) : une erreur de code hors du rôle restreint donnait un accès total.
--   kbio_system : NOLOGIN, BYPASSRLS, NON propriétaire ; lecture/écriture des données (aucun DDL). Chemin « système »
--                 (authentification, jobs, maintenance), pris par runAsSystem via SET LOCAL ROLE.
--   kbio_app    : rôle de connexion de l'application (LOGIN et mot de passe posés au déploiement, hors dépôt) ;
--                 NOSUPERUSER, NOBYPASSRLS, NOINHERIT : sans SET ROLE, il ne lit rien ; il ne peut prendre que
--                 app_authenticated (RLS) ou kbio_system.
-- Les rôles sont globaux au serveur : créés s'ils manquent (création de kbio_system réservée à un superutilisateur,
-- cas du propriétaire dans l'image Postgres et en CI ; en local, voir docs/DEPLOYMENT.md). Le retour arrière retire
-- les droits dans cette base sans supprimer les rôles (partagés entre bases).
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'kbio_system') THEN
    CREATE ROLE kbio_system NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE BYPASSRLS;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'kbio_app') THEN
    CREATE ROLE kbio_app NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOINHERIT;
  END IF;
  -- Le propriétaire doit pouvoir prendre kbio_system (runAsSystem passe toujours par ce rôle, quel que soit le compte connecté)
  IF NOT pg_has_role(current_user, 'kbio_system', 'MEMBER') THEN
    EXECUTE format('GRANT kbio_system TO %I', current_user);
  END IF;
  IF NOT pg_has_role('kbio_app', 'app_authenticated', 'MEMBER') THEN GRANT app_authenticated TO kbio_app; END IF;
  IF NOT pg_has_role('kbio_app', 'kbio_system', 'MEMBER') THEN GRANT kbio_system TO kbio_app; END IF;
END $$;

-- Connexion à cette base uniquement
DO $$ BEGIN EXECUTE format('GRANT CONNECT ON DATABASE %I TO kbio_app', current_database()); END $$;

GRANT USAGE ON SCHEMA public, app TO kbio_system;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public, app TO kbio_system;
GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA public, app TO kbio_system;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public, app TO kbio_system;
-- Journal d'audit : ajout seulement (le déclencheur audit_events_immutable bloque déjà toute modification)
REVOKE UPDATE, DELETE ON audit_events FROM kbio_system;
-- Tables et fonctions créées plus tard par le propriétaire (migrations suivantes)
ALTER DEFAULT PRIVILEGES IN SCHEMA public, app GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO kbio_system;
ALTER DEFAULT PRIVILEGES IN SCHEMA public, app GRANT USAGE, SELECT, UPDATE ON SEQUENCES TO kbio_system;
ALTER DEFAULT PRIVILEGES IN SCHEMA public, app GRANT EXECUTE ON FUNCTIONS TO kbio_system;
