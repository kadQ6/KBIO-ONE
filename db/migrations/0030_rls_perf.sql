-- Performance RLS (audit 2026-12-10) : les fonctions d'accès étaient réévaluées pour chaque ligne (appartenance relue dans
-- `memberships`, projets visibles recalculés) : ~0,5 ms par ligne, 4 s pour compter le journal d'audit.
-- Mêmes règles, évaluées une fois par requête : les policies sont réécrites pour que
--  * les tests de rôle / d'identité soient des sous-SELECT non corrélés (calculés une fois) ;
--  * l'accès projet compare l'identifiant à des ensembles calculés une fois (`visible_project_ids` = ancien project_ok,
--    `managed_project_ids` = branche chef de projet de project_manage_ok, `writable_project_ids` = de project_write_ok).
-- Les fonctions app.project_ok, fin_read, … restent inchangées (utilisées par les déclencheurs et fonctions métier).
-- Les policies d'origine sont conservées dans app.policy_backup_0030 pour le retour arrière.

CREATE FUNCTION app.visible_project_ids() RETURNS uuid[] LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, app AS $$
  -- = app.project_ok(t, p) pour le tenant courant ; restriction d'entités (app.entity_ok) lue une seule fois
  WITH me AS MATERIALIZED (SELECT app.current_user_id() AS uid, app.current_tenant_id() AS tid, app.is_member() AS mem, app.is_global_reader() AS gr),
  ents AS MATERIALIZED (SELECT array_agg(x.legal_entity_id) AS ids FROM membership_entities x JOIN memberships m ON m.id = x.membership_id, me
    WHERE m.user_id = me.uid AND m.tenant_id = me.tid)
  SELECT coalesce(array_agg(pr.id), '{}') FROM projects pr, me, ents
  WHERE pr.tenant_id = me.tid AND me.mem AND (
    (me.gr AND (pr.legal_entity_id IS NULL OR ents.ids IS NULL OR pr.legal_entity_id = ANY (ents.ids)))
    OR pr.manager_id = me.uid
    OR EXISTS (SELECT 1 FROM project_members pm WHERE pm.project_id = pr.id AND pm.user_id = me.uid))
$$;
CREATE FUNCTION app.managed_project_ids() RETURNS uuid[] LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, app AS $$
  SELECT coalesce(array_agg(DISTINCT x.id), '{}') FROM (
    SELECT pr.id FROM projects pr WHERE pr.tenant_id = app.current_tenant_id() AND pr.manager_id = app.current_user_id()
    UNION ALL
    SELECT pm.project_id FROM project_members pm WHERE pm.user_id = app.current_user_id() AND pm.project_role = 'responsable') x
$$;
CREATE FUNCTION app.writable_project_ids() RETURNS uuid[] LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, app AS $$
  SELECT coalesce(array_agg(DISTINCT x.id), '{}') FROM (
    SELECT pr.id FROM projects pr WHERE pr.tenant_id = app.current_tenant_id() AND pr.manager_id = app.current_user_id()
    UNION ALL
    SELECT pm.project_id FROM project_members pm WHERE pm.user_id = app.current_user_id() AND pm.project_role <> 'observateur') x
$$;
REVOKE ALL ON FUNCTION app.visible_project_ids(), app.managed_project_ids(), app.writable_project_ids() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.visible_project_ids(), app.managed_project_ids(), app.writable_project_ids() TO app_authenticated;

CREATE TABLE app.policy_backup_0030 AS SELECT schemaname, tablename, policyname, qual, with_check FROM pg_policies WHERE schemaname = 'public';

CREATE FUNCTION app.rls_rewrite_0030(e text) RETURNS text LANGUAGE plpgsql IMMUTABLE AS $f$
DECLARE
  -- (T, P) : tenant (colonne) et projet (colonne ou app.x_project(...))
  a text := '\(([\w.]+), ((?:app\.\w+\([^()]*\))|[\w.]+)\)';
  vis text := ' = ANY ((SELECT app.visible_project_ids())::uuid[])';
  man text := ' = ANY ((SELECT app.managed_project_ids())::uuid[])';
  wr text := ' = ANY ((SELECT app.writable_project_ids())::uuid[])';
  base text := '(app.tenant_ok(\1) AND (\2)' || vis;
  mng text := '((SELECT app.has_role(''admin'', ''direction'')) OR ((SELECT app.has_role(''chef_projet'')) AND (\2)' || man || '))';
  wrt text := '(SELECT app.can_write()) AND ((SELECT app.has_role(''admin'', ''direction'')) OR (\2)' || wr || ')';
BEGIN
  IF e IS NULL THEN RETURN NULL; END IF;
  -- 1. appels sans argument et tests de rôle : une évaluation par requête
  e := regexp_replace(e, 'app\.(\w+)\(\)', '(SELECT app.\1())', 'g');
  e := regexp_replace(e, 'app\.has_role\((VARIADIC ARRAY\[[^\]]*\])\)', '(SELECT app.has_role(\1))', 'g');
  -- 2. accès projet
  e := regexp_replace(e, 'app\.project_manage_ok' || a, base || ' AND ' || mng || ')', 'g');
  e := regexp_replace(e, 'app\.project_write_ok' || a, base || ' AND ' || wrt || ')', 'g');
  e := regexp_replace(e, 'app\.project_ok' || a, base || ')', 'g');
  e := regexp_replace(e, 'app\.fin_read' || a, base || ' AND ((SELECT app.has_role(''admin'', ''direction'', ''finance'')) OR ' || mng || '))', 'g');
  e := regexp_replace(e, 'app\.fin_write' || a, base || ' AND (SELECT app.has_role(''admin'', ''finance'')))', 'g');
  e := regexp_replace(e, 'app\.pur_read' || a, base || ' AND (SELECT app.has_role(''admin'', ''direction'', ''chef_projet'', ''finance'', ''lecture'')))', 'g');
  e := regexp_replace(e, 'app\.pur_write' || a, base || ' AND ((SELECT app.has_role(''admin'', ''direction'', ''finance'')) OR ((SELECT app.has_role(''chef_projet'')) AND ' || wrt || ')))', 'g');
  -- 3. appartenance au tenant
  e := regexp_replace(e, 'app\.tenant_ok\(([\w.]+)\)', '(\1 = (SELECT app.current_tenant_id()) AND (SELECT app.is_member()))', 'g');
  RETURN e;
END $f$;

DO $$
DECLARE r record; q text; c text;
BEGIN
  FOR r IN SELECT * FROM app.policy_backup_0030 LOOP
    q := app.rls_rewrite_0030(r.qual); c := app.rls_rewrite_0030(r.with_check);
    IF q IS DISTINCT FROM r.qual THEN EXECUTE format('ALTER POLICY %I ON %I.%I USING (%s)', r.policyname, r.schemaname, r.tablename, q); END IF;
    IF c IS DISTINCT FROM r.with_check THEN EXECUTE format('ALTER POLICY %I ON %I.%I WITH CHECK (%s)', r.policyname, r.schemaname, r.tablename, c); END IF;
  END LOOP;
END $$;
DROP FUNCTION app.rls_rewrite_0030(text);

