-- Audit 2026-12 — K'Inbox : plusieurs traitements du MÊME type par élément (ex. deux factures dans un même message, deux actions).
-- Le dédoublonnage ne porte plus sur le type mais sur chaque envoi de formulaire : jeton client unique (double clic / renvoi = ignoré).
ALTER TABLE inbox_outcomes ADD COLUMN client_token uuid NOT NULL DEFAULT gen_random_uuid();
ALTER TABLE inbox_outcomes DROP CONSTRAINT inbox_outcomes_inbox_item_id_outcome_key;
ALTER TABLE inbox_outcomes ADD CONSTRAINT inbox_outcomes_item_token_key UNIQUE (inbox_item_id, client_token);
CREATE INDEX inbox_outcomes_item_idx ON inbox_outcomes (inbox_item_id, outcome);
