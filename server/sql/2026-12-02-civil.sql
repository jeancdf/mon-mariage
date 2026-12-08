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

-- Dates du séjour : vides tant qu'elles ne sont pas connues.
ALTER TABLE civil_venue ADD COLUMN IF NOT EXISTS "startsOn" text NOT NULL DEFAULT '';
ALTER TABLE civil_venue ADD COLUMN IF NOT EXISTS "endsOn" text NOT NULL DEFAULT '';

-- Invité qui dort chez lui (local) : jamais dans une chambre.
ALTER TABLE civil_stays ADD COLUMN IF NOT EXISTS offsite boolean NOT NULL DEFAULT false;

-- Ambiance : NULL jusqu'au premier démarrage, qui la reprend du plan d'origine.
ALTER TABLE civil_rooms ADD COLUMN IF NOT EXISTS ambiance text;

CREATE TABLE IF NOT EXISTS civil_room_photos (
  id uuid DEFAULT uuid_generate_v4() CONSTRAINT "PK_32de3e00b91288fcf8f39fef28b" PRIMARY KEY,
  "roomId" uuid NOT NULL,
  "contentType" text NOT NULL,
  data bytea NOT NULL,
  "createdAt" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "FK_19244b1388ac70e473f7d1ce3c2"
    FOREIGN KEY ("roomId") REFERENCES civil_rooms(id) ON DELETE CASCADE
);
-- Invitation : mairie, heure de la cérémonie et date limite de réponse, vides tant qu'elles ne sont pas connues.
ALTER TABLE civil_venue ADD COLUMN IF NOT EXISTS "townHall" text NOT NULL DEFAULT '';
ALTER TABLE civil_venue ADD COLUMN IF NOT EXISTS "ceremonyTime" text NOT NULL DEFAULT '';
ALTER TABLE civil_venue ADD COLUMN IF NOT EXISTS "cocktailTime" text NOT NULL DEFAULT '';
ALTER TABLE guests ADD COLUMN IF NOT EXISTS "civilInvitationSentAt" timestamptz;
ALTER TABLE civil_venue ADD COLUMN IF NOT EXISTS "rsvpDeadline" text NOT NULL DEFAULT '';
COMMIT;
