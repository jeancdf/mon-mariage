// Recreates public on a dedicated, disposable PostgreSQL database.
require('reflect-metadata');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { randomBytes, randomUUID } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { NestFactory } = require('@nestjs/core');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StreamableHTTPClientTransport } = require('@modelcontextprotocol/sdk/client/streamableHttp.js');
const { DataSource } = require('typeorm');
const { Client: PgClient } = require('pg');
const { McpTokensService } = require('../dist/mcp/mcp-tokens.service');
const { CivilService } = require('../dist/civil/civil.service');
const { registerBodyParsers } = require('../dist/body-parsers');
const { parseScopeSpec } = require('../dist/mcp/mcp-scopes');

const TEST_DB = 'mon_mariage_test';
const disabled = process.argv[2] === '--disabled';

function configure() {
  const raw = process.env.TEST_DATABASE_URL;
  assert.ok(raw, 'Requires TEST_DATABASE_URL for a disposable mon_mariage_test database');
  const url = new URL(raw);
  assert.ok(['postgres:', 'postgresql:'].includes(url.protocol) && url.pathname === '/' + TEST_DB
    && url.hostname && url.username && !url.search && !url.hash, 'Requires a plain PostgreSQL URL for mon_mariage_test');
  // The disabled child process creates the organizer first, so it keeps the parent's password for the login below.
  const organizerPassword = (disabled && process.env.BOOTSTRAP_ORGANIZER_PASSWORD) || randomBytes(24).toString('hex');
  Object.assign(process.env, {
    DB_HOST: url.hostname, DB_PORT: url.port || '5432', DB_USER: decodeURIComponent(url.username),
    DB_PASSWORD: decodeURIComponent(url.password), DB_NAME: TEST_DB, DB_SSL: 'false', DB_SYNCHRONIZE: 'true',
    NODE_ENV: 'test', SMTP_HOST: '', SMTP_USER: '', SMTP_PASSWORD: '', WEDDING_DATE: '2027-07-16', TIMEZONE: 'Europe/Paris',
    BOOTSTRAP_ORGANIZER_EMAIL: 'organisateur@example.invalid', BOOTSTRAP_ORGANIZER_PASSWORD: organizerPassword,
    SESSION_SECRET: randomBytes(32).toString('hex'), MCP_TOKEN_PEPPER: randomBytes(32).toString('hex'),
    MCP_ENABLED: String(!disabled), MCP_READ_ONLY: 'false', MCP_TOOLSETS: '', MCP_BOOTSTRAP_TOKEN_SHA256: '',
  });
  return raw;
}

async function startApp() {
  // AppModule selects its modules at import time. Load only after configuring the test DB.
  const { AppModule } = require('../dist/app.module');
  // Same HTTP setup as main.ts.
  const app = await NestFactory.create(AppModule, { logger: false, abortOnError: false, bodyParser: false });
  app.setGlobalPrefix('api');
  registerBodyParsers(app);
  await app.listen(0, '127.0.0.1');
  return { app, url: new URL('/api/mcp', await app.getUrl()) };
}

function createClient(url, token) {
  const transport = new StreamableHTTPClientTransport(url, {
    requestInit: { headers: token ? { Authorization: 'Bearer ' + token } : {} },
  });
  const client = new Client({ name: 'integration-postgres', version: '1' });
  return { client, connect: () => client.connect(transport) };
}

async function expectHttpError(url, token, code) {
  const { client, connect } = createClient(url, token);
  try { await assert.rejects(connect(), error => error.code === code, 'Expected MCP HTTP ' + code); }
  finally { await client.close(); }
}

async function prepareDatabase(url) {
  const pg = new PgClient({ connectionString: url });
  await pg.connect();
  try {
    assert.equal((await pg.query('SELECT current_database() AS name')).rows[0].name, TEST_DB);
    await pg.query('DROP SCHEMA public CASCADE');
    await pg.query('CREATE SCHEMA public');
    // Separate process tests a real disabled startup before the MCP tables exist.
    execFileSync(process.execPath, [__filename, '--disabled'], { stdio: 'inherit' });
    const mcpTables = await pg.query("SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND left(tablename, 4) = 'mcp_'");
    assert.deepEqual(mcpTables.rows, []);
    const sql = readFileSync(join(__dirname, '../sql/2026-12-02-mcp-foundation.sql'), 'utf8');
    await pg.query(sql);
    await pg.query(sql);
    // The civil script rebuilds the civil tables; a room left without ambiance stands for one created before that column.
    await pg.query('DROP TABLE civil_room_photos, civil_stays, civil_rooms, civil_venue');
    const civilSql = readFileSync(join(__dirname, '../sql/2026-12-02-civil.sql'), 'utf8');
    await pg.query(civilSql);
    await pg.query(civilSql);
    await pg.query("INSERT INTO civil_venue (name) VALUES ('Lieu existant')");
    await pg.query(`INSERT INTO civil_rooms (building, name, "bedType", beds) VALUES ('Maison de la Forêt', 'Fougère', 'double', 1)`);
  } finally { await pg.end(); }
  const db = new DataSource({ type: 'postgres', url, entities: [
    join(__dirname, '../dist/mcp/entities/*.entity.js'), join(__dirname, '../dist/civil/*.entity.js'),
  ] });
  await db.initialize();
  try {
    const changes = await db.driver.createSchemaBuilder().log();
    assert.deepEqual(changes.upQueries.map(change => change.query), [], 'Manual migration must match TypeORM');
  } finally { await db.destroy(); }
}

const rawCall = (client, name, args) => client.callTool({ name, arguments: args });
async function call(client, name, args = {}) {
  const result = await rawCall(client, name, args);
  if (result.isError) throw new Error(name + ' — ' + result.content[0].text);
  return JSON.parse(result.content[0].text);
}
async function expectToolError(client, name, args, message) {
  const result = await rawCall(client, name, args);
  assert.equal(result.isError, true, name);
  assert.match(result.content[0].text, message);
}
async function remove(client, name, args) {
  const preview = await call(client, name, args);
  assert.equal(preview.confirmation_required, true, name);
  return call(client, name, { ...args, confirmation_token: preview.confirmation_token });
}

async function checklist(client) {
  const { group } = await call(client, 'todos_create_group', { title: 'Préparer les plans' });
  const { task } = await call(client, 'todos_create_task', { group_id: group.id, label: 'Imprimer' });
  await call(client, 'todos_set_task_done', { task_id: task.id, done: true });
  const preview = await call(client, 'todos_delete_group', { group_id: group.id });
  assert.equal(preview.impact.tasks_deleted, 1);
  const confirmation = preview.confirmation_token;
  await expectToolError(client, 'todos_delete_group', { group_id: randomUUID(), confirmation_token: confirmation }, /confirmation/i);
  await expectToolError(client, 'todos_delete_task', { task_id: task.id, confirmation_token: confirmation }, /confirmation/i);
  assert.equal((await call(client, 'todos_list', { group_id: group.id })).tasks[0].done, true);
  await call(client, 'todos_delete_group', { group_id: group.id, confirmation_token: confirmation });
  const after = await call(client, 'todos_list', { group_id: group.id });
  assert.equal(after.tasks.length, 0);
  assert.ok(!after.groups.some(item => item.id === group.id));
  return confirmation;
}

async function finances(client, email, phone) {
  const { category } = await call(client, 'budget_create_category', { name: 'Repas test', estimated: 100 });
  const { item } = await call(client, 'budget_create_item', { category_id: category.id, label: 'Menu', amount: 20, date: '2027-07-16' });
  await call(client, 'budget_update_item', { item_id: item.id, amount: 35.5 });
  assert.equal((await call(client, 'budget_get', { category_id: category.id })).totals.spent, 35.5);
  await remove(client, 'budget_delete_category', { category_id: category.id });
  await expectToolError(client, 'budget_get', { category_id: category.id }, /introuvable/i);

  const { vendor } = await call(client, 'vendors_create', { category: 'traiteur', name: 'Traiteur test', email, phone });
  await call(client, 'vendors_set_status', { vendor_id: vendor.id, status: 'reserve' });
  assert.equal((await call(client, 'vendors_get', { vendor_id: vendor.id })).status, 'reserve');
  await remove(client, 'vendors_delete', { vendor_id: vendor.id });
  assert.equal((await call(client, 'vendors_list', { text: 'Traiteur test' })).total, 0);
}

async function civil(client, personId, service) {
  assert.equal((await call(client, 'civil_get_state')).rooms.find(row => row.name === 'Fougère').ambiance, 'calme',
    'Startup fills the ambiance of rooms created before the column');
  await call(client, 'civil_update_venue', { name: 'Mairie test' });
  const { room } = await call(client, 'civil_create_room', { building: 'Annexe', name: 'Est', bed_type: 'single', beds: 1 });
  await call(client, 'civil_update_room', { room_id: room.id, name: 'Ouest' });
  await call(client, 'civil_set_stay', { person_id: personId, room_id: room.id, arrival_at: '2027-07-14T10:00', departure_at: '2027-07-15T11:00' });
  const state = await call(client, 'civil_get_state');
  assert.equal(state.venue.name, 'Mairie test');
  assert.equal(state.rooms.find(row => row.id === room.id).name, 'Ouest');
  assert.equal(state.stays.find(row => row.person_id === personId).room_id, room.id);
  const { movements } = await call(client, 'civil_get_schedule', { date: '2027-07-14' });
  assert.ok(movements.some(row => row.person_id === personId && row.kind === 'arrival'));
  const photo = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), randomBytes(2048)]);
  const [{ id: photoId }] = (await service.addPhoto(room.id, { data: photo.toString('base64') })).rooms.find(row => row.id === room.id).photos;
  const served = await service.photo(photoId);
  assert.equal(served.contentType, 'image/jpeg');
  assert.ok(Buffer.from(served.data).equals(photo), 'Photo bytes survive bytea');
  assert.equal((await call(client, 'civil_get_state')).rooms.find(row => row.id === room.id).photo_count, 1);
  await remove(client, 'civil_delete_room', { room_id: room.id });
  assert.ok(!(await call(client, 'civil_get_state')).rooms.some(row => row.id === room.id));
  await assert.rejects(service.photo(photoId), /introuvable/);
}

async function placements(housing, seating, people) {
  const { house } = await call(housing, 'housing_create_house', { name: 'Logement test' });
  const { room } = await call(housing, 'housing_create_room', { house_id: house.id, name: 'Est', beds: 1, bed_type: 'single' });
  await call(housing, 'housing_update_room', { room_id: room.id, name: 'Ouest' });
  const nights = { from: '2027-07-15', until: '2027-07-16' };
  const bookings = people.map(person => ({ person_id: person.id, room_id: room.id, ...nights }));
  await expectToolError(housing, 'housing_bulk_assign', { assignments: bookings.slice(0, 2) }, /complète/);
  const calendar = () => call(housing, 'housing_get_calendar');
  assert.equal((await calendar()).bookings.length, 0, 'First write must roll back when second fails');
  await call(housing, 'housing_bulk_assign', { assignments: bookings.slice(0, 1), dry_run: true });
  assert.equal((await calendar()).bookings.length, 0);
  const competing = await Promise.all(bookings.slice(0, 2).map(assignment => rawCall(housing, 'housing_bulk_assign', { assignments: [assignment] })));
  assert.equal(competing.filter(result => !result.isError).length, 1);
  assert.match(competing.find(result => result.isError).content[0].text, /complète/);
  const { bookings: [booked, ...others] } = await calendar();
  assert.equal(others.length, 0);
  assert.ok(bookings.slice(0, 2).some(assignment => assignment.person_id === booked.person_id));
  assert.equal(booked.room_id, room.id);

  const { table } = await call(seating, 'seating_create_table', { name: 'Dîner test', seats: 3 });
  const seats = people.map((person, i) => ({ person_id: person.id, table_id: table.id, seat: i + 1 }));
  await expectToolError(seating, 'seating_bulk_assign', { assignments: [seats[0], { ...seats[1], person_id: randomUUID() }] }, /introuvable|inconnu/i);
  assert.equal((await call(seating, 'seating_get_plan')).totals.seated, 0);
  await call(seating, 'seating_bulk_assign', { assignments: seats });
  await expectToolError(seating, 'seating_update_table', { table_id: table.id, seats: 2 }, /assis/);
  await call(seating, 'seating_update_table', { table_id: table.id, name: 'Dîner au jardin' });
  return { booked: booked.person_id, house: house.id, table: table.id };
}

// The administration creates and revokes tokens over the organizer's session, like the web page does.
async function adminTokens(url, secrets) {
  const route = path => new URL(path, url);
  assert.equal((await fetch(route('/api/admin/mcp-tokens'))).status, 401, 'Token administration requires a session');
  const login = await fetch(route('/api/auth/login'), { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: process.env.BOOTSTRAP_ORGANIZER_EMAIL, password: process.env.BOOTSTRAP_ORGANIZER_PASSWORD }) });
  assert.ok(login.ok, 'Organizer login');
  const { csrfToken } = await login.json();
  const cookie = login.headers.getSetCookie().map(value => value.split(';')[0]).join('; ');
  const headers = { cookie, 'x-csrf-token': csrfToken, 'content-type': 'application/json' };
  const created = await fetch(route('/api/admin/mcp-tokens'), { method: 'POST', headers,
    body: JSON.stringify({ label: 'Agent admin', access: 'read-only', expiresInDays: 365 }) });
  assert.equal(created.status, 201);
  const { token, tokens } = await created.json();
  secrets.push(token);
  const row = tokens.find(item => item.label === 'Agent admin');
  assert.deepEqual([row.access, row.state], ['read-only', 'active']);
  assert.equal(Math.round((new Date(row.expiresAt).getTime() - Date.now()) / 86_400_000), 365, 'A token can last a year');
  assert.ok(!JSON.stringify(tokens).includes('tokenHash'), 'Token list hides hashes');
  const sdk = createClient(url, token);
  try {
    await sdk.connect();
    const names = (await sdk.client.listTools()).tools.map(tool => tool.name);
    assert.ok(names.includes('todos_list') && !names.includes('todos_create_group'), 'Read-only token lists read tools only');
  } finally { await sdk.client.close(); }
  const revoked = await fetch(route('/api/admin/mcp-tokens/' + row.id), { method: 'DELETE', headers });
  assert.equal(revoked.status, 200);
  assert.equal((await revoked.json()).find(item => item.id === row.id).state, 'revoked');
  await expectHttpError(url, token, 401);
}

async function run(app, url) {
  const db = app.get(DataSource);
  const tokens = app.get(McpTokensService);
  const clients = [];
  const secrets = [process.env.MCP_TOKEN_PEPPER, process.env.BOOTSTRAP_ORGANIZER_PASSWORD];
  const issue = async scopes => {
    const result = await tokens.createToken({ label: 'Test ' + scopes, scopes: parseScopeSpec(scopes) });
    secrets.push(result.token, result.entity.tokenHash);
    return result;
  };
  const connect = async scopes => {
    const { token } = await issue(scopes);
    const sdk = createClient(url, token);
    clients.push(sdk.client);
    await sdk.connect();
    return sdk.client;
  };
  try {
    // Every route still parses JSON bodies, not only the MCP endpoint: an unread body makes login fail with 500.
    const login = await fetch(new URL('/api/auth/login', url), { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: process.env.BOOTSTRAP_ORGANIZER_EMAIL, password: 'not-the-password' }) });
    assert.equal(login.status, 401, 'Login reads its JSON body');
    const expired = await issue('all');
    await db.getRepository('McpTokenEntity').update(expired.entity.id, { expiresAt: new Date(0) });
    const revoked = await issue('all');
    await tokens.revokeToken(revoked.entity.id);
    for (const token of [null, 'mmcp_' + randomBytes(32).toString('base64url'), expired.token, revoked.token]) {
      await expectHttpError(url, token, 401);
    }
    for (const method of ['GET', 'DELETE']) {
      const response = await fetch(url, { method });
      assert.equal(response.status, 405);
      assert.equal(response.headers.get('allow'), 'POST');
    }
    await adminTokens(url, secrets);
    const reader = await connect('todos:view');
    assert.deepEqual((await reader.listTools()).tools.map(tool => tool.name).sort(), ['mcp_whoami', 'todos_list']);
    await expectToolError(reader, 'todos_create_group', { title: 'Interdit' }, /droit manquant/i);
    assert.ok(!(await call(reader, 'todos_list')).groups.some(group => group.title === 'Interdit'));

    const admin = await connect('all');
    assert.equal((await call(admin, 'wedding_get_overview')).config.wedding_date, '2027-07-16');
    const accounts = await call(admin, 'admin_list_accounts');
    assert.ok(accounts.accounts.some(account => account.is_organizer));
    assert.ok(await call(admin, 'mcp_whoami'));
    secrets.push(await checklist(await connect('todos:edit')));
    const email = 'prestataire@example.invalid', phone = '0611223344';
    await finances(await connect('vendors:edit,budget:edit'), email, phone);
    secrets.push(email, phone);

    const guests = await connect('guests:edit,housing:view,seating:view');
    const guestArgs = { first_name: 'Camille', category: 'amis', rsvp: 'confirmed', needs_housing: true, idempotency_key: randomUUID() };
    const race = await Promise.all([rawCall(guests, 'guests_create', guestArgs), rawCall(guests, 'guests_create', guestArgs)]);
    const succeeded = race.filter(result => !result.isError);
    assert.ok(succeeded.length >= 1);
    const { guest } = await call(guests, 'guests_create', guestArgs);
    for (const result of succeeded) assert.equal(JSON.parse(result.content[0].text).guest.id, guest.id);
    assert.equal((await call(guests, 'guests_list', { text: 'Camille' })).total, 1);
    await expectToolError(guests, 'guests_create', { ...guestArgs, first_name: 'Autre' }, /idempotence|clé/i);
    const people = [guest];
    for (const first_name of ['Alix', 'Lou']) people.push((await call(guests, 'guests_create', { first_name, category: 'amis', rsvp: 'confirmed', needs_housing: true })).guest);
    const { token: invite } = await call(guests, 'guests_issue_invite_link', { guest_id: guest.id });
    assert.ok(invite);
    secrets.push(invite);
    const guestList = await call(guests, 'guests_list');
    assert.ok(!JSON.stringify(guestList).includes(invite));
    // The civil page only lists households invited to the civil wedding.
    await expectToolError(await connect('housing:edit'), 'civil_set_stay', { person_id: guest.id, arrival_at: '2027-07-14T10:00' }, /introuvable/i);
    assert.equal((await call(guests, 'guests_update', { guest_id: guest.id, patch: { invited_civil: true, civil_rsvp: 'confirmed' } })).guest.invited_civil, true);
    await civil(await connect('housing:edit'), guest.id, app.get(CivilService));
    const housing = await connect('housing:edit'), seating = await connect('seating:edit');
    const ids = await placements(housing, seating, people);
    await call(guests, 'guests_set_rsvp', { person_id: ids.booked, rsvp: 'declined' });
    const declined = (await call(guests, 'guests_get', { guest_id: ids.booked })).people[0];
    assert.deepEqual(declined.housing.nights, []);
    assert.equal(declined.seating, null);
    await remove(housing, 'housing_delete_house', { house_id: ids.house });
    assert.equal((await call(housing, 'housing_list_houses')).houses.length, 0);
    await remove(seating, 'seating_delete_table', { table_id: ids.table });
    assert.equal((await call(seating, 'seating_get_plan')).totals.tables, 0);

    const weeks = await connect('final_weeks:edit');
    const { created: [task] } = await call(weeks, 'final_weeks_create_tasks', { title: 'Monter les tables', scheduled_at: '2027-07-15T09:00', category: 'wedding' });
    await call(weeks, 'final_weeks_set_task_status', { task_id: task.id, status: 'done' });
    assert.ok((await call(weeks, 'final_weeks_list_tasks', { status: 'done' })).tasks.some(item => item.id === task.id));
    await remove(weeks, 'final_weeks_delete_task', { task_id: task.id });
    assert.ok(!(await call(weeks, 'final_weeks_list_tasks')).tasks.some(item => item.id === task.id));
    await remove(guests, 'guests_delete', { guest_id: guest.id });
    await expectToolError(guests, 'guests_get', { guest_id: guest.id }, /introuvable/i);

    const audit = await db.getRepository('McpAuditLogEntity').find();
    // Four rejected tokens up front, then the token revoked from the administration.
    assert.equal(audit.filter(row => row.tokenId === null && row.status === 'refused').length, 5);
    assert.equal(audit.filter(row => row.tool === 'todos_create_group' && row.status === 'refused').length, 1);
    assert.ok(audit.some(row => row.tool === 'housing_bulk_assign' && row.status === 'error'));
    const writes = audit.filter(row => row.tool === 'vendors_create' && row.status === 'ok');
    assert.equal(writes.length, 1);
    assert.ok(writes[0].args.email.includes('*') && writes[0].args.phone.includes('*'));
    assert.equal(writes[0].entityIds.length, 1);
    const serialized = JSON.stringify(audit);
    for (const secret of secrets) assert.ok(!serialized.includes(secret), 'Audit contains an unredacted credential or contact');
  } finally { await Promise.all(clients.map(client => client.close())); }
}

async function main() {
  const testUrl = configure();
  if (!disabled) await prepareDatabase(testUrl);
  const { app, url } = await startApp();
  try {
    if (disabled) {
      await expectHttpError(url, null, 404);
      assert.equal((await fetch(new URL('/api/admin/mcp-tokens', url))).status, 404, 'Token administration is off with MCP');
    }
    else {
      await run(app, url);
      console.log('PostgreSQL MCP — migration, HTTP SDK, token administration, permissions, CRUD, confirmations, concurrency, rollback and audit passed');
    }
  } finally { await app.close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
