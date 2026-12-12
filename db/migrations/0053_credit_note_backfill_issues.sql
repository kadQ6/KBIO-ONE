-- Audit 2026-12 — Rattrapage des avoirs de la migration 0048 : les échecs étaient ignorés en silence (EXCEPTION WHEN others THEN NULL).
-- Cause : la garde des factures validées refusait toute mise à jour, donc l'avoir validé ne recevait jamais la commande d'origine.
-- 1. Journal des anomalies de reprise, consultable par l'administration ; 2. exception étroite dans la garde ; 3. reprise tracée ligne à ligne.
CREATE TABLE migration_issues (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid REFERENCES tenants(id) ON DELETE CASCADE,
  migration   text NOT NULL,
  object_table text NOT NULL,
  object_id   uuid,
  detail      text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz
);
CREATE INDEX migration_issues_open_idx ON migration_issues (tenant_id, created_at) WHERE resolved_at IS NULL;
ALTER TABLE migration_issues ENABLE ROW LEVEL SECURITY;
GRANT SELECT ON migration_issues TO app_authenticated;
CREATE POLICY migration_issues_select ON migration_issues FOR SELECT TO app_authenticated
  USING (tenant_id IS NOT NULL AND app.tenant_ok(tenant_id) AND app.current_role() IN ('admin', 'direction', 'finance'));

CREATE OR REPLACE FUNCTION app.invoice_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, app AS $$
DECLARE c invoices%ROWTYPE; ent uuid; ecode text; ser text; yr int; n int;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status <> 'brouillon' THEN RAISE EXCEPTION 'Facture validée : suppression impossible (annuler ou émettre un avoir)' USING ERRCODE = 'check_violation'; END IF;
    RETURN OLD;
  END IF;
  -- Numéro : obligatoire pour une facture fournisseur (celui du fournisseur) ; provisoire pour un brouillon client
  NEW.number := nullif(btrim(coalesce(NEW.number, '')), '');
  IF NEW.number IS NULL THEN
    IF NEW.direction = 'fournisseur' THEN RAISE EXCEPTION 'Numéro de facture fournisseur obligatoire' USING ERRCODE = 'not_null_violation'; END IF;
    IF TG_OP = 'UPDATE' THEN NEW.number := OLD.number;
    ELSE NEW.number := 'PROV-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 8)); END IF;
  END IF;
  IF NEW.credited_invoice_id IS NOT NULL THEN
    SELECT * INTO c FROM invoices WHERE id = NEW.credited_invoice_id;
    IF c.id IS NULL OR c.kind <> 'facture' OR c.direction <> NEW.direction OR c.org_id <> NEW.org_id OR c.currency <> NEW.currency OR c.project_id <> NEW.project_id THEN
      RAISE EXCEPTION 'Avoir incohérent avec la facture d''origine' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF NEW.po_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM purchase_orders WHERE id = NEW.po_id AND project_id = NEW.project_id AND supplier_org_id = NEW.org_id AND currency = NEW.currency) THEN
    RAISE EXCEPTION 'Commande incohérente (projet, fournisseur ou devise)' USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.status <> 'brouillon' THEN
    -- Audit 2026-12 (0053) : seule exception, l'avoir validé reçoit la commande de sa facture d'origine (rien d'autre ne change)
    IF NEW.status = OLD.status AND OLD.po_id IS NULL AND NEW.po_id IS NOT NULL AND NEW.credited_invoice_id IS NOT NULL
       AND NEW.po_id = (SELECT po_id FROM invoices WHERE id = NEW.credited_invoice_id)
       AND (NEW.amount_ht, NEW.tax_amount, NEW.currency, NEW.fx_rate, NEW.issue_date, NEW.project_id, NEW.org_id, NEW.number, NEW.kind, NEW.direction, NEW.credited_invoice_id)
           IS NOT DISTINCT FROM (OLD.amount_ht, OLD.tax_amount, OLD.currency, OLD.fx_rate, OLD.issue_date, OLD.project_id, OLD.org_id, OLD.number, OLD.kind, OLD.direction, OLD.credited_invoice_id) THEN
      RETURN NEW;
    END IF;
    IF NOT (OLD.status = 'validee' AND NEW.status = 'annulee')
       OR (NEW.amount_ht, NEW.tax_amount, NEW.currency, NEW.fx_rate, NEW.issue_date, NEW.project_id, NEW.org_id, NEW.number)
          IS DISTINCT FROM (OLD.amount_ht, OLD.tax_amount, OLD.currency, OLD.fx_rate, OLD.issue_date, OLD.project_id, OLD.org_id, OLD.number) THEN
      RAISE EXCEPTION 'Facture validée immuable (seule l''annulation sans paiement est possible)' USING ERRCODE = 'check_violation';
    END IF;
    IF EXISTS (SELECT 1 FROM payment_allocations WHERE invoice_id = OLD.id) OR EXISTS (SELECT 1 FROM invoices WHERE credited_invoice_id = OLD.id AND status = 'validee') THEN
      RAISE EXCEPTION 'Facture réglée ou créditée : annulation impossible' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.status = 'brouillon' AND OLD.legal_seq IS NULL AND NEW.legal_seq IS NOT NULL THEN
    RAISE EXCEPTION 'Numéro légal attribué uniquement à la validation' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status = 'validee' AND (TG_OP = 'INSERT' OR OLD.status = 'brouillon') THEN
    NEW.validated_by := app.current_user_id(); NEW.validated_at := now();
    -- Numérotation légale (factures et avoirs clients) : série continue par entité, par type et par année d'émission,
    -- attribuée à la validation, sans trou (compteur verrouillé dans la même transaction) ni réutilisation.
    IF NEW.direction = 'client' THEN
      SELECT p.legal_entity_id, e.code INTO ent, ecode FROM projects p JOIN legal_entities e ON e.id = p.legal_entity_id WHERE p.id = NEW.project_id;
      ser := CASE NEW.kind WHEN 'avoir' THEN 'AV' ELSE 'FA' END;
      yr := extract(year FROM NEW.issue_date)::int;
      INSERT INTO invoice_sequences AS s (tenant_id, legal_entity_id, series, year, last_no) VALUES (NEW.tenant_id, ent, ser, yr, 1)
        ON CONFLICT (tenant_id, legal_entity_id, series, year) DO UPDATE SET last_no = s.last_no + 1, updated_at = now()
        RETURNING last_no INTO n;
      -- Jamais un numéro déjà porté par une facture client de l'espace (ex. saisie manuelle au même format) : on avance
      WHILE EXISTS (SELECT 1 FROM invoices WHERE tenant_id = NEW.tenant_id AND direction = 'client' AND id <> NEW.id
                    AND number = ser || '-' || ecode || '-' || yr || '-' || lpad(n::text, 5, '0')) LOOP
        UPDATE invoice_sequences SET last_no = last_no + 1, updated_at = now()
          WHERE tenant_id = NEW.tenant_id AND legal_entity_id = ent AND series = ser AND year = yr RETURNING last_no INTO n;
      END LOOP;
      NEW.draft_number := CASE WHEN NEW.number LIKE 'PROV-%' THEN NULL ELSE NEW.number END;
      NEW.number := ser || '-' || ecode || '-' || yr || '-' || lpad(n::text, 5, '0');
      NEW.legal_seq := n;
    END IF;
  END IF;
  RETURN NEW;
END $$;

-- Reprise : chaque avoir sans commande dont la facture d'origine en a une ; tout échec est journalisé avec son motif.
-- Fonction réutilisable (rejouable après correction, ex. réouverture d'une période close) ; réservée au propriétaire.
CREATE FUNCTION app.backfill_credit_note_po() RETURNS TABLE (linked integer, failed integer)
LANGUAGE plpgsql SET search_path = public, app AS $$
DECLARE r record;
BEGIN
  linked := 0; failed := 0;
  FOR r IN SELECT a.id, a.tenant_id, c.po_id FROM invoices a JOIN invoices c ON c.id = a.credited_invoice_id
           WHERE a.po_id IS NULL AND c.po_id IS NOT NULL ORDER BY a.created_at, a.id LOOP
    BEGIN
      UPDATE invoices SET po_id = r.po_id WHERE id = r.id;
      linked := linked + 1;
      UPDATE migration_issues SET resolved_at = now() WHERE object_id = r.id AND migration = '0048_finance_integrity' AND resolved_at IS NULL;
    EXCEPTION WHEN others THEN
      failed := failed + 1;
      INSERT INTO migration_issues (tenant_id, migration, object_table, object_id, detail)
        VALUES (r.tenant_id, '0048_finance_integrity', 'invoices', r.id, 'Avoir non rattaché à la commande ' || r.po_id || ' : ' || SQLERRM);
    END;
  END LOOP;
  RETURN NEXT;
END $$;
REVOKE ALL ON FUNCTION app.backfill_credit_note_po() FROM PUBLIC;
DO $$ DECLARE r record; BEGIN
  SELECT * INTO r FROM app.backfill_credit_note_po();
  RAISE NOTICE 'Avoirs rattachés à la commande d''origine : %, échecs journalisés : %', r.linked, r.failed;
END $$;
