-- Retire les droits de kbio_system / kbio_app dans cette base. Les rôles restent (globaux au serveur).
ALTER DEFAULT PRIVILEGES IN SCHEMA public, app REVOKE ALL ON TABLES FROM kbio_system;
ALTER DEFAULT PRIVILEGES IN SCHEMA public, app REVOKE ALL ON SEQUENCES FROM kbio_system;
ALTER DEFAULT PRIVILEGES IN SCHEMA public, app REVOKE ALL ON FUNCTIONS FROM kbio_system;
REVOKE ALL ON ALL TABLES IN SCHEMA public, app FROM kbio_system;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public, app FROM kbio_system;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public, app FROM kbio_system;
REVOKE USAGE ON SCHEMA public, app FROM kbio_system;
DO $$ BEGIN EXECUTE format('REVOKE CONNECT ON DATABASE %I FROM kbio_app', current_database()); END $$;
