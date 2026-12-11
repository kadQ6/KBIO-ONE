-- 2026-12-11 — Contrôle à trois voies commande / réception / facture : référence article sur les lignes de commande et de facture.
ALTER TABLE po_lines ADD COLUMN reference text CHECK (reference IS NULL OR length(btrim(reference)) BETWEEN 1 AND 100);
ALTER TABLE invoice_lines ADD COLUMN reference text CHECK (reference IS NULL OR length(btrim(reference)) BETWEEN 1 AND 100);
