-- Factures détaillées en lignes : quantité, unité, prix unitaire HT, remise, taux de TVA par ligne ;
-- montants de ligne calculés en base ; en-tête (HT, TVA) = somme des lignes dès qu'une ligne existe (sinon saisie d'en-tête conservée).
-- Factures fournisseur : ligne rattachable à une ligne de commande (contrôle prix / quantité reçue affiché, non bloquant).

CREATE TABLE invoice_lines (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  invoice_id   uuid NOT NULL,
  position     integer NOT NULL DEFAULT 0,
  description  text NOT NULL CHECK (length(btrim(description)) BETWEEN 1 AND 1000),
  quantity     numeric(18,4) NOT NULL CHECK (quantity > 0),
  unit         text CHECK (length(unit) <= 30),
  unit_price   numeric(18,4) NOT NULL CHECK (unit_price >= 0),
  discount_pct numeric(7,4) NOT NULL DEFAULT 0 CHECK (discount_pct BETWEEN 0 AND 100),
  tax_pct      numeric(7,4) NOT NULL DEFAULT 0 CHECK (tax_pct BETWEEN 0 AND 100),
  po_line_id   uuid,
  amount_ht    numeric(18,2) GENERATED ALWAYS AS (round(quantity * unit_price * (1 - discount_pct / 100), 2)) STORED,
  tax_amount   numeric(18,2) GENERATED ALWAYS AS (round(round(quantity * unit_price * (1 - discount_pct / 100), 2) * tax_pct / 100, 2)) STORED,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  created_by   uuid REFERENCES users(id),
  version      integer NOT NULL DEFAULT 1,
  FOREIGN KEY (tenant_id, invoice_id) REFERENCES invoices(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, po_line_id) REFERENCES po_lines(tenant_id, id)
);
CREATE INDEX invoice_lines_invoice_idx ON invoice_lines(invoice_id, position);
CREATE INDEX invoice_lines_po_line_idx ON invoice_lines(po_line_id) WHERE po_line_id IS NOT NULL;

-- Lignes modifiables uniquement sur facture brouillon ; ligne de commande de la commande de la facture
CREATE OR REPLACE FUNCTION app.invoice_line_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, app AS $$
DECLARE r record; inv uuid := CASE WHEN TG_OP = 'DELETE' THEN OLD.invoice_id ELSE NEW.invoice_id END;
BEGIN
  SELECT status, po_id INTO r FROM invoices WHERE id = inv;
  -- Suppression en cascade de la facture (brouillon) : déjà contrôlée par la facture
  IF r.status IS NULL THEN RETURN coalesce(NEW, OLD); END IF;
  IF r.status <> 'brouillon' THEN
    RAISE EXCEPTION 'Facture validée immuable (seule l''annulation sans paiement est possible)' USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'UPDATE' THEN NEW.invoice_id := OLD.invoice_id; END IF;
  IF TG_OP <> 'DELETE' AND NEW.po_line_id IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM po_lines WHERE id = NEW.po_line_id AND po_id = r.po_id) THEN
    RAISE EXCEPTION 'Ligne de commande hors de la commande de la facture' USING ERRCODE = 'check_violation';
  END IF;
  RETURN coalesce(NEW, OLD);
END $$;
CREATE TRIGGER trg_invoice_line_guard BEFORE INSERT OR UPDATE OR DELETE ON invoice_lines FOR EACH ROW EXECUTE FUNCTION app.invoice_line_guard();

-- En-tête recalculé à chaque modification de ligne
CREATE OR REPLACE FUNCTION app.invoice_line_totals() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, app AS $$
DECLARE inv uuid := CASE WHEN TG_OP = 'DELETE' THEN OLD.invoice_id ELSE NEW.invoice_id END;
BEGIN
  UPDATE invoices SET amount_ht = (SELECT coalesce(sum(amount_ht), 0) FROM invoice_lines WHERE invoice_id = inv),
    tax_amount = (SELECT coalesce(sum(tax_amount), 0) FROM invoice_lines WHERE invoice_id = inv)
   WHERE id = inv AND status = 'brouillon';
  RETURN NULL;
END $$;
CREATE TRIGGER trg_invoice_line_totals AFTER INSERT OR UPDATE OR DELETE ON invoice_lines FOR EACH ROW EXECUTE FUNCTION app.invoice_line_totals();

-- Facture détaillée : les montants d'en-tête saisis à la main sont remplacés par la somme des lignes
CREATE OR REPLACE FUNCTION app.invoice_totals() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, app AS $$
BEGIN
  IF OLD.status = 'brouillon' AND EXISTS (SELECT 1 FROM invoice_lines WHERE invoice_id = NEW.id) THEN
    SELECT coalesce(sum(amount_ht), 0), coalesce(sum(tax_amount), 0) INTO NEW.amount_ht, NEW.tax_amount FROM invoice_lines WHERE invoice_id = NEW.id;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_invoice_totals BEFORE UPDATE ON invoices FOR EACH ROW EXECUTE FUNCTION app.invoice_totals();

SELECT app.install_standard_triggers('invoice_lines'::regclass);
ALTER TABLE invoice_lines ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON invoice_lines TO app_authenticated;
CREATE POLICY invoice_lines_select ON invoice_lines FOR SELECT TO app_authenticated USING (app.fin_read(tenant_id, app.invoice_project(invoice_id)));
CREATE POLICY invoice_lines_insert ON invoice_lines FOR INSERT TO app_authenticated WITH CHECK (app.fin_write(tenant_id, app.invoice_project(invoice_id)));
CREATE POLICY invoice_lines_update ON invoice_lines FOR UPDATE TO app_authenticated
  USING (app.fin_write(tenant_id, app.invoice_project(invoice_id))) WITH CHECK (app.fin_write(tenant_id, app.invoice_project(invoice_id)));
CREATE POLICY invoice_lines_delete ON invoice_lines FOR DELETE TO app_authenticated USING (app.fin_write(tenant_id, app.invoice_project(invoice_id)));
