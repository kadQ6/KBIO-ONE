-- Retour arrière : refusé tant qu'une connexion agenda existe (aucune suppression de données).
ALTER TABLE connections DROP CONSTRAINT connections_provider_check;
ALTER TABLE connections ADD CONSTRAINT connections_provider_check CHECK (provider IN ('mail'));
