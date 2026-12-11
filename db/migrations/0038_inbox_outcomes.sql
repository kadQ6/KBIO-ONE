-- 2026-12-11 — K'Inbox : issue validée par l'utilisateur et fiche créée dans le module concerné (plus de double saisie).
ALTER TABLE inbox_items DROP CONSTRAINT inbox_items_status_check;
ALTER TABLE inbox_items ADD CONSTRAINT inbox_items_status_check CHECK (status IN ('a_traiter','rattache','traite','ignore'));
ALTER TABLE inbox_items
  ADD COLUMN outcome text CHECK (outcome IN ('prospect','devis_fournisseur','facture','action_projet','rapport_technique','depense')),
  ADD COLUMN created_kind text CHECK (created_kind IN ('opportunity','supplier_quote','invoice','action','activity','expense')),
  ADD COLUMN created_id uuid,
  ADD CONSTRAINT inbox_items_created_check CHECK ((created_kind IS NULL) = (created_id IS NULL)),
  ADD CONSTRAINT inbox_items_traite_check CHECK (status <> 'traite' OR created_id IS NOT NULL);
