-- Pièces du dossier d'achat (2026-12-18, demande utilisateur) : devis, bon de commande validé, facture, preuve de paiement,
-- documents de transport (AWB/BL, facture transitaire, colisage), bon de livraison sont déposés sur la commande.
-- La lecture du document (IA, si activée) produit une PROPOSITION ; rien n'est écrit dans les modules avant validation humaine.
-- Une fois validée, la pièce alimente la table de référence (lignes de commande, facture fournisseur, paiement, acheminement,
-- colisage, réceptions) et garde le lien vers ce qu'elle a créé (traçabilité, aucun double traitement).

CREATE TABLE po_documents (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  po_id       uuid NOT NULL,
  document_id uuid NOT NULL,
  doc_type    text NOT NULL CHECK (doc_type IN ('devis','bon_commande','facture','preuve_paiement','transport','colisage','bon_livraison','autre')),
  status      text NOT NULL DEFAULT 'a_verifier' CHECK (status IN ('a_verifier','applique','ignore')),
  extraction  jsonb CHECK (extraction IS NULL OR jsonb_typeof(extraction) = 'object'),
  ai_run_id   uuid REFERENCES ai_runs(id),
  applied_kind text CHECK (applied_kind IN ('po_lines','po_header','invoice','payment','shipping','receipts')),
  applied_id  uuid,
  applied_at  timestamptz,
  applied_by  uuid REFERENCES users(id),
  note        text CHECK (note IS NULL OR length(note) <= 2000),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid REFERENCES users(id),
  version     integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (po_id, document_id),
  CHECK ((status = 'applique') = (applied_at IS NOT NULL)),
  FOREIGN KEY (tenant_id, po_id) REFERENCES purchase_orders(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, document_id) REFERENCES documents(tenant_id, id)
);
CREATE INDEX po_documents_po_idx ON po_documents (po_id, created_at);
CREATE INDEX po_documents_document_idx ON po_documents (document_id);

-- Une pièce appliquée est figée (seule la note reste modifiable) ; elle ne se retire pas.
CREATE OR REPLACE FUNCTION app.po_document_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, app AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status = 'applique' THEN RAISE EXCEPTION 'Pièce appliquée : retrait impossible' USING ERRCODE = 'check_violation'; END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.status = 'applique'
     AND (NEW.status, NEW.doc_type, NEW.extraction, NEW.applied_kind, NEW.applied_id, NEW.applied_at, NEW.po_id, NEW.document_id)
         IS DISTINCT FROM (OLD.status, OLD.doc_type, OLD.extraction, OLD.applied_kind, OLD.applied_id, OLD.applied_at, OLD.po_id, OLD.document_id) THEN
    RAISE EXCEPTION 'Pièce appliquée : figée' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status = 'applique' AND (TG_OP = 'INSERT' OR OLD.status <> 'applique') THEN
    NEW.applied_at := now(); NEW.applied_by := app.current_user_id();
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION app.po_document_guard() FROM PUBLIC;
CREATE TRIGGER trg_po_document_guard BEFORE INSERT OR UPDATE OR DELETE ON po_documents FOR EACH ROW EXECUTE FUNCTION app.po_document_guard();
SELECT app.install_standard_triggers('po_documents'::regclass);

-- Lecture : qui lit la commande ; factures et preuves de paiement réservées à qui lit les finances du projet.
-- Écriture : qui peut modifier la commande (les écritures dans Finances restent contrôlées par leurs propres règles).
ALTER TABLE po_documents ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON po_documents TO app_authenticated;
CREATE POLICY po_documents_select ON po_documents FOR SELECT TO app_authenticated USING (
  app.pur_read(tenant_id, app.po_project(po_id))
  AND (doc_type NOT IN ('facture','preuve_paiement') OR app.fin_read(tenant_id, app.po_project(po_id))));
CREATE POLICY po_documents_insert ON po_documents FOR INSERT TO app_authenticated
  WITH CHECK (app.pur_write(tenant_id, app.po_project(po_id)));
CREATE POLICY po_documents_update ON po_documents FOR UPDATE TO app_authenticated
  USING (app.pur_write(tenant_id, app.po_project(po_id))) WITH CHECK (app.pur_write(tenant_id, app.po_project(po_id)));
CREATE POLICY po_documents_delete ON po_documents FOR DELETE TO app_authenticated
  USING (app.pur_write(tenant_id, app.po_project(po_id)));

-- Commande : référence fournisseur (confirmation / n° de BC fournisseur) et colisage
ALTER TABLE purchase_orders
  ADD COLUMN supplier_ref         text CHECK (supplier_ref IS NULL OR length(btrim(supplier_ref)) BETWEEN 1 AND 100),
  ADD COLUMN package_count        integer CHECK (package_count IS NULL OR package_count >= 0),
  ADD COLUMN gross_weight_kg      numeric(12,3) CHECK (gross_weight_kg IS NULL OR gross_weight_kg >= 0),
  ADD COLUMN chargeable_weight_kg numeric(12,3) CHECK (chargeable_weight_kg IS NULL OR chargeable_weight_kg >= 0),
  ADD COLUMN volume_m3            numeric(12,3) CHECK (volume_m3 IS NULL OR volume_m3 >= 0),
  ADD COLUMN packing_list         jsonb CHECK (packing_list IS NULL OR (jsonb_typeof(packing_list) = 'array' AND jsonb_array_length(packing_list) <= 500));

-- Paiement : justificatif (preuve de virement), visible dans Finances
ALTER TABLE payments
  ADD COLUMN document_id uuid,
  ADD CONSTRAINT payments_document_fk FOREIGN KEY (tenant_id, document_id) REFERENCES documents(tenant_id, id);
CREATE INDEX payments_document_idx ON payments (document_id) WHERE document_id IS NOT NULL;

-- Le fichier est lisible par quiconque voit la pièce du dossier ou le paiement (RLS appliquée dans les sous-requêtes).
DROP POLICY documents_select ON documents;
CREATE POLICY documents_select ON documents FOR SELECT TO app_authenticated USING (
  app.tenant_ok(tenant_id) AND (
    (app.biz_read() AND (category <> 'releve_bancaire' OR app.has_role('admin', 'direction', 'finance')))
    OR created_by = app.current_user_id()
    OR EXISTS (SELECT 1 FROM intervention_reports r WHERE r.document_id = documents.id)
    OR EXISTS (SELECT 1 FROM intervention_photos p WHERE p.document_id = documents.id)
    OR EXISTS (SELECT 1 FROM intervention_documents i WHERE i.document_id = documents.id)
    OR EXISTS (SELECT 1 FROM equipment_documents d WHERE d.document_id = documents.id)
    OR EXISTS (SELECT 1 FROM inbox_attachments a WHERE a.document_id = documents.id)
    OR EXISTS (SELECT 1 FROM model_documents m WHERE m.document_id = documents.id)
    OR EXISTS (SELECT 1 FROM expenses x WHERE x.document_id = documents.id)
    OR EXISTS (SELECT 1 FROM po_documents o WHERE o.document_id = documents.id)
    OR EXISTS (SELECT 1 FROM payments y WHERE y.document_id = documents.id)
  )
);
