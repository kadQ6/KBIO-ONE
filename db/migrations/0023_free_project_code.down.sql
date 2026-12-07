ALTER TABLE projects DROP CONSTRAINT IF EXISTS projects_code_check;
-- NOT VALID : les codes libres déjà saisis restent en place ; seules les nouvelles écritures sont contrôlées.
ALTER TABLE projects ADD CONSTRAINT projects_code_check CHECK (code ~ '^[A-Z0-9][A-Z0-9_.-]{1,39}$') NOT VALID;
