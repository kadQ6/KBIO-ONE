-- 2026-12-12 — Double authentification (TOTP). Secrets chiffrés (AES-256-GCM, clé serveur), jamais lisibles par le rôle applicatif :
-- RLS activée sans policy (accès uniquement par le chemin système « auth »).
CREATE TABLE user_mfa (
  user_id         uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  secret_enc      text,
  pending_enc     text,
  enabled_at      timestamptz,
  last_step       bigint,
  recovery_hashes text[] NOT NULL DEFAULT '{}',
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CHECK ((enabled_at IS NULL) = (secret_enc IS NULL))
);
-- Étape intermédiaire de connexion : mot de passe vérifié, code attendu (5 min, 5 essais)
CREATE TABLE mfa_challenges (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash  text NOT NULL UNIQUE,
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  tenant_id   uuid REFERENCES tenants(id) ON DELETE CASCADE,
  attempts    integer NOT NULL DEFAULT 0,
  expires_at  timestamptz NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX mfa_challenges_user_idx ON mfa_challenges (user_id);
ALTER TABLE user_mfa ENABLE ROW LEVEL SECURITY;
ALTER TABLE mfa_challenges ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON user_mfa, mfa_challenges FROM app_authenticated;
