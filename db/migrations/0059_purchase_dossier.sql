-- Dossier d'achat (2026-12-18) : une seule page porte tout le parcours
-- Commander → Payer → Acheminer → Réceptionner → Stocker → Livrer sur site → Remettre au parc.
-- Chaque ligne saisie dans le dossier alimente la table de référence (Finances : payments ; Parc : equipment) : aucune ressaisie.

-- Acheminement (sur la commande)
ALTER TABLE purchase_orders
  ADD COLUMN shipping_mode  text CHECK (shipping_mode IN ('aerien','maritime','routier','coursier','enlevement')),
  ADD COLUMN forwarder      text CHECK (length(forwarder) <= 200),
  ADD COLUMN tracking_ref   text CHECK (length(tracking_ref) <= 100),
  ADD COLUMN shipped_on     date,
  ADD COLUMN eta            date,
  ADD COLUMN customs_status text CHECK (customs_status IN ('sans_objet','en_douane','dedouane')),
  ADD COLUMN arrived_on     date,
  ADD CONSTRAINT purchase_orders_shipping_dates CHECK (eta IS NULL OR shipped_on IS NULL OR eta >= shipped_on),
  ADD CONSTRAINT purchase_orders_arrival_dates CHECK (arrived_on IS NULL OR shipped_on IS NULL OR arrived_on >= shipped_on);

-- Destination par ligne (site + emplacement), reprise sur l'équipement à l'entrée au parc
ALTER TABLE po_lines
  ADD COLUMN site_id uuid,
  ADD COLUMN location_id uuid,
  ADD CONSTRAINT po_lines_site_fk FOREIGN KEY (tenant_id, site_id) REFERENCES sites(tenant_id, id),
  ADD CONSTRAINT po_lines_location_fk FOREIGN KEY (tenant_id, location_id) REFERENCES locations(tenant_id, id);
CREATE INDEX po_lines_site_idx ON po_lines (site_id) WHERE site_id IS NOT NULL;
CREATE INDEX po_lines_location_idx ON po_lines (location_id) WHERE location_id IS NOT NULL;

-- Paiement rattaché à la commande (acompte, solde) : visible dans Finances comme tout paiement, affectable ensuite à la facture
ALTER TABLE payments
  ADD COLUMN po_id uuid,
  ADD CONSTRAINT payments_po_fk FOREIGN KEY (tenant_id, po_id) REFERENCES purchase_orders(tenant_id, id);
CREATE INDEX payments_po_idx ON payments (po_id) WHERE po_id IS NOT NULL;

CREATE OR REPLACE FUNCTION app.payment_po_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, app AS $$
DECLARE po record;
BEGIN
  IF NEW.po_id IS NULL OR (TG_OP = 'UPDATE' AND (NEW.po_id, NEW.org_id, NEW.direction, NEW.currency) IS NOT DISTINCT FROM (OLD.po_id, OLD.org_id, OLD.direction, OLD.currency)) THEN
    RETURN NEW;
  END IF;
  SELECT p.supplier_org_id, p.currency, p.status INTO po FROM purchase_orders p WHERE p.id = NEW.po_id AND p.tenant_id = NEW.tenant_id;
  IF NOT FOUND OR NEW.direction <> 'decaissement' OR NEW.org_id <> po.supplier_org_id OR NEW.currency <> po.currency THEN
    RAISE EXCEPTION 'Paiement de commande incohérent : décaissement au fournisseur, dans la devise de la commande' USING ERRCODE = 'check_violation';
  END IF;
  IF po.status IN ('demande','annulee') THEN
    RAISE EXCEPTION 'Paiement de commande : commande non approuvée ou annulée' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION app.payment_po_guard() FROM PUBLIC;
CREATE TRIGGER trg_payment_po_guard BEFORE INSERT OR UPDATE ON payments FOR EACH ROW EXECUTE FUNCTION app.payment_po_guard();

-- Stock et livraison sur site (sur l'équipement)
ALTER TABLE equipment
  ADD COLUMN storage_location text CHECK (length(storage_location) <= 200),
  ADD COLUMN delivered_on date,
  ADD COLUMN delivered_to text CHECK (length(delivered_to) <= 200),
  ADD CONSTRAINT equipment_delivery_complete CHECK ((delivered_on IS NULL) = (delivered_to IS NULL));
