-- Infrastructure MCP de phase 1 pour les installations avec DB_SYNCHRONIZE=false.
-- Les noms des contraintes et des index correspondent aux entités TypeORM.
BEGIN;
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

CREATE TABLE IF NOT EXISTS mcp_tokens (
  id uuid DEFAULT uuid_generate_v4() CONSTRAINT "PK_107fb73b66a229af542862c1ea9" PRIMARY KEY,
  label varchar(120) NOT NULL,
  "tokenHash" varchar(64) NOT NULL CONSTRAINT "UQ_6f66b05bff7238337da47683eb6" UNIQUE,
  "accountId" uuid NOT NULL,
  scopes jsonb NOT NULL,
  "expiresAt" timestamptz NOT NULL,
  "revokedAt" timestamptz,
  "lastUsedAt" timestamptz,
  "createdAt" timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS mcp_audit_log (
  id uuid DEFAULT uuid_generate_v4() CONSTRAINT "PK_11a1ec1555db9a3fb0a8dc56f6e" PRIMARY KEY,
  "createdAt" timestamptz NOT NULL DEFAULT now(),
  "tokenId" varchar(64),
  tool varchar(80) NOT NULL,
  args jsonb NOT NULL DEFAULT '{}',
  status varchar(16) NOT NULL,
  "entityIds" jsonb NOT NULL DEFAULT '[]',
  before jsonb,
  after jsonb,
  error text,
  "durationMs" integer NOT NULL DEFAULT 0,
  ip varchar(64) NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS "IDX_bbdaee66d2cc3fefa7eb1d9d1a" ON mcp_audit_log ("createdAt");

CREATE TABLE IF NOT EXISTS mcp_idempotency_keys (
  id uuid DEFAULT uuid_generate_v4() CONSTRAINT "PK_99bc637399068c570abfbd4c17f" PRIMARY KEY,
  "tokenId" varchar(64) NOT NULL,
  tool varchar(80) NOT NULL,
  key varchar(128) NOT NULL,
  "argsHash" varchar(64) NOT NULL,
  response jsonb NOT NULL,
  "createdAt" timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS "IDX_fbaf485f8007e43f488abf5953"
  ON mcp_idempotency_keys ("tokenId", tool, key);
COMMIT;
