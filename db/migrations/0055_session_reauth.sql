-- Audit 2026-12 — Réauthentification récente : chaque session garde l'heure de la dernière preuve d'identité (connexion,
-- second facteur ou confirmation du mot de passe). Les actions sensibles (double authentification) l'exigent de moins de 10 min.
ALTER TABLE sessions ADD COLUMN authenticated_at timestamptz NOT NULL DEFAULT now();
UPDATE sessions SET authenticated_at = created_at;
