UPDATE inbox_items SET status = 'a_traiter' WHERE status = 'traite';
ALTER TABLE inbox_items DROP CONSTRAINT inbox_items_traite_check, DROP CONSTRAINT inbox_items_created_check,
  DROP COLUMN created_id, DROP COLUMN created_kind, DROP COLUMN outcome;
ALTER TABLE inbox_items DROP CONSTRAINT inbox_items_status_check;
ALTER TABLE inbox_items ADD CONSTRAINT inbox_items_status_check CHECK (status IN ('a_traiter','rattache','ignore'));
