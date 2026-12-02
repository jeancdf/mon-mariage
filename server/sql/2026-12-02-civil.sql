-- Avec DB_SYNCHRONIZE=false, appliquer avant le démarrage du service civil.
-- Le service ajoute le lieu et ses chambres uniquement si le lieu est absent.
BEGIN;
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

CREATE TABLE IF NOT EXISTS civil_venue (
  id serial PRIMARY KEY,
  name text NOT NULL,
  address text NOT NULL DEFAULT '',
  notes text NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS civil_rooms (
  id uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
  building text NOT NULL,
  name text NOT NULL,
  floor text NOT NULL DEFAULT '',
  "bedType" text NOT NULL DEFAULT 'double',
  beds integer NOT NULL DEFAULT 1,
  bedding text NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS civil_stays (
  "personId" text PRIMARY KEY,
  "roomId" uuid,
  "arrivalAt" text,
  "departureAt" text,
  CONSTRAINT "FK_c14ba40a5332a9622b319f0c463"
    FOREIGN KEY ("roomId") REFERENCES civil_rooms(id) ON DELETE SET NULL
);
COMMIT;
