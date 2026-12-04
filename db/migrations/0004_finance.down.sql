DROP TABLE IF EXISTS bank_transactions, expenses, payment_allocations, payments, bank_accounts, invoices, receipts, po_lines,
  purchase_orders, budget_lines, budgets, contracts, period_closures CASCADE;
DROP FUNCTION IF EXISTS app.fin_read, app.fin_write, app.pur_read, app.pur_write, app.bank_ok, app.assert_period_open, app.project_entity,
  app.period_guard, app.budget_guard, app.budget_line_guard, app.po_guard, app.po_line_guard, app.receipt_apply, app.invoice_guard,
  app.allocation_guard, app.reconcile_guard, app.allocation_period_guard, app.po_project, app.po_line_project, app.budget_project,
  app.invoice_project, app.payment_entity, app.account_entity, app.project_source_offer CASCADE;
