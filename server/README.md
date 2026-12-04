# Mon Mariage API

Backend NestJS pour l'application de planning de mariage.

## Prérequis

- Node.js
- Docker

## Démarrer Postgres

Depuis la racine du repo :

```bash
docker compose up -d postgres
```

La base est exposée sur `localhost:5432` par défaut. Pour utiliser un autre port hôte, définissez `POSTGRES_HOST_PORT` avant de lancer Docker Compose.

## Configuration

```bash
cp .env.example .env
```

## Démarrer l'API

```bash
npm install
npm run start:dev
```

Endpoints de base :

- `GET /`
- `GET /api/health`

## Hébergement par nuit

Le calendrier couvre les nuits de J-7 à J+1, selon `WEDDING_DATE`. Une réservation
va de `from` inclus à `until` exclu (date de départ). Une personne peut avoir une
chambre différente chaque nuit, mais une seule chambre par nuit. Les changements
sur plusieurs nuits sont atomiques : un conflit de capacité annule toute la période.

- `GET /api/housing/calendar` : personnes, séjours, logements et réservations.
- `PUT /api/housing/people/:guestId/stay` : `arrivalDate`, `departureDate`.
- `PUT /api/housing/assignments/:guestId` : `roomId` (ou `null` pour libérer), `from`, `until`.
- L'endpoint historique `GET /api/housing` conserve la vue de la nuit du mariage.

À la mise à jour, les placements existants sont conservés comme réservations de la
nuit du mariage. Vérifier `WEDDING_DATE` avant le premier démarrage. Avec la configuration
actuelle `DB_SYNCHRONIZE=true`, TypeORM ajoute le schéma et le démarrage renseigne les
anciennes nuits manquantes. Avec `DB_SYNCHRONIZE=false`, appliquer
`sql/2026-09-19-nightly-housing.sql` avant de démarrer la nouvelle API, après sauvegarde
de la base et arrêt de l'ancienne API. Ne pas exécuter simultanément les deux versions.

Les tests `test/guests-housing.test.js` couvrent les conflits, changements de lieu,
départs exclusifs et conservation des données avec des repositories simulés. Ils
ne remplacent pas une validation de migration et de concurrence sur PostgreSQL.
La chaîne de production exécute également `node test-postgres/nightly-housing.js`
sur PostgreSQL 16 avant tout déploiement : reprise de l'ancien schéma avec TypeORM
et avec le script SQL, conservation des placements, conflits atomiques et réservations
concurrentes. Ce test exige une base jetable nommée `mon_mariage_test` via
`TEST_DATABASE_URL` et en recrée le schéma.

## Serveur MCP

`POST /api/mcp` expose l'application à un assistant IA par le Model Context Protocol
(transport Streamable HTTP sans état, réponses JSON). Il tourne dans le même processus
que l'API et appelle les mêmes services, donc les mêmes validations, transactions et verrous.

### Activation

Désactivé par défaut : avec `MCP_ENABLED=false`, le module n'est pas chargé, l'endpoint
répond 404 et aucune table `mcp_*` n'est créée.

| Variable | Rôle |
| --- | --- |
| `MCP_ENABLED` | `true` pour activer l'endpoint. |
| `MCP_TOKEN_PEPPER` | Obligatoire si activé : au moins 32 caractères, différent de `SESSION_SECRET`. Sinon l'API refuse de démarrer. |
| `MCP_TOOLSETS` | Ensembles d'outils publiés, séparés par des virgules (vide = tous) : `overview`, `todos`, `guests`, `housing`, `civil`, `seating`, `budget`, `vendors`, `final_weeks`, `admin`. |
| `MCP_READ_ONLY` | `true` pour ne publier que les outils de lecture. |
| `MCP_BOOTSTRAP_TOKEN_SHA256` | Empreinte SHA-256 (hexadécimal minuscule) d'un jeton d'amorçage, jamais le jeton lui-même. |
| `MCP_BOOTSTRAP_TOKEN_SCOPES` | Portées du jeton d'amorçage (défaut `read-only`). |

En préprod, ces variables viennent du secret GitHub `FULLSTACK_ENV_PREPROD` : les y ajouter
avant de déployer. En prod, le secret GitHub `MCP_TOKEN_PEPPER` suffit : quand il existe, le
déploiement ajoute `MCP_ENABLED=true` et `MCP_TOKEN_PEPPER` à l'environnement. nginx transmet déjà
`/api/mcp` au backend (corps ≤ 1 Mo, délai 120 s).

Avec `DB_SYNCHRONIZE=false`, appliquer `sql/2026-12-02-mcp-foundation.sql` (et
`sql/2026-12-02-civil.sql` pour le mariage civil) avant le démarrage. Les deux scripts
peuvent être rejoués.

### Jetons

Un jeton vaut `mmcp_` suivi de 43 caractères. Seule son empreinte HMAC est stockée :
il n'est affiché qu'une fois. Il est rattaché au compte organisateur et dure un an au plus (90 jours par défaut).

Le plus simple : la section « Jetons MCP » de la page Administration crée un jeton par assistant
(lecture et écriture ou lecture seule ; 30 jours, 60 jours, 3 mois ou 1 an), l'affiche une fois avec la configuration
du client, liste les jetons et les révoque. Elle n'existe que si le MCP est activé
(`GET|POST /api/admin/mcp-tokens`, `DELETE /api/admin/mcp-tokens/:id`, organisateurs seulement).

En ligne de commande, les commandes exigent aussi `MCP_ENABLED=true` :

```bash
docker compose --project-name mon-mariage --env-file .env.production -f docker-compose.prod.yml \
  exec backend node dist/mcp/cli/create-token.js --label assistant-jean --scopes all --expires-in-days 90
docker compose ... exec backend node dist/mcp/cli/list-tokens.js
docker compose ... exec backend node dist/mcp/cli/revoke-token.js --id <uuid>
```

`--scopes` accepte `all` (tout en écriture + `admin_read`), `read-only` (tout en lecture
+ `admin_read`) ou une liste comme `guests:edit,budget:view,admin_read`. Les sections sont
celles des droits de l'application ; `edit` inclut `view`. Le mariage civil utilise la
section `housing`.

La base de préprod est remplacée chaque nuit par une copie de la prod : un jeton créé
en préprod disparaît à 04:00. Pour la préprod, créer le jeton en prod, ou utiliser le
jeton d'amorçage : générer `mmcp_` + 32 octets aléatoires en base64url, mettre seulement
son SHA-256 dans `MCP_BOOTSTRAP_TOKEN_SHA256`.

```bash
node -e "const c=require('crypto');const t='mmcp_'+c.randomBytes(32).toString('base64url');console.log(t);console.log(c.createHash('sha256').update(t).digest('hex'))"
```

### Configuration du client

```json
{
  "mcpServers": {
    "mon-mariage": {
      "type": "http",
      "url": "https://mon-mariage.duckdns.org/api/mcp",
      "headers": { "Authorization": "Bearer mmcp_..." }
    }
  }
}
```

En local : `MCP_ENABLED=true npm run start:dev`, puis MCP Inspector sur
`http://localhost:3000/api/mcp` avec le même en-tête.

### Règles

- **Droits** : seuls les outils couverts par les portées du jeton et par `MCP_TOOLSETS`
  sont listés ; un appel hors portée renvoie « Droit manquant ». Les outils `admin_*`
  et l'export complet exigent `admin_read`. Aucune gestion de comptes, d'invitations
  par e-mail ni d'envoi de message.
- **Confirmation** : les outils destructifs (mode D) ne font rien au premier appel. Ils
  renvoient un aperçu d'impact et un `confirmation_token` valable 5 minutes, lié à
  l'outil, aux paramètres et au jeton ; il faut rappeler l'outil avec les mêmes
  paramètres et ce jeton.
- **Lots** : `*_bulk_assign`, `todos_add_items` et `guests_import_batch` sont atomiques
  et acceptent `dry_run` (`guests_import_batch` est en `dry_run` par défaut).
- **Idempotence** : les créations acceptent `idempotency_key` (24 h). Un nouvel appel
  avec la même clé renvoie le premier résultat ; une clé refusée par le service peut
  être réutilisée.
- **Limites** : 60 requêtes par minute et 20 par seconde par jeton ; 10 échecs
  d'authentification par minute et par IP, 60 au total. Au-delà : 429 avec `Retry-After`.
  Derrière Caddy puis nginx, l'IP vue est probablement celle du proxy, d'où la limite globale.
- **Audit** : chaque appel, refus compris, écrit une ligne dans `mcp_audit_log`
  (365 jours) avec des arguments expurgés : jamais de jeton, d'empreinte, de mot de
  passe ni de lien d'invitation ; e-mails et téléphones masqués.
- **Secrets** : `inviteToken` n'est renvoyé que par `guests_issue_invite_link` et
  `guests_regenerate_invite_link`.

### Outils (87)

| Ensemble | Outils | Portée |
| --- | --- | --- |
| — | `mcp_whoami` | aucune |
| `overview` | `wedding_get_overview`, `wedding_get_deadlines`, `wedding_get_attention_points`, `wedding_export_snapshot` | `dashboard`, `todos`+`vendors`+`budget`, `admin_read` |
| `todos` | `todos_list`, `todos_create_group`, `todos_rename_group`, `todos_delete_group`, `todos_create_task`, `todos_add_items`, `todos_update_task`, `todos_set_task_done`, `todos_move_task`, `todos_delete_task` | `todos` |
| `guests` | `guests_list`, `guests_get`, `guests_create`, `guests_update`, `guests_delete`, `guests_set_rsvp`, `guests_set_plus_one`, `guests_add_kid`, `guests_remove_kid`, `guests_import_batch`, `guests_issue_invite_link`, `guests_mark_invitation_sent`, `guests_regenerate_invite_link`, `guests_rsvp_summary`, `guests_dietary_report`, `guests_find_duplicates` | `guests` |
| `housing` | `housing_get_calendar`, `housing_list_houses`, `housing_create_house`, `housing_update_house`, `housing_set_payment`, `housing_delete_house`, `housing_create_room`, `housing_update_room`, `housing_delete_room`, `housing_assign_guest`, `housing_unassign_guest`, `housing_set_stay`, `housing_bulk_assign`, `housing_list_unhoused`, `housing_capacity_report` | `housing` |
| `civil` | `civil_get_state`, `civil_get_schedule`, `civil_update_venue`, `civil_create_room`, `civil_update_room`, `civil_delete_room`, `civil_set_stay` | `housing` |
| `seating` | `seating_get_plan`, `seating_create_table`, `seating_update_table`, `seating_delete_table`, `seating_assign_guest`, `seating_bulk_assign`, `seating_list_unseated`, `seating_export_plan` | `seating` |
| `budget` | `budget_get`, `budget_create_category`, `budget_update_category`, `budget_delete_category`, `budget_create_item`, `budget_update_item`, `budget_delete_item`, `payments_summary_by_vendor`, `budget_payments_get`, `budget_add_payment`, `budget_add_reimbursement`, `budget_delete_payment`, `budget_sharing_get`, `budget_update_settings` | `budget` (+`vendors`) |
| `vendors` | `vendors_list_categories`, `vendors_list`, `vendors_get`, `vendors_create`, `vendors_update`, `vendors_set_status`, `vendors_record_deposit`, `vendors_delete`, `vendors_compare` | `vendors` (+`budget` pour l'acompte) |
| `final_weeks` | `final_weeks_get_hub`, `final_weeks_list_tasks`, `final_weeks_create_tasks`, `final_weeks_update_task`, `final_weeks_set_task_status`, `final_weeks_delete_task`, `final_weeks_update_presence`, `final_weeks_list_meals`, `final_weeks_save_meal` | `final_weeks` |
| `admin` | `admin_list_accounts`, `admin_list_profiles` | `admin_read` |

`tools/list` donne la description, le schéma et le mode de chaque outil.

### Tests

`test/mcp-*.test.js` couvrent le garde, les portées, la confirmation, l'expurgation, la
validation et chaque catégorie d'outils avec des repositories simulés.
`node test-postgres/mcp.js` (même base jetable `mon_mariage_test` via `TEST_DATABASE_URL`,
lancé aussi par les deux workflows de déploiement) démarre l'API et la pilote avec le client
MCP officiel : démarrage désactivé sans tables, script SQL conforme aux entités, 401/405,
droits, créations, modifications et suppressions confirmées, lots concurrents sous verrou,
retour arrière d'un lot en échec, idempotence concurrente et audit sans secret.
