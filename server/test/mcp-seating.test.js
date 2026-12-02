const assert = require('node:assert/strict');
const { describe, it } = require('node:test');

const { SeatingService } = require('../dist/seating/seating.service.js');
const { SeatingTableEntity } = require('../dist/seating/seating-table.entity.js');
const { TableGuestEntity } = require('../dist/seating/table-guest.entity.js');
const { GuestEntity } = require('../dist/guests/guest.entity.js');
const { seatingTools } = require('../dist/mcp/tools/seating.tools.js');

const SECRET = 'SECRET-INVITE-TOKEN-0123456789';

const makeGuests = () => [
  {
    id: 'g1', firstName: 'Alice', lastName: 'Martin', category: 'amis', rsvp: 'confirmed', hasPlusOne: true,
    plusOneName: 'Bob', plusOneRsvp: 'confirmed', kids: [{ id: 'k1', name: 'Léa', age: 6, rsvp: 'confirmed' }],
    needsHousing: false, dietary: 'sans gluten; poisson', inviteToken: SECRET, inviteTokenCreatedAt: new Date(),
  },
  {
    id: 'g2', firstName: 'Claire', lastName: 'Durand', category: 'amis', rsvp: 'declined', hasPlusOne: false,
    plusOneName: '', plusOneRsvp: 'pending', kids: [], needsHousing: false, dietary: '', inviteToken: SECRET,
  },
  {
    id: 'g3', firstName: 'Denis', lastName: 'Petit', category: 'famille-moi', rsvp: 'pending', hasPlusOne: false,
    plusOneName: '', plusOneRsvp: 'pending', kids: [], needsHousing: false, dietary: 'végétarien', inviteToken: SECRET,
  },
];

const makeEnv = ({ tables, assignments = [] }) => {
  const state = { tables, assignments: assignments.map(item => ({ ...item })), writes: 0, nextId: 100 };
  const withAssignments = table => ({ ...table, assignments: state.assignments.filter(item => item.tableId === table.id) });
  const tablesRepository = {
    find: async () => state.tables.map(withAssignments),
    findOne: async ({ where }) => {
      const table = state.tables.find(item => item.id === where.id);
      return table ? withAssignments(table) : null;
    },
    create: value => ({ id: `t${state.nextId++}`, ...value }),
    save: async value => {
      state.writes += 1;
      const { assignments: _assignments, ...rest } = value;
      const index = state.tables.findIndex(item => item.id === rest.id);
      if (index >= 0) state.tables[index] = { ...state.tables[index], ...rest };
      else state.tables.push(rest);
      return value;
    },
    delete: async id => {
      const before = state.tables.length;
      state.tables = state.tables.filter(item => item.id !== id);
      state.assignments = state.assignments.filter(item => item.tableId !== id);
      return { affected: before - state.tables.length };
    },
  };
  const assignmentsRepository = {
    findOne: async ({ where }) => state.assignments.find(item => item.guestId === where.guestId) ?? null,
    find: async ({ where } = {}) => state.assignments.filter(item => !where || item.tableId === where.tableId),
    create: value => ({ id: `a${state.nextId++}`, ...value }),
    save: async value => {
      state.writes += 1;
      if (!state.assignments.includes(value)) {
        const index = state.assignments.findIndex(item => item.id === value.id);
        if (index >= 0) state.assignments[index] = value; else state.assignments.push(value);
      }
      return value;
    },
    delete: async where => {
      state.writes += 1;
      state.assignments = state.assignments.filter(item => (typeof where === 'string' ? item.id !== where : item.guestId !== where.guestId));
    },
  };
  const guests = makeGuests();
  const repositories = new Map([
    [SeatingTableEntity, tablesRepository],
    [TableGuestEntity, assignmentsRepository],
    [GuestEntity, { find: async () => guests }],
  ]);
  const manager = {
    queries: [],
    query: async sql => { manager.queries.push(sql); },
    getRepository: entity => repositories.get(entity),
    transaction: async callback => {
      const snapshot = state.assignments.map(item => ({ ...item }));
      try {
        return await callback(manager);
      } catch (error) {
        state.assignments = snapshot;
        throw error;
      }
    },
  };
  assignmentsRepository.manager = manager;
  const seating = new SeatingService(tablesRepository, assignmentsRepository);
  const deps = { seating, guests: { findAll: async () => guests } };
  const tools = new Map(seatingTools(deps).map(tool => [tool.name, tool]));
  const call = async (name, args = {}) => {
    const tool = tools.get(name);
    const ctx = { audit: { entityIds: [] }, can: () => true };
    return { result: await tool.handler(tool.input.parse(args), ctx), ctx };
  };
  return { state, seating, manager, tools, call };
};

const baseTables = () => [
  { id: 't1', name: 'Table 1', seats: 3, shape: 'rect', x: 100, y: 100, rotation: 0 },
  { id: 't2', name: 'Table 2', seats: 2, shape: 'rect', x: 400, y: 100, rotation: 0 },
];
const seated = (guestId, tableId, seat) => ({ id: `a-${guestId}`, guestId, tableId, seat });
const placeOf = (env, guestId) => {
  const item = env.state.assignments.find(entry => entry.guestId === guestId);
  return item ? `${item.tableId}:${item.seat}` : null;
};

describe('SeatingService.assignGuest (unchanged behavior)', () => {
  it('swaps with the occupant who takes the previous place', async () => {
    const env = makeEnv({ tables: baseTables(), assignments: [seated('g1', 't1', 0), seated('g3', 't2', 1)] });
    await env.seating.assignGuest('g3', 't1', 0);
    assert.equal(placeOf(env, 'g3'), 't1:0');
    assert.equal(placeOf(env, 'g1'), 't2:1');
  });

  it('refuses a declined person', async () => {
    const env = makeEnv({ tables: baseTables() });
    await assert.rejects(env.seating.assignGuest('g2', 't1'), /décliné/);
  });
});

describe('SeatingService.bulkAssignGuests', () => {
  it('applies every item in one transaction with one lock', async () => {
    const env = makeEnv({ tables: baseTables(), assignments: [seated('g3', 't1', 0)] });
    const { results, tables } = await env.seating.bulkAssignGuests([
      { guestId: 'g1', tableId: 't1', seat: 0 },
      { guestId: 'k1', tableId: 't2' },
    ]);
    assert.equal(env.manager.queries.length, 1);
    assert.equal(results[0].swapped.guestId, 'g3');
    assert.equal(placeOf(env, 'g1'), 't1:0');
    assert.equal(placeOf(env, 'k1'), 't2:0');
    assert.ok(tables);
  });

  it('rolls everything back and names the failing item', async () => {
    const env = makeEnv({ tables: baseTables() });
    await assert.rejects(
      env.seating.bulkAssignGuests([{ guestId: 'g1', tableId: 't1' }, { guestId: 'g2', tableId: 't1' }]),
      /Affectation 2 \(g2\) : Cette personne a décliné/,
    );
    assert.equal(env.state.assignments.length, 0);
  });

  it('fails when a table is full', async () => {
    const env = makeEnv({ tables: baseTables() });
    await assert.rejects(
      env.seating.bulkAssignGuests([
        { guestId: 'g1', tableId: 't2' }, { guestId: 'g3', tableId: 't2' }, { guestId: 'k1', tableId: 't2' },
      ]),
      /Affectation 3 \(k1\) : La table est complète/,
    );
    assert.equal(env.state.assignments.length, 0);
  });

  it('dry run reports swaps and writes nothing', async () => {
    const env = makeEnv({ tables: baseTables(), assignments: [seated('g3', 't1', 0)] });
    const { results, tables } = await env.seating.bulkAssignGuests([{ guestId: 'g1', tableId: 't1', seat: 0 }], true);
    assert.equal(results[0].swapped.guestId, 'g3');
    assert.equal(tables, null);
    assert.equal(placeOf(env, 'g3'), 't1:0');
    assert.equal(placeOf(env, 'g1'), null);
  });
});

describe('seating MCP tools', () => {
  it('exposes the expected tool names', () => {
    const env = makeEnv({ tables: baseTables() });
    assert.deepEqual([...env.tools.keys()].sort(), [
      'seating_assign_guest', 'seating_bulk_assign', 'seating_create_table', 'seating_delete_table',
      'seating_export_plan', 'seating_get_plan', 'seating_list_unseated', 'seating_update_table',
    ]);
    assert.equal(env.tools.get('seating_delete_table').mode, 'D');
  });

  it('get_plan shows 1-based places with names and never leaks tokens', async () => {
    const env = makeEnv({ tables: baseTables(), assignments: [seated('g1', 't1', 0), seated('g1__plus_one', 't1', 2)] });
    const { result } = await env.call('seating_get_plan');
    assert.deepEqual(result.tables[0].guests.map(guest => [guest.seat, guest.name]), [[1, 'Alice Martin'], [3, 'Bob']]);
    assert.equal(result.tables[0].free_seats, 1);
    assert.ok(!JSON.stringify(result).includes(SECRET));
  });

  it('create_table returns the new table and update_table refuses shrinking under seated guests', async () => {
    const env = makeEnv({ tables: baseTables(), assignments: [seated('g1', 't1', 0), seated('g3', 't1', 1), seated('k1', 't1', 2)] });
    const created = await env.call('seating_create_table', { name: 'Table 3', seats: 8 });
    assert.equal(created.result.table.name, 'Table 3');
    assert.equal(created.ctx.audit.entityIds.length, 1);
    await assert.rejects(env.call('seating_update_table', { table_id: 't1', seats: 2 }), /Déplacez-en 1/);
    await assert.rejects(env.call('seating_update_table', { table_id: 't1' }), /au moins un champ/);
    const moved = await env.call('seating_update_table', { table_id: 't1', name: 'Honneur', x: 700 });
    assert.equal(moved.result.table.name, 'Honneur');
  });

  it('delete_table previews the guests who lose their place, then unseats them', async () => {
    const env = makeEnv({ tables: baseTables(), assignments: [seated('g1', 't1', 0), seated('g3', 't1', 1)] });
    const tool = env.tools.get('seating_delete_table');
    const preview = await tool.preview({ table_id: 't1' });
    assert.deepEqual(preview.impact.unseated_guests, ['Alice Martin', 'Denis Petit']);
    assert.equal(env.state.tables.length, 2);
    const { result } = await env.call('seating_delete_table', { table_id: 't1' });
    assert.match(result.effects[0], /2 invité\(s\) sans place/);
    assert.equal(env.state.tables.length, 1);
    assert.equal(env.state.assignments.length, 0);
  });

  it('assign_guest states the swap, refuses declined and full tables, and unassigns', async () => {
    const env = makeEnv({ tables: baseTables(), assignments: [seated('g1', 't1', 0), seated('g3', 't2', 1)] });
    const { result } = await env.call('seating_assign_guest', { person_id: 'g3', table_id: 't1', seat: 1 });
    assert.equal(result.seat, 1);
    assert.ok(result.effects.some(effect => /Échange de places : Alice Martin passe à la table « Table 2 », place 2/.test(effect)));
    await assert.rejects(env.call('seating_assign_guest', { person_id: 'g2', table_id: 't1' }), /décliné/);
    await assert.rejects(env.call('seating_assign_guest', { person_id: 'g3', table_id: 't2', seat: 3 }), /n'a que 2 places/);

    const full = makeEnv({ tables: baseTables(), assignments: [seated('g1', 't2', 0), seated('g3', 't2', 1)] });
    await assert.rejects(full.call('seating_assign_guest', { person_id: 'k1', table_id: 't2' }), /complète/);
    assert.equal(full.state.assignments.length, 2);

    const removed = await env.call('seating_assign_guest', { person_id: 'g3', table_id: null });
    assert.match(removed.result.effects[0], /retiré/);
    assert.equal(placeOf(env, 'g3'), null);
  });

  it('bulk_assign is atomic, rejects duplicates and supports dry_run', async () => {
    const env = makeEnv({ tables: baseTables(), assignments: [seated('g3', 't1', 0)] });
    await assert.rejects(
      env.call('seating_bulk_assign', { assignments: [{ person_id: 'g1', table_id: 't1' }, { person_id: 'g1', table_id: 't2' }] }),
      /plusieurs fois/,
    );
    await assert.rejects(
      env.call('seating_bulk_assign', { assignments: [{ person_id: 'g1', table_id: 't1', seat: 1 }, { person_id: 'g2', table_id: 't2' }] }),
      /Affectation 2 \(g2\)/,
    );
    assert.equal(placeOf(env, 'g1'), null);
    assert.equal(placeOf(env, 'g3'), 't1:0');

    const dry = await env.call('seating_bulk_assign', { assignments: [{ person_id: 'g1', table_id: 't1', seat: 1 }], dry_run: true });
    assert.equal(dry.result.dry_run, true);
    assert.equal(dry.result.swaps, 1);
    assert.equal(dry.result.assignments[0].swapped_with.name, 'Denis Petit');
    assert.equal(placeOf(env, 'g1'), null);
    assert.equal(placeOf(env, 'g3'), 't1:0');

    const real = await env.call('seating_bulk_assign', { assignments: [{ person_id: 'g1', table_id: 't1', seat: 1 }, { person_id: 'k1', table_id: 't2' }] });
    assert.equal(real.result.count, 2);
    assert.equal(placeOf(env, 'g1'), 't1:0');
    assert.equal(placeOf(env, 'g3'), 't1:1');
    assert.equal(placeOf(env, 'k1'), 't2:0');
  });

  it('list_unseated defaults to confirmed people and paginates', async () => {
    const env = makeEnv({ tables: baseTables(), assignments: [seated('g1', 't1', 0)] });
    const confirmed = (await env.call('seating_list_unseated')).result;
    assert.deepEqual(confirmed.unseated.map(item => item.person_id), ['g1__plus_one', 'k1']);
    const all = (await env.call('seating_list_unseated', { only_confirmed: false, limit: 1 })).result;
    assert.equal(all.total, 3);
    assert.ok(all.next_cursor);
    assert.ok(!JSON.stringify(all).includes(SECRET));
    assert.ok(!all.unseated.some(item => item.person_id === 'g2'));
  });

  it('export_plan csv uses semicolons, French headers and dietary', async () => {
    const env = makeEnv({ tables: baseTables(), assignments: [seated('g1', 't1', 0), seated('g3', 't1', 1)] });
    const { result } = await env.call('seating_export_plan', { format: 'csv' });
    const lines = result.content.split('\n');
    assert.equal(lines[0], 'Table;Place;Nom;Type;Réponse;Régime alimentaire');
    assert.equal(lines[1], 'Table 1;1;Alice Martin;adulte;confirmé;"sans gluten; poisson"');
    assert.equal(lines[2], 'Table 1;2;Denis Petit;adulte;en attente;végétarien');
    assert.ok(!result.content.includes(SECRET));

    const md = (await env.call('seating_export_plan', { format: 'markdown' })).result.content;
    assert.match(md, /## Table 1 \(2\/3\)/);
    assert.match(md, /_Table vide_/);
    const json = (await env.call('seating_export_plan')).result;
    assert.equal(json.tables[0].guests[0].dietary, 'sans gluten; poisson');
  });
});
