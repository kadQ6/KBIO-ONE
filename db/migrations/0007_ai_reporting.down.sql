ALTER TABLE inbox_items DROP COLUMN IF EXISTS ai_run_id, DROP COLUMN IF EXISTS ai_extraction;
DROP TABLE IF EXISTS project_reports, ai_runs, ai_settings CASCADE;
DROP FUNCTION IF EXISTS app.report_guard(), app.ai_settings_guard(), app.ai_month_tokens(uuid);
ALTER TABLE risks DROP CONSTRAINT IF EXISTS risks_source_activity_fk;
ALTER TABLE risks DROP COLUMN IF EXISTS source_activity_id;
