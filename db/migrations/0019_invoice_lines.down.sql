DROP TRIGGER IF EXISTS trg_invoice_totals ON invoices;
DROP FUNCTION IF EXISTS app.invoice_totals();
DROP TABLE IF EXISTS invoice_lines;
DROP FUNCTION IF EXISTS app.invoice_line_totals();
DROP FUNCTION IF EXISTS app.invoice_line_guard();
