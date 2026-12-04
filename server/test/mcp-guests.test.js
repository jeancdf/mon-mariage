const assert = require('node:assert/strict');
const { describe, it } = require('node:test');
const { randomUUID } = require('node:crypto');
const { GuestsService } = require('../dist/guests/guests.service');
const { GuestEntity } = require('../dist/guests/guest.entity');
const { RoomGuestEntity } = require('../dist/housing/room-guest.entity');
const { HouseEntity } = require('../dist/housing/house.entity');
const { RoomEntity } = require('../dist/housing/room.entity');
const { HousingStayEntity } = require('../dist/housing/housing-stay.entity');
const { CivilStayEntity } = require('../dist/civil/civil-stay.entity');
const { TableGuestEntity } = require('../dist/seating/table-guest.entity');
const { SeatingTableEntity } = require('../dist/seating/seating-table.entity');
const { PresenceEntity } = require('../dist/final-weeks/entities/presence.entity');
const { AccountEntity } = require('../dist/auth/entities/account.entity');
const { guestsTools } = require('../dist/mcp/tools/guests.tools');
const { McpToolError } = require('../dist/mcp/tools/tool-helpers');

const guest = (id, patch = {}) => ({ id, firstName: 'Paul', lastName: 'Martin', email: '',
  organizationRole: 'other', category: 'amis', rsvp: 'confirmed', hasPlusOne: false,
  plusOneName: '', plusOneRsvp: 'pending', kids: [], events: ['dinner'], dietary: '', transport: '',
  needsHousing: true, notes: 'private', inviteToken: `SECRET-token-${id}-0123456789`, inviteTokenCreatedAt: new Date(0), ...patch,
});

function fixture() {
  let state = new Map();
  const repositories = new Map();
  const rows = entity => { if (!state.has(entity)) state.set(entity, []); return state.get(entity); };
  const matches = (row, where = {}) => Object.entries(where).every(([key, value]) =>
    value?.type === 'in' ? value.value.includes(row[key]) : value?.type === 'isNull' ? row[key] == null : row[key] === value);
  const manager = {
    query: async () => undefined,
    getRepository(entity) {
      if (repositories.has(entity)) return repositories.get(entity);
      const repository = {
        manager,
        create: input => structuredClone(input),
        find: async (options = {}) => rows(entity).filter(row => matches(row, options.where)).map(row => structuredClone(row)),
        findOne: async options => structuredClone(rows(entity).find(row => matches(row, options.where)) ?? null),
        save: async input => {
          const key = entity === HousingStayEntity ? 'guestId' : 'id';
          const saved = { ...structuredClone(input), [key]: input[key] || randomUUID() };
          const index = rows(entity).findIndex(row => row[key] === saved[key]);
          if (index < 0) rows(entity).push(saved); else rows(entity)[index] = saved;
          return structuredClone(saved);
        },
        delete: async condition => {
          const before = rows(entity).length;
          state.set(entity, rows(entity).filter(row => !matches(row, typeof condition === 'string' ? { id: condition } : condition)));
          return { affected: before - rows(entity).length };
        },
      };
      repositories.set(entity, repository);
      return repository;
    },
    async transaction(work) {
      const snapshot = new Map([...state].map(([entity, values]) => [entity, structuredClone(values)]));
      try { return await work(manager); } catch (error) { state = snapshot; throw error; }
    },
  };
  const accounts = { withManager: () => accounts, assertGuestAccountEmail: async () => {},
    syncGuestAccount: async value => { if (value.firstName === 'FAIL') throw new Error('account write failed'); },
    reconcileGuestAccounts: async () => {},
  };
  const guests = new GuestsService(manager.getRepository(GuestEntity), manager.getRepository(RoomGuestEntity), manager.getRepository(TableGuestEntity), accounts);
  rows(GuestEntity).push(guest('g'), guest('other', { firstName: 'Anne', lastName: 'Durand' }));
  rows(HouseEntity).push({ id: 'house', name: 'Maison' });
  rows(RoomEntity).push({ id: 'room', houseId: 'house', name: 'Studio', beds: 2, bedType: 'double' });
  rows(SeatingTableEntity).push({ id: 'tab', name: 'Table 1', seats: 8 });
  const tools = new Map(guestsTools({ guests }).map(tool => [tool.name, tool]));
  const ctxFor = (can = () => true) => ({ can, audit: { entityIds: [] } });
  const call = async (name, args, ctx = ctxFor()) => {
    const tool = tools.get(name);
    const parsed = tool.input.strict().parse(args);
    return { result: await tool.handler(parsed, ctx), ctx };
  };
  const preview = async (name, args) => tools.get(name).preview(tools.get(name).input.parse(args), ctxFor());
  return { rows, guests, tools, call, preview, ctxFor };
}

const withPlacements = (f, personId) => {
  f.rows(RoomGuestEntity).push({ id: `r-${personId}`, guestId: personId, roomId: 'room', night: '2027-07-16' }, { id: `r2-${personId}`, guestId: personId, roomId: 'room', night: '2027-07-17' });
  f.rows(TableGuestEntity).push({ id: `t-${personId}`, guestId: personId, tableId: 'tab', seat: 1 });
  f.rows(PresenceEntity).push({ guestPersonId: personId });
  f.rows(HousingStayEntity).push({ guestId: personId, arrivalDate: '2027-07-15', departureDate: '2027-07-18' });
  f.rows(CivilStayEntity).push({ personId, roomId: null, arrivalAt: '2027-06-12T16:00', departureAt: null });
};

const countOf = (f, entity) => f.rows(entity).length;

describe('MCP guests tools: definitions and reads', () => {
  it('declares every guests tool with a preview on destructive ones', () => {
    const f = fixture();
    assert.deepEqual([...f.tools.keys()].sort(), ['guests_add_kid', 'guests_create', 'guests_delete', 'guests_dietary_report', 'guests_find_duplicates',
      'guests_get', 'guests_import_batch', 'guests_issue_invite_link', 'guests_list', 'guests_mark_invitation_sent', 'guests_regenerate_invite_link', 'guests_remove_kid',
      'guests_rsvp_summary', 'guests_set_plus_one', 'guests_set_rsvp', 'guests_update'].sort());
    for (const tool of f.tools.values()) {
      assert.equal(tool.toolset, 'guests');
      assert.ok(tool.access.length, tool.name);
      if (tool.mode === 'D') assert.ok(tool.preview, tool.name);
    }
  });

  it('never exposes invite tokens in lists, details or writes', async () => {
    const f = fixture();
    f.rows(GuestEntity)[0].kids = [{ id: 'kid', name: 'Tom', age: 6, rsvp: 'pending' }];
    const outputs = [
      (await f.call('guests_list', {})).result,
      (await f.call('guests_get', { guest_id: 'g' })).result,
      (await f.call('guests_create', { first_name: 'Zoe', category: 'amis' })).result,
      (await f.call('guests_update', { guest_id: 'g', patch: { notes: 'x' } })).result,
      (await f.call('guests_set_rsvp', { person_id: 'kid', rsvp: 'confirmed' })).result,
      (await f.call('guests_find_duplicates', {})).result,
      (await f.call('guests_dietary_report', {})).result,
      (await f.call('guests_rsvp_summary', {})).result,
      (await f.call('guests_import_batch', { guests: [{ id: 'g', notes: 'y' }] })).result,
    ];
    for (const output of outputs) assert.doesNotMatch(JSON.stringify(output), /SECRET|inviteToken|inviteTokenCreatedAt/);
    assert.equal(outputs[0].guests.find(item => item.id === 'g').has_invite_link, true);
  });

  it('filters, paginates and searches without accents', async () => {
    const f = fixture();
    f.rows(GuestEntity).push(guest('c', { firstName: 'Zoé', lastName: 'Lenfant', category: 'famille-elle', rsvp: 'pending', events: ['ceremony'], needsHousing: false }));
    const { result } = await f.call('guests_list', { text: 'zoe' });
    assert.deepEqual(result.guests.map(item => item.id), ['c']);
    assert.equal((await f.call('guests_list', { rsvp: 'pending' })).result.total, 1);
    assert.equal((await f.call('guests_list', { event: 'ceremony', category: 'famille-elle' })).result.total, 1);
    assert.equal((await f.call('guests_list', { needs_housing: false })).result.total, 1);
    const page = (await f.call('guests_list', { limit: 1 })).result;
    assert.equal(page.guests.length, 1);
    assert.ok(page.next_cursor);
  });

  it('shows rooms, stay and seat per person only with the matching view rights', async () => {
    const f = fixture();
    withPlacements(f, 'g');
    const full = (await f.call('guests_get', { guest_id: 'g' })).result.people[0];
    assert.equal(full.housing.nights.length, 2);
    assert.equal(full.housing.nights[0].room, 'Studio');
    assert.deepEqual(full.housing.stay, { arrival_date: '2027-07-15', departure_date: '2027-07-18' });
    assert.deepEqual(full.seating, { table: 'Table 1', seat: 1 });
    const limited = (await f.call('guests_get', { guest_id: 'g' }, f.ctxFor(() => false))).result.people[0];
    assert.equal('housing' in limited, false);
    assert.equal('seating' in limited, false);
    await assert.rejects(() => f.call('guests_get', { guest_id: 'nope' }), McpToolError);
  });

  it('counts RSVP per person, dietary groups and duplicates', async () => {
    const f = fixture();
    f.rows(GuestEntity).splice(0, 2,
      guest('a', { firstName: 'Marie', lastName: 'Dupont', dietary: 'Végétarien, sans gluten', hasPlusOne: true, plusOneName: 'Jean Roux', plusOneRsvp: 'declined', kids: [{ id: 'k', name: 'Tom', age: 4, rsvp: 'pending' }], email: 'm@x.fr' }),
      guest('b', { firstName: 'Marie', lastName: 'Dupond', dietary: 'vegetarien', email: 'm@x.fr', rsvp: 'pending' }),
      guest('c', { firstName: 'Jean', lastName: 'Roux', needsHousing: false }));
    const summary = (await f.call('guests_rsvp_summary', {})).result;
    assert.deepEqual(summary.people, { confirmed: 2, pending: 2, declined: 1, total: 5 });
    assert.equal(summary.kids.total, 1);
    assert.equal(summary.groups.enfants.total, 1);
    assert.equal(summary.housing_requested.confirmed, 1);
    assert.equal((await f.call('guests_rsvp_summary', { group_by: 'rsvp' })).result.groups.declined.total, 1);
    assert.equal((await f.call('guests_rsvp_summary', { group_by: 'event' })).result.groups.dinner.total, 5);
    const dietary = (await f.call('guests_dietary_report', {})).result.groups;
    assert.equal(dietary.find(item => norm(item.diet) === 'vegetarien').people_count, 1);
    assert.equal((await f.call('guests_dietary_report', { only_confirmed: false })).result.groups.find(item => norm(item.diet) === 'vegetarien').people_count, 3 + 1);
    const duplicates = (await f.call('guests_find_duplicates', {})).result.duplicates;
    assert.equal(duplicates.length, 2);
    assert.ok(duplicates.some(pair => pair.reasons.includes('même e-mail')));
    assert.ok(duplicates.some(pair => pair.reasons.some(reason => reason.includes('+1'))));
  });
});

const norm = value => value.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

describe('MCP guests tools: household writes', () => {
  it('creates a household and flags the account sync', async () => {
    const f = fixture();
    const { result, ctx } = await f.call('guests_create', { first_name: 'Léa', last_name: 'Roy', category: 'temoins', email: 'lea@x.fr', organization_role: 'witness', kids: [{ name: 'Mini', age: 3 }] });
    assert.equal(result.guest.kids.length, 1);
    assert.match(result.effects[0], /compte invité/);
    assert.deepEqual(ctx.audit.entityIds, [result.guest.id]);
    assert.equal(countOf(f, GuestEntity), 3);
    await assert.rejects(() => f.call('guests_create', { first_name: 'X', category: 'amis', kids: [{ name: 'Old', age: 30 }] }), /./);
    await assert.rejects(() => f.call('guests_create', { first_name: 'X', category: 'amis', email: 'pas-un-mail' }), /e-mail/);
  });

  it('a declined RSVP frees rooms and seats, keeps stay and presence, and says so', async () => {
    const f = fixture();
    withPlacements(f, 'g');
    const { result, ctx } = await f.call('guests_set_rsvp', { person_id: 'g', rsvp: 'declined' });
    assert.equal(countOf(f, RoomGuestEntity), 0);
    assert.equal(countOf(f, TableGuestEntity), 0);
    assert.equal(countOf(f, PresenceEntity), 1);
    assert.equal(countOf(f, HousingStayEntity), 1);
    assert.match(result.effects[0], /2 nuits de chambre.*1 place à table.*libéré/);
    assert.equal(ctx.audit.before.rsvp, 'confirmed');
    assert.equal(ctx.audit.after.rsvp, 'declined');
    assert.equal(f.rows(GuestEntity)[0].inviteToken, 'SECRET-token-g-0123456789');
  });

  it('sets the RSVP of a plus-one and of a kid without touching the others', async () => {
    const f = fixture();
    f.rows(GuestEntity)[0].hasPlusOne = true;
    f.rows(GuestEntity)[0].kids = [{ id: 'kid', name: 'Tom', age: 6, rsvp: 'pending' }, { id: 'kid2', name: 'Lou', age: 2, rsvp: 'pending' }];
    withPlacements(f, 'g__plus_one');
    await f.call('guests_set_rsvp', { person_id: 'g__plus_one', rsvp: 'declined' });
    assert.equal(f.rows(GuestEntity)[0].plusOneRsvp, 'declined');
    assert.equal(f.rows(GuestEntity)[0].rsvp, 'confirmed');
    assert.equal(countOf(f, RoomGuestEntity), 0);
    await f.call('guests_set_rsvp', { person_id: 'kid2', rsvp: 'confirmed' });
    assert.deepEqual(f.rows(GuestEntity)[0].kids.map(kid => kid.rsvp), ['pending', 'confirmed']);
    await assert.rejects(() => f.call('guests_set_rsvp', { person_id: 'other__plus_one', rsvp: 'declined' }), McpToolError);
    await assert.rejects(() => f.call('guests_set_rsvp', { person_id: 'ghost', rsvp: 'declined' }), McpToolError);
  });

  it('adds and removes a plus-one, freeing its placements', async () => {
    const f = fixture();
    const added = (await f.call('guests_set_plus_one', { guest_id: 'g', has_plus_one: true, name: 'Lea', rsvp: 'confirmed' })).result;
    assert.equal(added.guest.plus_one_name, 'Lea');
    assert.equal(added.guest.plus_one_rsvp, 'confirmed');
    withPlacements(f, 'g__plus_one');
    const removed = (await f.call('guests_set_plus_one', { guest_id: 'g', has_plus_one: false })).result;
    assert.equal(removed.guest.has_plus_one, false);
    for (const entity of [RoomGuestEntity, TableGuestEntity, PresenceEntity, HousingStayEntity]) assert.equal(countOf(f, entity), 0);
    assert.match(removed.effects[0], /retiré\(e\) du foyer.*séjour/);
  });

  it('adds a kid with its id, refuses duplicates and removes it with all placements', async () => {
    const f = fixture();
    const added = (await f.call('guests_add_kid', { guest_id: 'g', name: 'Tom', age: 6 })).result;
    assert.ok(added.kid_id);
    assert.equal(added.guest.kids[0].rsvp, 'pending');
    await assert.rejects(() => f.call('guests_add_kid', { guest_id: 'g', name: 'tom', age: 7 }), McpToolError);
    await assert.rejects(() => f.call('guests_add_kid', { guest_id: 'g', name: 'Old', age: 18 }), /./);
    withPlacements(f, added.kid_id);
    const plan = await f.preview('guests_remove_kid', { guest_id: 'g', kid_id: added.kid_id });
    assert.deepEqual(plan.impact, { kid: 'Tom', room_nights: 2, seats: 1, presences: 1, stays: 1, civil_stays: 1 });
    assert.equal(countOf(f, RoomGuestEntity), 2);
    const removed = (await f.call('guests_remove_kid', { guest_id: 'g', kid_id: added.kid_id })).result;
    assert.equal(removed.guest.kids.length, 0);
    for (const entity of [RoomGuestEntity, TableGuestEntity, PresenceEntity, HousingStayEntity]) assert.equal(countOf(f, entity), 0);
    await assert.rejects(() => f.call('guests_remove_kid', { guest_id: 'g', kid_id: 'ghost' }), McpToolError);
  });

  it('previews then deletes a household with its placements and linked account', async () => {
    const f = fixture();
    f.rows(AccountEntity).push({ id: 'acc', guestId: 'g', status: 'pending' });
    withPlacements(f, 'g');
    const plan = await f.preview('guests_delete', { guest_id: 'g' });
    assert.match(plan.summary, /2 nuits de chambre.*1 place à table.*1 présence.*1 séjour.*compte lié/);
    assert.equal(plan.impact.linked_account, 'pending');
    assert.equal(plan.impact.civil_stays, 1);
    assert.equal(countOf(f, GuestEntity), 2);
    const { result, ctx } = await f.call('guests_delete', { guest_id: 'g' });
    assert.equal(result.deleted.id, 'g');
    assert.equal(countOf(f, GuestEntity), 1);
    assert.equal(countOf(f, CivilStayEntity), 0);
    for (const entity of [RoomGuestEntity, TableGuestEntity, PresenceEntity, HousingStayEntity]) assert.equal(countOf(f, entity), 0);
    assert.doesNotMatch(JSON.stringify(ctx.audit), /SECRET/);
  });
});

describe('MCP guests tools: invite links', () => {
  it('returns the existing link, creates a missing one and never audits the token', async () => {
    const f = fixture();
    const existing = await f.call('guests_issue_invite_link', { guest_id: 'g' });
    assert.equal(existing.result.token, 'SECRET-token-g-0123456789');
    assert.equal(existing.result.path, '/i/SECRET-token-g-0123456789');
    assert.equal(existing.result.created, false);
    f.rows(GuestEntity)[0].inviteToken = null;
    const created = await f.call('guests_issue_invite_link', { guest_id: 'g' });
    assert.equal(created.result.created, true);
    assert.ok(created.result.token.length >= 32);
    assert.doesNotMatch(JSON.stringify(created.ctx.audit), new RegExp(created.result.token));
  });

  it('marks the invitation as sent and lists the households still to invite', async () => {
    const f = fixture();
    const toInvite = async () => (await f.call('guests_list', { invitation_sent: false })).result.guests.map(guest => guest.id);
    assert.deepEqual(await toInvite(), ['g', 'other']);
    const { result } = await f.call('guests_mark_invitation_sent', { guest_id: 'g' });
    assert.equal(result.invitation_sent, true);
    assert.equal(f.rows(GuestEntity)[0].invitationSent, true);
    assert.deepEqual(await toInvite(), ['other']);
    await f.call('guests_mark_invitation_sent', { guest_id: 'g', sent: false });
    assert.equal(f.rows(GuestEntity)[0].invitationSent, false);
  });

  it('regenerates a link, invalidating the old one, with a clear preview', async () => {
    const f = fixture();
    const plan = await f.preview('guests_regenerate_invite_link', { guest_id: 'g' });
    assert.match(plan.summary, /invalide le lien déjà envoyé/);
    const { result, ctx } = await f.call('guests_regenerate_invite_link', { guest_id: 'g' });
    assert.notEqual(result.token, 'SECRET-token-g-0123456789');
    assert.equal(f.rows(GuestEntity)[0].inviteToken, result.token);
    assert.doesNotMatch(JSON.stringify(ctx.audit), new RegExp(result.token));
  });
});

describe('MCP guests tools: atomic import', () => {
  const snapshot = f => JSON.stringify(f.rows(GuestEntity));

  it('does not require confirmation for dry runs only', () => {
    const f = fixture();
    const tool = f.tools.get('guests_import_batch');
    assert.equal(tool.needsConfirmation({ dry_run: true }), false);
    assert.equal(tool.needsConfirmation({ dry_run: false }), true);
    assert.equal(tool.input.parse({ guests: [{ first_name: 'A' }] }).dry_run, true);
    assert.throws(() => tool.input.parse({ guests: Array.from({ length: 501 }, () => ({ first_name: 'A' })) }));
  });

  it('dry run reports creates and updates without writing anything', async () => {
    const f = fixture();
    const before = snapshot(f);
    const { result } = await f.call('guests_import_batch', { guests: [{ id: 'g', first_name: 'Pierre' }, { first_name: 'Anne', last_name: 'Durand' }, { first_name: 'Nouveau' }] });
    assert.equal(result.dry_run, true);
    assert.equal(result.created_count, 2);
    assert.equal(result.updated_count, 1);
    assert.deepEqual(result.updated[0].changed_fields, ['first_name']);
    assert.equal(result.deleted_count, 0);
    assert.equal(result.untouched_count, 1);
    assert.equal(result.warnings.length, 1);
    assert.equal('id' in result.created[0], false);
    assert.equal(snapshot(f), before);
    const plan = await f.preview('guests_import_batch', { guests: [{ first_name: 'Nouveau' }], dry_run: false });
    assert.match(plan.summary, /1 création/);
    assert.equal(snapshot(f), before);
  });

  it('merges for real: keeps absent households, ids, tokens, placements and existing kids', async () => {
    const f = fixture();
    f.rows(GuestEntity)[0].kids = [{ id: 'kid', name: 'Tom', age: 6, rsvp: 'confirmed' }];
    withPlacements(f, 'kid');
    const { result, ctx } = await f.call('guests_import_batch', { dry_run: false, guests: [
      { id: 'g', notes: 'maj', kids: [{ name: 'tom', age: 7 }, { name: 'Léa', age: 2 }] }, { first_name: 'Zoe', category: 'amis' }] });
    assert.equal(result.dry_run, false);
    assert.equal(countOf(f, GuestEntity), 3);
    const updated = f.rows(GuestEntity).find(item => item.id === 'g');
    assert.equal(updated.inviteToken, 'SECRET-token-g-0123456789');
    assert.equal(updated.notes, 'maj');
    assert.deepEqual(updated.kids.map(kid => [kid.id === 'kid' ? 'kid' : 'new', kid.name, kid.age, kid.rsvp]), [['kid', 'tom', 7, 'confirmed'], ['new', 'Léa', 2, 'pending']]);
    assert.equal(countOf(f, RoomGuestEntity), 2);
    assert.equal(f.rows(GuestEntity).find(item => item.id === 'other').firstName, 'Anne');
    assert.equal(ctx.audit.entityIds.length, 2);
    assert.doesNotMatch(JSON.stringify([result, ctx.audit]), /SECRET/);
  });

  it('is all-or-nothing: one failing row writes nothing', async () => {
    const f = fixture();
    const before = snapshot(f);
    await assert.rejects(() => f.call('guests_import_batch', { dry_run: false, guests: [{ id: 'g', first_name: 'Pierre' }, { first_name: 'FAIL' }] }), /account write failed/);
    assert.equal(snapshot(f), before);
    await assert.rejects(() => f.call('guests_import_batch', { dry_run: false, guests: [{ id: 'g', first_name: 'Pierre' }, { id: 'ghost', first_name: 'X' }] }), McpToolError);
    await assert.rejects(() => f.call('guests_import_batch', { dry_run: false, guests: [{ id: 'g', first_name: 'Pierre' }, { last_name: 'sans prénom' }] }), McpToolError);
    assert.equal(snapshot(f), before);
  });
});

describe('GuestsService additions', () => {
  it('importBatch dry run rolls back and returns the computed result', async () => {
    const f = fixture();
    const before = JSON.stringify(f.rows(GuestEntity));
    const result = await f.guests.importBatch([{ id: 'g', firstName: 'Pierre' }, { firstName: 'Neuf' }], true);
    assert.equal(result.updated.length, 1);
    assert.equal(result.created.length, 1);
    assert.equal(JSON.stringify(f.rows(GuestEntity)), before);
    await f.guests.importBatch([{ firstName: 'Neuf' }]);
    assert.equal(countOf(f, GuestEntity), 3);
    await assert.rejects(() => f.guests.importBatch([]), /entre 1 et 2/);
    await assert.rejects(() => f.guests.importBatch([{ id: 'g', firstName: 'A' }, { id: 'g', firstName: 'B' }]), /plusieurs fois/);
  });

  it('placementsFor reads placements by person without writing', async () => {
    const f = fixture();
    withPlacements(f, 'g');
    withPlacements(f, 'other');
    f.rows(AccountEntity).push({ id: 'acc', guestId: 'g', status: 'active' });
    const placed = await f.guests.placementsFor(['g'], 'g');
    assert.equal(placed.rooms.length, 2);
    assert.deepEqual(placed.rooms[0], { personId: 'g', night: '2027-07-16', room: 'Studio', house: 'Maison' });
    assert.deepEqual(placed.tables, [{ personId: 'g', table: 'Table 1', seat: 1 }]);
    assert.equal(placed.presences.length, 1);
    assert.equal(placed.stays.length, 1);
    assert.deepEqual(placed.account, { status: 'active' });
    assert.equal((await f.guests.placementsFor(['g'])).account, null);
    assert.equal(countOf(f, RoomGuestEntity), 4);
  });
});

describe('The couple in the guest list', () => {
  it('creates Jean and Alice once, keeps an existing guest with their name, and protects them', async () => {
    const f = fixture();
    f.rows(GuestEntity).push(guest('alice', { firstName: 'alice', lastName: 'Derennes', category: 'famille-elle' }));
    await f.guests.ensureCouple();
    await f.guests.ensureCouple();
    const couple = f.rows(GuestEntity).filter(row => row.category === 'maries');
    assert.deepEqual(couple.map(row => `${row.firstName} ${row.lastName}`).sort(), ['Jean Cazals de Fabel', 'alice Derennes']);
    const jean = couple.find(row => row.firstName === 'Jean');
    assert.equal(jean.rsvp, 'confirmed');
    assert.equal(jean.invitedCivil, true);

    await assert.rejects(() => f.guests.delete(jean.id), /restent dans la liste/);
    await assert.rejects(() => f.guests.update(jean.id, { category: 'amis' }), /réservée/);
    await assert.rejects(() => f.guests.update('g', { category: 'maries' }), /réservée/);
    await assert.rejects(() => f.call('guests_create', { first_name: 'X', category: 'maries' }), /réservée/);
    assert.equal((await f.guests.update(jean.id, { dietary: 'Végétarien' })).dietary, 'Végétarien');
  });
});
