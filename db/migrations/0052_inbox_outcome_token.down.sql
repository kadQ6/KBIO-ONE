-- Retour arrière refusé s'il existe plusieurs traitements du même type (aucune fiche n'est supprimée silencieusement).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM inbox_outcomes GROUP BY inbox_item_id, outcome HAVING count(*) > 1) THEN
    RAISE EXCEPTION 'Retour arrière 0052 impossible : des éléments K''Inbox ont plusieurs traitements du même type';
  END IF;
END $$;
DROP INDEX IF EXISTS inbox_outcomes_item_idx;
ALTER TABLE inbox_outcomes DROP CONSTRAINT IF EXISTS inbox_outcomes_item_token_key;
ALTER TABLE inbox_outcomes ADD CONSTRAINT inbox_outcomes_inbox_item_id_outcome_key UNIQUE (inbox_item_id, outcome);
ALTER TABLE inbox_outcomes DROP COLUMN IF EXISTS client_token;
