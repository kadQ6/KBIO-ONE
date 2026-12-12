-- 2026-12-12 — Audit : une invitation acceptée par un compte existant protégé par la MFA passe par le défi à usage unique ;
-- l'adhésion n'est créée qu'après le code.
ALTER TABLE mfa_challenges ADD COLUMN invitation_id uuid REFERENCES invitations(id) ON DELETE CASCADE;
