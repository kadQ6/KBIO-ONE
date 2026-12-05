-- Lot 7 : index des clés étrangères filtrées (« mes » éléments, responsables) et des purges planifiées.
-- Les colonnes d'audit (created_by, validated_by…) restent sans index : jamais filtrées.
CREATE INDEX IF NOT EXISTS actions_owner_idx        ON actions (owner_id) WHERE owner_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS risks_owner_idx          ON risks (owner_id) WHERE owner_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS milestones_owner_idx     ON milestones (owner_id) WHERE owner_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS projects_manager_idx     ON projects (manager_id) WHERE manager_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS opportunities_owner_idx  ON opportunities (owner_id) WHERE owner_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS interventions_lead_idx   ON interventions (lead_id) WHERE lead_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS expenses_employee_idx    ON expenses (employee_id) WHERE employee_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS inbox_items_owner_idx    ON inbox_items (owner_id);
CREATE INDEX IF NOT EXISTS email_drafts_owner_idx   ON email_drafts (owner_id);
CREATE INDEX IF NOT EXISTS connections_user_idx     ON connections (user_id) WHERE user_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS ai_runs_user_idx         ON ai_runs (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS sessions_expires_idx     ON sessions (expires_at);
CREATE INDEX IF NOT EXISTS login_attempts_created_idx ON login_attempts (created_at);
CREATE INDEX IF NOT EXISTS invitations_expires_idx  ON invitations (expires_at) WHERE accepted_at IS NULL;
