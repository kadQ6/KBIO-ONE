DROP TABLE IF EXISTS reservations, risks, actions, milestones, activities, project_code_counters, project_status_history,
  project_sites, project_members, projects, locations, sites, contacts, organizations CASCADE;
DROP FUNCTION IF EXISTS app.reservation_guard, app.action_completed, app.project_status_guard, app.project_transition_ok,
  app.next_project_code, app.project_ok, app.project_write_ok, app.project_manage_ok, app.is_global_reader, app.can_write, app.norm, app.arr_text, app.project_add_creator CASCADE;
DROP TYPE IF EXISTS app.project_status;
