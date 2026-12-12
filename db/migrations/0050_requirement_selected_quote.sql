-- Audit 2026-12 : le fournisseur retenu est une décision explicite, distincte du moins-disant calculé par le comparatif.
-- Retenu = un devis VALIDÉ de la même opportunité, ayant une ligne rapprochée validée (hors option) pour ce besoin.
-- Auteur et date de la décision posés en base (audit via trg_audit de requirements).
ALTER TABLE requirements
  ADD COLUMN selected_quote_id uuid,
  ADD COLUMN selected_by uuid REFERENCES users(id),
  ADD COLUMN selected_at timestamptz,
  ADD CONSTRAINT requirements_selected_quote_fk FOREIGN KEY (tenant_id, selected_quote_id)
    REFERENCES supplier_quotes(tenant_id, id) ON DELETE SET NULL (selected_quote_id);
CREATE INDEX requirements_selected_quote_idx ON requirements (selected_quote_id) WHERE selected_quote_id IS NOT NULL;

CREATE FUNCTION app.requirement_selection_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, app AS $$
BEGIN
  IF NEW.selected_quote_id IS NOT DISTINCT FROM OLD.selected_quote_id THEN RETURN NEW; END IF;
  IF NEW.selected_quote_id IS NULL THEN
    NEW.selected_by := NULL; NEW.selected_at := NULL;
    RETURN NEW;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM supplier_quotes q WHERE q.id = NEW.selected_quote_id AND q.tenant_id = NEW.tenant_id
                   AND q.opportunity_id = NEW.opportunity_id AND q.status = 'valide') THEN
    RAISE EXCEPTION 'Fournisseur retenu : devis validé de la même opportunité requis' USING ERRCODE = 'check_violation';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM comparison_matches m JOIN quote_lines l ON l.id = m.quote_line_id
                   WHERE m.requirement_id = NEW.id AND m.validated AND l.quote_id = NEW.selected_quote_id AND NOT l.is_option) THEN
    RAISE EXCEPTION 'Fournisseur retenu : aucune ligne rapprochée validée de ce devis pour ce besoin' USING ERRCODE = 'check_violation';
  END IF;
  NEW.selected_by := app.current_user_id();
  NEW.selected_at := now();
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION app.requirement_selection_guard() FROM PUBLIC;
CREATE TRIGGER requirements_selection_guard BEFORE UPDATE OF selected_quote_id ON requirements
  FOR EACH ROW EXECUTE FUNCTION app.requirement_selection_guard();
