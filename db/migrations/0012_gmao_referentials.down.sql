DROP TRIGGER IF EXISTS trg_intervention_checklist ON interventions;
DROP TABLE IF EXISTS intervention_tools, tool_calibrations, tools, checklist_results, intervention_checklists,
  gmao_protocol_items, gmao_protocols, intervention_workers, gmao_technicians;
DROP FUNCTION IF EXISTS app.intervention_tool_guard(), app.tool_calibration_apply(), app.intervention_checklist_complete(),
  app.checklist_result_guard(), app.protocol_project(uuid), app.intervention_worker_guard();
