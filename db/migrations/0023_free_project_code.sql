-- Code projet libre (2026-12-07, retour utilisateur) : toutes les formes acceptées (minuscules, espaces, accents,
-- ponctuation), ex. « Novair - Som ». Seules contraintes conservées : non vide, 100 caractères max, unique par espace.
DO $$
DECLARE c record;
BEGIN
  FOR c IN SELECT con.conname FROM pg_constraint con
    JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = ANY (con.conkey)
    WHERE con.conrelid = 'public.projects'::regclass AND con.contype = 'c' AND a.attname = 'code'
  LOOP
    EXECUTE format('ALTER TABLE public.projects DROP CONSTRAINT %I', c.conname);
  END LOOP;
END $$;
ALTER TABLE projects ADD CONSTRAINT projects_code_check CHECK (length(btrim(code)) BETWEEN 1 AND 100);
