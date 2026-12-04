DROP TABLE IF EXISTS proposal_lines, proposal_versions, comparison_matches, quote_lines, supplier_quotes, rfq_suppliers,
  requirements, rfqs, documents, tenders, opportunity_stage_history, opportunities CASCADE;
DROP FUNCTION IF EXISTS app.convert_opportunity, app.proposal_line_guard, app.proposal_version_guard, app.proposal_totals,
  app.match_validate, app.opp_ok, app.opp_write_ok, app.opportunity_history, app.opportunity_guard, app.opp_reason_required,
  app.opp_transition_ok, app.business_ok, app.business_write_ok, app.next_code CASCADE;
DROP TYPE IF EXISTS app.opp_stage;
