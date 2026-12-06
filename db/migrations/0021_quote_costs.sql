-- Comparateur d'achats (2026-12-06) : coûts rendus par devis fournisseur, modifiables dans Achats › Comparateur.
-- acquisition_amount : NULL = calculé depuis les lignes hors options ; sinon montant saisi (prime sur le calcul).
-- transport_amount / options_amount : transport et options retenues, dans la devise du devis.
ALTER TABLE supplier_quotes
  ADD COLUMN acquisition_amount numeric(18,2) CHECK (acquisition_amount IS NULL OR acquisition_amount >= 0),
  ADD COLUMN transport_amount numeric(18,2) NOT NULL DEFAULT 0 CHECK (transport_amount >= 0),
  ADD COLUMN options_amount numeric(18,2) NOT NULL DEFAULT 0 CHECK (options_amount >= 0);
