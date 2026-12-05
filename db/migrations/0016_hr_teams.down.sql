DROP TABLE IF EXISTS hr_missions;
DROP TABLE IF EXISTS hr_absences;
DROP FUNCTION IF EXISTS app.hr_mission_guard();
ALTER TABLE hr_people DROP COLUMN IF EXISTS languages;
ALTER TABLE hr_people DROP COLUMN IF EXISTS skills;
