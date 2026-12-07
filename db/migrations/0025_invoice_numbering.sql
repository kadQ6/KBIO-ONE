-- Numérotation légale des factures clients (2026-12-07). Règle standard française, ajustable après avis de l'expert-comptable :
-- numéro unique, séquentiel et continu, attribué par le système à la validation (FA-<ENTITÉ>-<AAAA>-00001 ; avoirs AV-…),
-- une série par entité juridique, par type (facture / avoir) et par année d'émission. Un brouillon porte un numéro provisoire
-- (ou la référence saisie, conservée dans draft_number). Les factures fournisseurs gardent le numéro du fournisseur.
-- Les factures clients déjà validées conservent leur numéro (legal_seq vide).
CREATE TABLE invoice_sequences (
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  legal_entity_id uuid NOT NULL,
  series      text NOT NULL CHECK (series IN ('FA','AV')),
  year        integer NOT NULL CHECK (year BETWEEN 2000 AND 2999),
  last_no     integer NOT NULL CHECK (last_no > 0),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, legal_entity_id, series, year),
  FOREIGN KEY (tenant_id, legal_entity_id) REFERENCES legal_entities(tenant_id, id)
);
-- Compteurs : écrits uniquement par le déclencheur (SECURITY DEFINER) ; lecture réservée aux rôles finance
ALTER TABLE invoice_sequences ENABLE ROW LEVEL SECURITY;
CREATE POLICY invoice_sequences_read ON invoice_sequences FOR SELECT
  USING (app.tenant_ok(tenant_id) AND app.entity_ok(tenant_id, legal_entity_id) AND app.has_role('admin','direction','finance'));
GRANT SELECT ON invoice_sequences TO app_authenticated;

ALTER TABLE invoices ADD COLUMN legal_seq integer CHECK (legal_seq > 0), ADD COLUMN draft_number text CHECK (length(draft_number) <= 100);
CREATE UNIQUE INDEX invoices_legal_number_uniq ON invoices (tenant_id, number) WHERE legal_seq IS NOT NULL;
-- Reprise : les compteurs partent du plus grand numéro déjà porté au format légal (aucune réattribution)
INSERT INTO invoice_sequences (tenant_id, legal_entity_id, series, year, last_no)
SELECT i.tenant_id, p.legal_entity_id, m[1], m[2]::int, max(m[3]::int)
FROM invoices i JOIN projects p ON p.id = i.project_id JOIN legal_entities e ON e.id = p.legal_entity_id,
     LATERAL regexp_match(i.number, '^(FA|AV)-' || regexp_replace(e.code, '([.-])', '\\\1', 'g') || '-(\d{4})-(\d{5})$') m
WHERE i.direction = 'client' AND m IS NOT NULL AND m[3]::int > 0
GROUP BY 1, 2, 3, 4;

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
