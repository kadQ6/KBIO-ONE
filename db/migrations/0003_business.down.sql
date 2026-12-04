DROP TABLE IF EXISTS proposal_lines, proposal_versions, proposals, comparison_matches, quote_lines, supplier_quotes,
  rfq_suppliers, rfqs, requirements, tenders, opportunity_stage_history, opportunities, fx_rates, documents CASCADE;
ALTER TABLE projects DROP COLUMN IF EXISTS source_opportunity_id, DROP COLUMN IF EXISTS source_proposal_version_id;
DROP FUNCTION IF EXISTS app.convert_opportunity, app.opportunity_stage_guard, app.opportunity_has_validated_offer,
  app.opportunity_transition_ok, app.proposal_line_guard, app.proposal_version_guard, app.opp_ok, app.rfq_ok, app.quote_ok,
  app.req_ok, app.pv_ok, app.proposal_ok, app.biz_read, app.biz_write CASCADE;
DROP TYPE IF EXISTS app.opportunity_stage;
