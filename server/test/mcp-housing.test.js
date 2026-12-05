const assert = require('node:assert/strict');
const { describe, it } = require('node:test');
const { randomUUID } = require('node:crypto');
const { HousingService } = require('../dist/housing/housing.service');
const { GuestEntity } = require('../dist/guests/guest.entity');
const { RoomGuestEntity } = require('../dist/housing/room-guest.entity');
const { HouseEntity } = require('../dist/housing/house.entity');
const { RoomEntity } = require('../dist/housing/room.entity');
const { HousingStayEntity } = require('../dist/housing/housing-stay.entity');
const { GUEST_PLACEMENT_LOCK } = require('../dist/guests/guest-people');
const { housingTools } = require('../dist/mcp/tools/housing.tools.js');
const { buildTools } = require('../dist/mcp/tools/index.js');

const guest = (id, patch = {}) => ({ id, firstName: id, lastName: 'Martin', email: 'private@example.org',
  organizationRole: 'other', category: 'amis', rsvp: 'confirmed', hasPlusOne: false,
  plusOneName: '', plusOneRsvp: 'pending', kids: [], events: ['dinner'], dietary: '', transport: '',
  needsHousing: true, notes: 'private', inviteToken: `long-token-for-${id}`, inviteTokenCreatedAt: new Date(0), ...patch });

function fixture() {
  let state = new Map();
  const repositories = new Map();
  const locks = [];
  const rows = entity => { if (!state.has(entity)) state.set(entity, []); return state.get(entity); };
  const matches = (row, where = {}) => Object.entries(where).every(([key, value]) =>
    value?.type === 'in' ? value.value.includes(row[key]) : value?.type === 'isNull' ? row[key] == null : row[key] === value);
  const manager = {
    query: async (sql, params) => { assert.match(sql, /pg_advisory_xact_lock/); locks.push(params[0]); },
    getRepository(entity) {
      if (repositories.has(entity)) return repositories.get(entity);
      const repository = {
        manager,
        create: input => structuredClone(input),
        find: async (options = {}) => rows(entity).filter(row => matches(row, options.where)).map(row => {
          const copy = structuredClone(row);
          if (entity === HouseEntity && options.relations) copy.rooms = rows(RoomEntity).filter(room => room.houseId === row.id).map(room => ({
            ...room, assignments: rows(RoomGuestEntity).filter(item => item.roomId === room.id).map(item => ({ ...item })),
          }));
          return copy;
        }),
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
        update: async () => {},
      };
      repositories.set(entity, repository);
      return repository;
    },
    async transaction(work) {
      const snapshot = new Map([...state].map(([entity, values]) => [entity, structuredClone(values)]));
      try { return await work(manager); } catch (error) { state = snapshot; throw error; }
    },
  };
  const config = { getConfiguration: () => ({ weddingDate: '2027-07-16', dailyStart: '2027-07-09' }), getTimeZone: () => 'Europe/Paris' };
  const service = new HousingService(manager.getRepository(HouseEntity), manager.getRepository(RoomEntity), manager.getRepository(RoomGuestEntity), config);
  rows(GuestEntity).push(guest('g'), guest('other'), guest('dec', { rsvp: 'declined' }), guest('pending', { rsvp: 'pending' }));
  rows(HouseEntity).push({ id: 'house', name: 'Préparation' }, { id: 'venue', name: 'Mariage' });
  rows(RoomEntity).push({ id: 'prep', houseId: 'house', name: 'Studio', beds: 1, bedType: 'single' },
    { id: 'wedding', houseId: 'venue', name: 'Suite', beds: 1, bedType: 'double' });
  const tools = Object.fromEntries(housingTools({ housing: service }).map(tool => [tool.name, tool]));
  const ctx = () => ({ audit: { entityIds: [] }, can: () => true });
  const call = async (name, args = {}, context = ctx()) => {
    const parsed = tools[name].input.parse(args);
    const result = await tools[name].handler(parsed, context);
    return { result, ctx: context };
  };
  return { rows, service, locks, tools, call, ctx };
}

const nightsOf = (f, guestId) => f.rows(RoomGuestEntity).filter(row => row.guestId === guestId).map(row => `${row.night}:${row.roomId}`).sort();

describe('mcp housing tools registry', () => {
  it('declares every housing tool with its mode and access', () => {
    const tools = housingTools({ housing: {} });
    const expected = {
      housing_get_calendar: 'R', housing_list_houses: 'R', housing_create_house: 'W', housing_update_house: 'W', housing_set_payment: 'W', housing_delete_house: 'D',
      housing_create_room: 'W', housing_update_room: 'W', housing_delete_room: 'D', housing_assign_guest: 'W', housing_unassign_guest: 'W',
      housing_set_stay: 'W', housing_bulk_assign: 'W', housing_list_unhoused: 'R', housing_capacity_report: 'R',
    };
    assert.deepEqual(Object.fromEntries(tools.map(tool => [tool.name, tool.mode])), expected);
    for (const tool of tools) {
      assert.equal(tool.toolset, 'housing');
      assert.equal(tool.access.length, 1);
      assert.equal(tool.access[0].level, tool.mode === 'R' ? 'view' : 'edit');
      if (tool.mode === 'D') assert.ok(tool.preview);
    }
    assert.doesNotThrow(() => buildTools({ housing: {} }));
  });
});

describe('mcp housing reads', () => {
  it('returns a compact calendar without invite tokens or private fields', async () => {
    const f = fixture();
    await f.service.assignGuest('g', 'prep', '2027-07-10', '2027-07-13');
    const { result } = await f.call('housing_get_calendar');
    assert.deepEqual(result.bookings, [{ person_id: 'g', room_id: 'prep', from: '2027-07-10', until: '2027-07-13' }]);
    assert.equal(result.nights.length, 9);
    assert.doesNotMatch(JSON.stringify(result), /inviteToken|long-token|private@example|notes/);
  });

  it('lists houses with capacity counting double beds twice', async () => {
    const { result } = await fixture().call('housing_list_houses');
    assert.equal(result.houses.find(house => house.id === 'venue').rooms[0].capacity, 2);
    assert.equal(result.houses.find(house => house.id === 'house').capacity, 1);
  });

  it('lists unhoused confirmed people per night and a capacity report', async () => {
    const f = fixture();
    await f.service.assignGuest('g', 'prep', '2027-07-16', '2027-07-17');
    const { result } = await f.call('housing_list_unhoused');
    assert.deepEqual(result.nights.map(item => [item.night, item.people.map(person => person.person_id)]), [['2027-07-16', ['other']]]);
    await f.service.saveStay('other', '2027-07-14', '2027-07-16');
    const single = (await f.call('housing_list_unhoused', { night: '2027-07-14' })).result;
    assert.deepEqual(single.nights[0].people.map(person => person.person_id), ['other']);
    await assert.rejects(f.call('housing_list_unhoused', { night: '2027-08-01' }), /hors fenêtre/);
    const report = (await f.call('housing_capacity_report')).result;
    const wedding = report.nights.find(item => item.night === '2027-07-16');
    assert.deepEqual({ beds: wedding.beds, needed: wedding.needed, housed: wedding.housed, balance: wedding.balance }, { beds: 3, needed: 1, housed: 1, balance: 2 });
    assert.equal(report.fullest_houses[0].house_id, 'house');
  });
});

describe('mcp housing logement details', () => {
  it('creates a logement with its fiche, edits it and tracks its payments', async () => {
    const f = fixture();
    let out = await f.call('housing_create_house', {
      name: 'Gîte de Gamel', status: 'option', landlord: 'Le Clos de Gamel', city: 'Lascabanes',
      arrival_date: '2027-07-10', departure_date: '2027-07-17', price: 790, announced_beds: 5, maps_url: 'https://maps.example/gamel',
    });
    const house = out.result.house;
    assert.deepEqual({ status: house.status, landlord: house.landlord, booked_nights: house.booked_nights, price: house.price, remaining: house.remaining, announced_beds: house.announced_beds },
      { status: 'option', landlord: 'Le Clos de Gamel', booked_nights: 7, price: 790, remaining: 790, announced_beds: 5 });
    await assert.rejects(f.call('housing_update_house', { house_id: house.id }), /au moins un champ/);
    await assert.rejects(f.call('housing_update_house', { house_id: house.id, departure_date: '2027-07-09' }), /après l’arrivée/);
    out = await f.call('housing_update_house', { house_id: house.id, status: 'booked', notes: 'Ménage 45 €' });
    assert.equal(out.result.house.status, 'booked');
    assert.equal(out.result.house.name, 'Gîte de Gamel');
    assert.match(out.result.effects[0], /répartition/);
    out = await f.call('housing_update_house', { house_id: house.id, status: 'owned' });
    assert.equal(out.result.house.status, 'owned');
    assert.match(out.result.effects[0], /à nous/);
    await f.call('housing_update_house', { house_id: house.id, status: 'booked' });
    out = await f.call('housing_update_house', { house_id: house.id, site: ' Gamel ' });
    assert.equal(out.result.house.site, 'Gamel');
    await assert.rejects(f.call('housing_update_house', { house_id: house.id, site: 'x'.repeat(101) }));

    out = await f.call('housing_set_payment', { house_id: house.id, label: 'Acompte', amount: 197.5 });
    const acompte = out.result.payment;
    assert.deepEqual({ label: acompte.label, amount: acompte.amount, paid: acompte.paid }, { label: 'Acompte', amount: 197.5, paid: false });
    await f.call('housing_set_payment', { house_id: house.id, label: 'Solde', amount: 592.5 });
    out = await f.call('housing_set_payment', { house_id: house.id, payment_id: acompte.id, paid: true });
    assert.deepEqual({ paid: out.result.house.paid, remaining: out.result.house.remaining }, { paid: 197.5, remaining: 592.5 });
    assert.deepEqual(out.ctx.audit.entityIds, [house.id]);
    out = await f.call('housing_set_payment', { house_id: house.id, payment_id: acompte.id, remove: true });
    assert.equal(out.result.payment, null);
    assert.deepEqual(out.result.house.payments.map(payment => payment.label), ['Solde']);
    await assert.rejects(f.call('housing_set_payment', { house_id: house.id, payment_id: acompte.id, paid: true }), /Échéance introuvable/);
    await assert.rejects(f.call('housing_set_payment', { house_id: house.id, label: 'Sans montant' }), /label et amount/);
    await assert.rejects(f.call('housing_set_payment', { house_id: house.id, payment_id: 'p', remove: true, paid: true }), /remove=true/);
    const listed = (await f.call('housing_list_houses')).result.houses.find(item => item.id === house.id);
    assert.equal(listed.notes, 'Ménage 45 €');
  });

  it('counts only booked logements on their booked nights in the capacity report', async () => {
    const f = fixture();
    await f.service.updateHouse('house', { arrivalDate: '2027-07-14', departureDate: '2027-07-16' });
    await f.service.updateHouse('venue', { status: 'option' });
    const report = (await f.call('housing_capacity_report')).result;
    const beds = Object.fromEntries(report.nights.map(item => [item.night, item.beds]));
    assert.deepEqual([beds['2027-07-13'], beds['2027-07-14'], beds['2027-07-15'], beds['2027-07-16']], [0, 1, 1, 0]);
    assert.deepEqual(report.fullest_houses.map(house => house.house_id), ['house']);
    const calendar = (await f.call('housing_get_calendar')).result;
    assert.deepEqual(calendar.houses.find(house => house.id === 'venue').status, 'option');
    await assert.rejects(f.call('housing_assign_guest', { person_id: 'g', room_id: 'wedding' }), /pas encore réservé/);
  });
});

describe('mcp housing structure writes', () => {
  it('creates, renames and deletes houses and rooms with previews', async () => {
    const f = fixture();
    let out = await f.call('housing_create_house', { name: ' Gîte ' });
    assert.equal(out.result.house.name, 'Gîte');
    assert.deepEqual(out.ctx.audit.entityIds, [out.result.house.id]);
    const houseId = out.result.house.id;
    out = await f.call('housing_update_house', { house_id: houseId, name: 'Grand gîte' });
    assert.equal(out.result.house.name, 'Grand gîte');
    out = await f.call('housing_create_room', { house_id: houseId, name: 'Chambre 1', bed_type: 'double', beds: 2 });
    assert.equal(out.result.room.capacity, 4);
    const roomId = out.result.room.id;
    await f.service.assignGuest('g', roomId, '2027-07-10', '2027-07-12');
    out = await f.call('housing_update_room', { room_id: roomId, beds: 1 });
    assert.equal(out.result.room.capacity, 2);
    await assert.rejects(f.call('housing_update_room', { room_id: roomId }), /au moins un champ/);
    const preview = await f.tools.housing_delete_room.preview({ room_id: roomId }, f.ctx());
    assert.deepEqual(preview.impact, { booked_nights: 2, people: 1 });
    const housePreview = await f.tools.housing_delete_house.preview({ house_id: houseId }, f.ctx());
    assert.deepEqual(housePreview.impact, { rooms: 1, booked_nights: 2, people: 1 });
    await f.call('housing_delete_room', { room_id: roomId });
    assert.equal((await f.call('housing_list_houses')).result.houses.find(house => house.id === houseId).rooms.length, 0);
    await f.call('housing_delete_house', { house_id: houseId });
    assert.equal((await f.call('housing_list_houses')).result.houses.some(house => house.id === houseId), false);
    await assert.rejects(f.tools.housing_delete_house.preview({ house_id: 'nope' }, f.ctx()), /introuvable/);
  });

  it('refuses shrinking a room below its occupants', async () => {
    const f = fixture();
    await f.service.assignGuest('g', 'wedding', '2027-07-16', '2027-07-17');
    await f.service.assignGuest('other', 'wedding', '2027-07-16', '2027-07-17');
    await assert.rejects(f.call('housing_update_room', { room_id: 'wedding', bed_type: 'single' }), /Déplacez-en 1/);
  });
});

describe('mcp housing placement writes', () => {
  it('assigns, moves and unassigns nights with effects and audit', async () => {
    const f = fixture();
    let out = await f.call('housing_assign_guest', { person_id: 'g', room_id: 'prep', from: '2027-07-10', until: '2027-07-12' });
    assert.deepEqual(out.result.bookings, [{ person_id: 'g', room_id: 'prep', from: '2027-07-10', until: '2027-07-12' }]);
    assert.deepEqual(out.ctx.audit.entityIds, ['g']);
    out = await f.call('housing_assign_guest', { person_id: 'g', room_id: 'wedding', from: '2027-07-11', until: '2027-07-12' });
    assert.deepEqual(nightsOf(f, 'g'), ['2027-07-10:prep', '2027-07-11:wedding']);
    assert.match(out.result.effects.join(' '), /1 nuit\(s\) déplacée/);
    out = await f.call('housing_unassign_guest', { person_id: 'g', from: '2027-07-10', until: '2027-07-12' });
    assert.deepEqual(nightsOf(f, 'g'), []);
    assert.match(out.result.effects[0], /2 nuit\(s\) libérée/);
    await f.call('housing_assign_guest', { person_id: 'g', room_id: 'prep', from: '2027-07-10', until: '2027-07-11' });
    await f.call('housing_assign_guest', { person_id: 'g', room_id: null, from: '2027-07-10', until: '2027-07-11' });
    assert.deepEqual(nightsOf(f, 'g'), []);
  });

  it('refuses dates outside the window, full rooms and declined people', async () => {
    const f = fixture();
    await assert.rejects(f.call('housing_assign_guest', { person_id: 'g', room_id: 'prep', from: '2027-07-01', until: '2027-07-03' }), /entre le 2027-07-09 et le 2027-07-18/);
    await assert.rejects(f.call('housing_assign_guest', { person_id: 'dec', room_id: 'prep', from: '2027-07-10', until: '2027-07-11' }), /décliné/);
    await f.service.assignGuest('other', 'prep', '2027-07-10', '2027-07-11');
    await assert.rejects(f.call('housing_assign_guest', { person_id: 'g', room_id: 'prep', from: '2027-07-10', until: '2027-07-11' }), /complète/);
  });

  it('does not lose the existing assignment when a move fails', async () => {
    const f = fixture();
    await f.service.assignGuest('g', 'wedding', '2027-07-10', '2027-07-12');
    await f.service.assignGuest('other', 'prep', '2027-07-11', '2027-07-12');
    await assert.rejects(f.call('housing_assign_guest', { person_id: 'g', room_id: 'prep', from: '2027-07-10', until: '2027-07-12' }), /complète la nuit du 2027-07-11/);
    assert.deepEqual(nightsOf(f, 'g'), ['2027-07-10:wedding', '2027-07-11:wedding']);
  });

  it('sets a stay and refuses to cut booked nights', async () => {
    const f = fixture();
    await f.service.assignGuest('g', 'prep', '2027-07-12', '2027-07-14');
    await assert.rejects(f.call('housing_set_stay', { person_id: 'g', arrival_date: '2027-07-13', departure_date: '2027-07-15' }), /en dehors de ces dates/);
    const { result } = await f.call('housing_set_stay', { person_id: 'g', arrival_date: '2027-07-11', departure_date: '2027-07-15' });
    assert.equal(result.person.arrival_date, '2027-07-11');
    assert.equal(f.rows(HousingStayEntity).length, 1);
  });
});

describe('mcp housing bulk assign', () => {
  const batch = [
    { person_id: 'g', room_id: 'prep', from: '2027-07-10', until: '2027-07-12' },
    { person_id: 'other', room_id: 'wedding', from: '2027-07-16', until: '2027-07-17' },
  ];

  it('applies every assignment in one transaction under one placement lock', async () => {
    const f = fixture();
    const before = f.locks.length;
    await f.service.bulkAssign(batch.map(item => ({ guestId: item.person_id, roomId: item.room_id, from: item.from, until: item.until })));
    assert.equal(f.locks.length - before, 1);
    assert.equal(f.locks.at(-1), GUEST_PLACEMENT_LOCK);
    const out = await f.call('housing_bulk_assign', { assignments: [{ person_id: 'pending', room_id: 'prep', from: '2027-07-13', until: '2027-07-14' }] });
    assert.equal(out.result.applied, true);
    assert.deepEqual(nightsOf(f, 'g'), ['2027-07-10:prep', '2027-07-11:prep']);
    assert.deepEqual(nightsOf(f, 'pending'), ['2027-07-13:prep']);
  });

  it('rolls everything back and names the failing item, keeping previous placements', async () => {
    const f = fixture();
    await f.service.assignGuest('g', 'wedding', '2027-07-10', '2027-07-12');
    const snapshot = JSON.stringify(f.rows(RoomGuestEntity));
    await assert.rejects(f.call('housing_bulk_assign', { assignments: [
      { person_id: 'g', room_id: 'prep', from: '2027-07-10', until: '2027-07-12' },
      { person_id: 'other', room_id: 'prep', from: '2027-07-11', until: '2027-07-12' },
      { person_id: 'dec', room_id: 'prep', from: '2027-07-13', until: '2027-07-14' },
    ] }), error => /Affectation n°2 \(other\)/.test(error.message) && /complète/.test(error.message) && error.getStatus() === 409);
    assert.equal(JSON.stringify(f.rows(RoomGuestEntity)), snapshot);
    await assert.rejects(f.call('housing_bulk_assign', { assignments: [
      { person_id: 'dec', room_id: 'prep', from: '2027-07-13', until: '2027-07-14' },
    ] }), /Affectation n°1 \(dec\).*décliné/);
    await assert.rejects(f.call('housing_bulk_assign', { assignments: [
      { person_id: 'g', room_id: 'prep', from: '2027-06-01', until: '2027-06-02' },
    ] }), /Affectation n°1 \(g\).*entre le/);
    assert.equal(JSON.stringify(f.rows(RoomGuestEntity)), snapshot);
  });

  it('writes nothing on dry run but reports what would happen', async () => {
    const f = fixture();
    const out = await f.call('housing_bulk_assign', { assignments: batch, dry_run: true });
    assert.equal(out.result.dry_run, true);
    assert.equal(out.result.applied, false);
    assert.equal(out.result.count, 2);
    assert.equal(out.result.assignments[1].room, 'Mariage / Suite');
    assert.equal(f.rows(RoomGuestEntity).length, 0);
    assert.equal(out.ctx.audit.after, undefined);
  });

  it('rejects empty and oversized batches at the schema level', () => {
    const { tools } = fixture();
    assert.throws(() => tools.housing_bulk_assign.input.parse({ assignments: [] }));
    const item = batch[0];
    assert.throws(() => tools.housing_bulk_assign.input.parse({ assignments: Array(101).fill(item) }));
    assert.throws(() => tools.housing_bulk_assign.input.parse({ assignments: [item], extra: 1 }));
  });
});
