DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM app.policy_backup_0030 LOOP
    IF r.qual IS NOT NULL THEN EXECUTE format('ALTER POLICY %I ON %I.%I USING (%s)', r.policyname, r.schemaname, r.tablename, r.qual); END IF;
    IF r.with_check IS NOT NULL THEN EXECUTE format('ALTER POLICY %I ON %I.%I WITH CHECK (%s)', r.policyname, r.schemaname, r.tablename, r.with_check); END IF;
  END LOOP;
END $$;
DROP TABLE app.policy_backup_0030;
DROP FUNCTION app.visible_project_ids(), app.managed_project_ids(), app.writable_project_ids();
