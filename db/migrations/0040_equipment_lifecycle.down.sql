DROP TRIGGER IF EXISTS trg_equipment_lifecycle_lock ON equipment;
DROP FUNCTION IF EXISTS app.equipment_lifecycle_lock();
DROP TABLE IF EXISTS equipment_lifecycle_events;
DROP FUNCTION IF EXISTS app.lifecycle_event_guard();
DROP FUNCTION IF EXISTS app.lifecycle_next_ok(text, text);
DROP FUNCTION IF EXISTS app.lifecycle_habilitated(uuid, uuid);
ALTER TABLE equipment DROP COLUMN IF EXISTS lifecycle_stage;
