-- Agenda (lecture seule) : connexion par adresse iCal privée, par utilisateur. Le secret (adresse) est chiffré dans connection_secrets.
ALTER TABLE connections DROP CONSTRAINT connections_provider_check;
ALTER TABLE connections ADD CONSTRAINT connections_provider_check CHECK (provider IN ('mail','calendar'));
