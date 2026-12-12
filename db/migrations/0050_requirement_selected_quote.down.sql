DROP TRIGGER IF EXISTS requirements_selection_guard ON requirements;
DROP FUNCTION IF EXISTS app.requirement_selection_guard();
ALTER TABLE requirements DROP CONSTRAINT IF EXISTS requirements_selected_quote_fk;
DROP INDEX IF EXISTS requirements_selected_quote_idx;
ALTER TABLE requirements DROP COLUMN IF EXISTS selected_at, DROP COLUMN IF EXISTS selected_by, DROP COLUMN IF EXISTS selected_quote_id;
