const assert = require('node:assert/strict');
const { describe, it } = require('node:test');
const { randomUUID } = require('node:crypto');
const { CivilService, MAX_PHOTOS_PER_ROOM, MAX_PHOTO_BYTES } = require('../dist/civil/civil.service');
const { CivilVenueEntity } = require('../dist/civil/civil-venue.entity');
const { CivilRoomEntity } = require('../dist/civil/civil-room.entity');
const { CivilRoomPhotoEntity } = require('../dist/civil/civil-room-photo.entity');
const { CivilStayEntity } = require('../dist/civil/civil-stay.entity');
const { CIVIL_ROOMS_SEED } = require('../dist/civil/civil-seed');
const { GuestEntity } = require('../dist/guests/guest.entity');
const { GUEST_PLACEMENT_LOCK } = require('../dist/guests/guest-people');
const { McpToolRunner } = require('../dist/mcp/mcp-tool-runner');
const { parseScopeSpec, hasScope } = require('../dist/mcp/mcp-scopes');
const { buildTools } = require('../dist/mcp/tools');

const guest = (id, patch = {}) => ({ id, firstName: 'Paul', lastName: 'Martin', category: 'amis', rsvp: 'confirmed',
  hasPlusOne: false, plusOneName: '', plusOneRsvp: 'pending', kids: [], needsHousing: false,
  email: 'paul@example.test', notes: 'private', inviteToken: 'secret-token', invitedCivil: true, civilRsvp: 'confirmed', ...patch });

// In-memory repositories: they check service rules and transaction rollback, not PostgreSQL itself.
function fixture() {
  let state = new Map();
  const locks = [];
  const rows = entity => { if (!state.has(entity)) state.set(entity, []); return state.get(entity); };
  const keyOf = entity => entity === CivilStayEntity ? 'personId' : 'id';
  const matches = (row, where = {}) => Object.entries(where).every(([key, value]) => row[key] === value);
  const manager = {
    query: async (sql, params) => { assert.match(sql, /pg_advisory_xact_lock/); locks.push(params[0]); },
    getRepository(entity) {
      return {
        manager,
        create: input => structuredClone(input),
        find: async (options = {}) => rows(entity).filter(row => matches(row, options.where)).map(row => structuredClone(row)),
        findOne: async options => structuredClone(rows(entity).find(row => matches(row, options.where)) ?? null),
        count: async (options = {}) => rows(entity).filter(row => matches(row, options.where)).length,
        save: async input => {
          const key = keyOf(entity);
          const saved = { ...structuredClone(input), [key]: input[key] ?? (entity === CivilVenueEntity ? rows(entity).length + 1 : randomUUID()) };
          const index = rows(entity).findIndex(row => row[key] === saved[key]);
          if (index < 0) rows(entity).push(saved); else rows(entity)[index] = saved;
          return structuredClone(saved);
        },
        update: async (where, patch) => { for (const row of rows(entity)) if (matches(row, where)) Object.assign(row, patch); },
        delete: async condition => {
          const before = rows(entity).length;
          const where = typeof condition === 'string' ? { [keyOf(entity)]: condition } : condition;
          state.set(entity, rows(entity).filter(row => !matches(row, where)));
          return { affected: before - rows(entity).length };
        },
      };
    },
    async transaction(work) {
      const snapshot = new Map([...state].map(([entity, values]) => [entity, structuredClone(values)]));
      try { return await work(manager); } catch (error) { state = snapshot; throw error; }
    },
  };
  const service = new CivilService(manager.getRepository(CivilVenueEntity));
  rows(GuestEntity).push(guest('g1', { hasPlusOne: true, plusOneName: 'Julie' }), guest('g2', { firstName: 'Léa' }), guest('g3', { firstName: 'Tom' }));
  return { service, rows, locks };
}

describe('civil wedding venue', () => {
  it('seeds the venue and its rooms once, under the placement lock', async () => {
    const { service, rows, locks } = fixture();
    await service.onApplicationBootstrap();
    await service.onApplicationBootstrap();
    assert.equal(rows(CivilVenueEntity).length, 1);
    assert.equal(rows(CivilRoomEntity).length, CIVIL_ROOMS_SEED.length);
    assert.deepEqual(locks, [GUEST_PLACEMENT_LOCK, GUEST_PLACEMENT_LOCK]);
    const state = await service.state();
    assert.equal(state.venue.name, 'La Tuilerie de Talouan');
    assert.deepEqual(state.rooms.filter(room => room.building === 'Chalets').map(room => room.name),
      ['Cerisier', 'Figuier', 'Four de tuilier', 'Mare aux fées']);
    // The plan announces 31 beds in the two houses, sofa beds included.
    const houses = state.rooms.filter(room => room.building !== 'Chalets');
    assert.equal(houses.reduce((sum, room) => sum + room.beds * (room.bedType === 'double' ? 2 : 1), 0), 31);
  });

  it('gives each seeded room the ambiance noted at the visit', async () => {
    const { service } = fixture();
    await service.onApplicationBootstrap();
    const { rooms } = await service.state();
    const ambiance = name => rooms.find(room => room.name === name).ambiance;
    assert.equal(ambiance('Suite Bien-être'), 'bruyante');
    assert.equal(ambiance('Salon Canopée'), 'passage');
    assert.equal(ambiance('Cerisier'), 'calme');
    assert.ok(rooms.every(room => room.ambiance !== '' && room.photos.length === 0));
  });

  it('fills the ambiance once on rooms seeded before it existed, and only those', async () => {
    const { service, rows } = fixture();
    await service.updateVenue({ name: 'La Tuilerie de Talouan' });
    rows(CivilRoomEntity).push(
      { id: 'old-1', building: 'Maison de la Forêt', name: 'Noble Frêne', floor: '', bedType: 'double', beds: 1, bedding: '', ambiance: null },
      { id: 'old-2', building: 'Annexe', name: 'Ajoutée à la main', floor: '', bedType: 'double', beds: 1, bedding: '', ambiance: null },
      { id: 'old-3', building: 'Chalets', name: 'Figuier', floor: '', bedType: 'double', beds: 1, bedding: '', ambiance: 'passage' },
    );
    await service.onApplicationBootstrap();
    assert.deepEqual(rows(CivilRoomEntity).map(room => room.ambiance), ['bruyante', '', 'passage']);
    await service.updateRoom('old-1', { ambiance: '' });
    await service.onApplicationBootstrap();
    assert.equal(rows(CivilRoomEntity)[0].ambiance, '');
    assert.equal(rows(CivilRoomEntity).length, 3);
  });

  it('gives the public page the venue without the organisers notes', async () => {
    const { service } = fixture();
    assert.deepEqual(await service.publicVenue(),
      { name: '', address: '', startsOn: '', endsOn: '', townHall: '', ceremonyTime: '', cocktailTime: '', rsvpDeadline: '' });
    await service.onApplicationBootstrap();
    await service.updateVenue({ startsOn: '2027-04-23', endsOn: '2027-04-25' });
    const venue = await service.publicVenue();
    assert.deepEqual(venue, { name: 'La Tuilerie de Talouan', address: 'La Fosse Rouge, Hameau de Talouan, 89500 Villeneuve-sur-Yonne',
      startsOn: '2027-04-23', endsOn: '2027-04-25', townHall: '', ceremonyTime: '', cocktailTime: '', rsvpDeadline: '' });
    assert.equal('notes' in venue, false);
  });

  it('keeps the town hall, ceremony time and answer deadline the invitation shows', async () => {
    const { service } = fixture();
    await service.onApplicationBootstrap();
    const { venue } = await service.updateVenue(
      { townHall: '  Mairie de Sens ', ceremonyTime: '15:30', cocktailTime: '17:30', rsvpDeadline: '2027-03-01' });
    assert.deepEqual([venue.townHall, venue.ceremonyTime, venue.cocktailTime, venue.rsvpDeadline], ['Mairie de Sens', '15:30', '17:30', '2027-03-01']);
    assert.equal((await service.publicVenue()).cocktailTime, '17:30');
    await assert.rejects(service.updateVenue({ ceremonyTime: '25:00' }), /heure invalide/);
    await assert.rejects(service.updateVenue({ cocktailTime: '17h30' }), /Heure du cocktail : heure invalide/);
    await assert.rejects(service.updateVenue({ ceremonyTime: '9h' }), /heure invalide/);
    await assert.rejects(service.updateVenue({ rsvpDeadline: '2027-02-30' }), /date invalide/);
    const cleared = (await service.updateVenue({ ceremonyTime: '', townHall: '' })).venue;
    assert.deepEqual([cleared.townHall, cleared.ceremonyTime, cleared.cocktailTime, cleared.rsvpDeadline], ['', '', '17:30', '2027-03-01']);
  });

  it('never seeds over a venue the organisers already edited', async () => {
    const { service, rows } = fixture();
    await service.updateVenue({ name: 'Autre lieu' });
    await service.onApplicationBootstrap();
    assert.equal(rows(CivilVenueEntity).length, 1);
    assert.equal(rows(CivilRoomEntity).length, 0);
    assert.equal((await service.state()).venue.name, 'Autre lieu');
  });

  it('lists only households invited to the civil wedding, with their civil answers', async () => {
    const { service, rows } = fixture();
    rows(GuestEntity).push(guest('g4', { firstName: 'Zoé', invitedCivil: false }),
      guest('g5', { firstName: 'Max', rsvp: 'declined', civilRsvp: 'pending', invitedReligious: false }));
    const people = (await service.state()).people;
    assert.deepEqual(people.map(person => person.id), ['g1', 'g1__plus_one', 'g2', 'g3', 'g5']);
    assert.equal(people.find(person => person.id === 'g5').rsvp, 'pending');
    await assert.rejects(service.saveStay('g4', { arrivalAt: '2027-04-10T15:00' }), /introuvable/);
  });

  it('invites to the civil wedding the households already placed there, once', async () => {
    const { service, rows } = fixture();
    rows(GuestEntity).push(guest('g4', { firstName: 'Zoé', invitedCivil: false, kids: [{ id: 'k4', name: 'Lou', age: 4 }] }),
      guest('g5', { firstName: 'Max', invitedCivil: false }));
    rows(CivilStayEntity).push({ personId: 'k4', roomId: null, arrivalAt: '2027-04-10T15:00', departureAt: null });
    await service.onApplicationBootstrap();
    assert.equal(rows(GuestEntity).find(item => item.id === 'g4').invitedCivil, true);
    assert.equal(rows(GuestEntity).find(item => item.id === 'g5').invitedCivil, false);
  });

  it('stores the stay dates of the venue and refuses invalid ones', async () => {
    const { service } = fixture();
    await service.updateVenue({ name: 'Le Clos' });
    assert.deepEqual(
      [(await service.state()).venue.startsOn, (await service.state()).venue.endsOn], ['', ''], 'unknown dates stay empty');
    const { venue } = await service.updateVenue({ startsOn: '2027-04-23', endsOn: '2027-04-25' });
    assert.deepEqual(venue, { name: 'Le Clos', address: '', notes: '', startsOn: '2027-04-23', endsOn: '2027-04-25',
      townHall: '', ceremonyTime: '', cocktailTime: '', rsvpDeadline: '' });
    assert.equal((await service.updateVenue({ notes: 'Code portail' })).venue.endsOn, '2027-04-25', 'other edits keep the dates');
    await assert.rejects(service.updateVenue({ startsOn: '2027-02-30' }), /Début du séjour : date invalide/);
    await assert.rejects(service.updateVenue({ endsOn: '25/04/2027' }), /Fin du séjour : date invalide/);
    await assert.rejects(service.updateVenue({ startsOn: '2027-04-26' }), /La fin du séjour doit être le jour du début ou après/);
    assert.equal((await service.updateVenue({ endsOn: '' })).venue.endsOn, '', 'an empty string clears a date');
  });

  it('exposes people without email, notes or invitation tokens', async () => {
    const { service } = fixture();
    const { people } = await service.state();
    assert.deepEqual(people.map(person => person.id), ['g1', 'g1__plus_one', 'g2', 'g3']);
    for (const person of people) {
      assert.equal(person.email, undefined);
      assert.equal(person.notes, undefined);
      assert.equal(person.inviteToken, undefined);
    }
  });
});

describe('civil rooms and stays', () => {
  async function withRoom(beds = 1, bedType = 'double') {
    const context = fixture();
    const state = await context.service.createRoom({ building: 'Maison', name: 'Bleue', floor: '1er', bedType, beds, bedding: 'Lits jumeaux' });
    return { ...context, roomId: state.rooms[0].id };
  }

  it('assigns people for the whole stay and refuses a full room', async () => {
    const { service, roomId, rows } = await withRoom(1, 'double');
    await service.saveStay('g1', { roomId });
    await service.saveStay('g1__plus_one', { roomId });
    await assert.rejects(service.saveStay('g2', { roomId }), /complète/);
    assert.equal(rows(CivilStayEntity).length, 2);
    // Re-saving someone already in the room does not count them twice.
    await service.saveStay('g1', { roomId, arrivalAt: '2027-06-12T15:00' });
    assert.equal(rows(CivilStayEntity).find(stay => stay.personId === 'g1').arrivalAt, '2027-06-12T15:00');
  });

  it('records arrival and departure, rejecting departure before arrival and bad values', async () => {
    const { service, rows } = fixture();
    const state = await service.saveStay('g2', { arrivalAt: '2027-06-12T15:00', departureAt: '2027-06-14T11:00' });
    assert.deepEqual(state.stays, [{ personId: 'g2', roomId: null, arrivalAt: '2027-06-12T15:00', departureAt: '2027-06-14T11:00', offsite: false }]);
    await assert.rejects(service.saveStay('g2', { departureAt: '2027-06-12T10:00' }), /après/);
    await assert.rejects(service.saveStay('g2', { arrivalAt: '2027-02-30T10:00' }), /invalides/);
    await assert.rejects(service.saveStay('g2', { arrivalAt: '12/06/2027' }), /invalides/);
    assert.equal(rows(CivilStayEntity)[0].departureAt, '2027-06-14T11:00');
  });

  it('forgets a person once they have neither room nor dates', async () => {
    const { service, roomId, rows } = await withRoom();
    await service.saveStay('g3', { roomId, departureAt: '2027-06-14T11:00' });
    await service.saveStay('g3', { roomId: null });
    assert.equal(rows(CivilStayEntity).length, 1);
    await service.saveStay('g3', { departureAt: null });
    assert.equal(rows(CivilStayEntity).length, 0);
  });

  it('rejects unknown people and rooms', async () => {
    const { service } = fixture();
    await assert.rejects(service.saveStay('nobody', { arrivalAt: null }), /Personne introuvable/);
    await assert.rejects(service.saveStay('g1', { roomId: 'missing' }), /Chambre introuvable/);
  });

  it('refuses to shrink an occupied room below its occupants', async () => {
    const { service, roomId } = await withRoom(2, 'single');
    await service.saveStay('g1', { roomId });
    await service.saveStay('g2', { roomId });
    await assert.rejects(service.updateRoom(roomId, { beds: 1 }), /Déplacez-en 1/);
    const state = await service.updateRoom(roomId, { name: 'Verte', beds: 1, bedType: 'double' });
    assert.equal(state.rooms[0].name, 'Verte');
    assert.equal(state.rooms[0].bedding, 'Lits jumeaux');
  });

  it('validates room fields', async () => {
    const { service } = fixture();
    await assert.rejects(service.createRoom({ building: '', name: 'A', bedType: 'double', beds: 1 }), /Bâtiment/);
    await assert.rejects(service.createRoom({ building: 'M', name: 'A', bedType: 'king', beds: 1 }), /Type de lit/);
    await assert.rejects(service.createRoom({ building: 'M', name: 'A', bedType: 'double', beds: 9 }), /entre 1 et 8/);
  });

  it('records the ambiance and keeps it through other edits', async () => {
    const { service, roomId } = await withRoom();
    assert.equal((await service.state()).rooms[0].ambiance, '');
    await service.updateRoom(roomId, { ambiance: 'calme' });
    const state = await service.updateRoom(roomId, { name: 'Verte' });
    assert.equal(state.rooms[0].ambiance, 'calme');
    await assert.rejects(service.updateRoom(roomId, { ambiance: 'animée' }), /Ambiance invalide/);
  });

  it('keeps arrival and departure when a room is deleted', async () => {
    const { service, roomId } = await withRoom();
    await service.saveStay('g1', { roomId, arrivalAt: '2027-06-12T15:00' });
    const state = await service.deleteRoom(roomId);
    assert.equal(state.rooms.length, 0);
    assert.deepEqual(state.stays, [{ personId: 'g1', roomId: null, arrivalAt: '2027-06-12T15:00', departureAt: null, offsite: false }]);
  });
});

describe('MCP civil wedding tools', () => {
  function mcp(scope = 'housing:edit', toolsets = ['civil']) {
    const { service } = fixture();
    const scopes = parseScopeSpec(scope);
    const context = () => ({
      token: { id: 'organizer-token' }, audit: { entityIds: [] },
      can: (section, level) => hasScope(scopes, section, level), canAdminRead: () => scopes.admin_read === true,
    });
    const runner = new McpToolRunner({
      tools: buildTools({ civil: service }),
      config: { toolsets, readOnly: false, pepper: 'test-civil-pepper-0123456789abcdef' },
      audit: { record: async () => {} }, idempotency: {},
    });
    return {
      names: () => runner.listTools(context()).map(tool => tool.name).filter(name => name.startsWith('civil_')),
      call: async (name, args = {}) => {
        const result = await runner.callTool(context(), name, args);
        if (result.isError) throw new Error(result.content[0].text);
        return JSON.parse(result.content[0].text);
      },
    };
  }

  it('uses the housing scope for reads and edits and the civil toolset for discovery', async () => {
    const reader = mcp('housing:view');
    assert.deepEqual(reader.names(), ['civil_get_state', 'civil_get_schedule']);
    await assert.rejects(reader.call('civil_update_venue', { name: 'Mairie' }), /housing:edit/);
    assert.deepEqual(mcp('guests:edit').names(), []);
    assert.deepEqual(mcp('housing:edit', ['housing']).names(), []);
    const { people } = await reader.call('civil_get_state');
    assert.ok(people.some(person => person.id === 'g1__plus_one'));
    assert.doesNotMatch(JSON.stringify(people), /email|notes|inviteToken|secret-token/);
  });

  it('preserves partial edits, returns the created room, and orders civil movements by local time', async () => {
    const { call } = mcp();
    await call('civil_update_venue', { name: 'Le Clos', address: 'Rue Verte' });
    assert.deepEqual((await call('civil_update_venue', { notes: 'Code portail' })).venue,
      { name: 'Le Clos', address: 'Rue Verte', notes: 'Code portail', startsOn: '', endsOn: '', townHall: '', ceremonyTime: '', cocktailTime: '', rsvpDeadline: '' });
    assert.deepEqual((await call('civil_update_venue', { starts_on: '2027-04-23', ends_on: '2027-04-25' })).venue,
      { name: 'Le Clos', address: 'Rue Verte', notes: 'Code portail', startsOn: '2027-04-23', endsOn: '2027-04-25', townHall: '', ceremonyTime: '', cocktailTime: '', rsvpDeadline: '' });
    assert.deepEqual((await call('civil_update_venue',
      { town_hall: 'Mairie de Sens', ceremony_time: '15:00', cocktail_time: '17:30', rsvp_deadline: '2027-03-01' })).venue,
      { name: 'Le Clos', address: 'Rue Verte', notes: 'Code portail', startsOn: '2027-04-23', endsOn: '2027-04-25',
        townHall: 'Mairie de Sens', ceremonyTime: '15:00', cocktailTime: '17:30', rsvpDeadline: '2027-03-01' });
    const { room } = await call('civil_create_room', { building: 'Maison', name: 'Bleue', bed_type: 'double', beds: 1, ambiance: 'calme' });
    assert.equal(room.capacity, 2);
    assert.equal(room.ambiance, 'calme');
    assert.equal(room.photo_count, 0);
    const { room: renamed } = await call('civil_update_room', { room_id: room.id, name: 'Verte' });
    assert.deepEqual(renamed, { ...room, name: 'Verte' });
    await call('civil_set_stay', { person_id: 'g1__plus_one', room_id: room.id, arrival_at: '2027-06-13T10:00' });
    await call('civil_set_stay', { person_id: 'g2', room_id: room.id, arrival_at: '2027-06-12T19:00' });
    const { stay } = await call('civil_set_stay', { person_id: 'g2', departure_at: '2027-06-13T09:30' });
    assert.equal(stay.room_id, room.id);
    assert.equal(stay.arrival_at, '2027-06-12T19:00');
    await assert.rejects(call('civil_set_stay', { person_id: 'g3', room_id: room.id }), /complète/);
    await assert.rejects(call('civil_set_stay', { person_id: 'g2', departure_at: '2027-02-30T12:00' }), /invalides/);
    const { movements } = await call('civil_get_schedule', { date: '2027-06-13' });
    assert.deepEqual(movements.map(({ kind, person_id, room }) => [kind, person_id, room]),
      [['departure', 'g2', 'Maison · Verte'], ['arrival', 'g1__plus_one', 'Maison · Verte']]);
    await assert.rejects(call('civil_update_room', { room_id: room.id, bed_type: 'single' }), /occupants/);
    await assert.rejects(call('civil_update_room', { room_id: room.id }), /au moins un champ/);
  });

  it('previews room deletion and clearing a stay before applying either change', async () => {
    const { call } = mcp();
    const { room } = await call('civil_create_room', { building: 'Annexe', name: 'Est', bed_type: 'single', beds: 1 });
    await call('civil_set_stay', { person_id: 'g1', room_id: room.id, arrival_at: '2027-06-12T19:00' });
    const deletion = await call('civil_delete_room', { room_id: room.id });
    assert.equal(deletion.impact.occupants, 1);
    assert.equal((await call('civil_get_state')).rooms.length, 1);
    await call('civil_delete_room', { room_id: room.id, confirmation_token: deletion.confirmation_token });
    const clear = { person_id: 'g1', room_id: null, arrival_at: null, departure_at: null };
    const preview = await call('civil_set_stay', clear);
    assert.deepEqual(preview.impact.stay, { ...clear, arrival_at: '2027-06-12T19:00', sleeps_offsite: false });
    assert.equal((await call('civil_get_state')).stays.length, 1);
    assert.equal((await call('civil_set_stay', { ...clear, confirmation_token: preview.confirmation_token })).stay, null);
    assert.deepEqual((await call('civil_get_state')).stays, []);
  });

  it('exports civil data only with admin_read and housing:view', async () => {
    const args = { sections: ['civil'] };
    await assert.rejects(mcp('housing:view', ['overview']).call('wedding_export_snapshot', args), /admin_read/);
    await assert.rejects(mcp('admin_read', ['overview']).call('wedding_export_snapshot', args), /housing:view/);
    const { call } = mcp('admin_read,housing:view', ['overview', 'civil']);
    const result = await call('wedding_export_snapshot', args);
    assert.deepEqual(result.data.civil, await call('civil_get_state'));
  });
});

describe('civil room photos', () => {
  const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(32, 7)]);
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32, 1)]);
  async function withRoom() {
    const context = fixture();
    const state = await context.service.createRoom({ building: 'Maison', name: 'Bleue', bedType: 'double', beds: 1 });
    return { ...context, roomId: state.rooms[0].id };
  }

  it('stores a photo in the database and serves it with the detected type', async () => {
    const { service, roomId, rows } = await withRoom();
    const state = await service.addPhoto(roomId, { data: png.toString('base64') });
    const [photo] = state.rooms[0].photos;
    assert.deepEqual(photo, { id: photo.id, url: `/api/civil/photos/${photo.id}` });
    assert.equal(rows(CivilRoomPhotoEntity)[0].roomId, roomId);
    const served = await service.photo(photo.id);
    assert.equal(served.contentType, 'image/png');
    assert.ok(Buffer.from(served.data).equals(png));
    assert.equal((await service.photo((await service.addPhoto(roomId, { data: jpeg.toString('base64') })).rooms[0].photos[1].id)).contentType, 'image/jpeg');
  });

  it('refuses what is not a small JPEG, PNG or WebP image', async () => {
    const { service, roomId, rows } = await withRoom();
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    await assert.rejects(service.addPhoto(roomId, { data: svg.toString('base64') }), /Format non pris en charge/);
    await assert.rejects(service.addPhoto(roomId, { data: 'data:image/png;base64,AAAA' }), /Photo invalide/);
    await assert.rejects(service.addPhoto(roomId, {}), /Photo invalide/);
    const heavy = Buffer.concat([jpeg, Buffer.alloc(MAX_PHOTO_BYTES)]);
    await assert.rejects(service.addPhoto(roomId, { data: heavy.toString('base64') }), /trop lourde/);
    await assert.rejects(service.addPhoto('3f1c2a7e-0000-4000-8000-000000000000', { data: jpeg.toString('base64') }), /Chambre introuvable/);
    await assert.rejects(service.addPhoto('pas-un-id', { data: jpeg.toString('base64') }), /Chambre introuvable/);
    assert.equal(rows(CivilRoomPhotoEntity).length, 0);
  });

  it('limits photos per room, removes one, and drops them with their room', async () => {
    const { service, roomId, rows } = await withRoom();
    for (let i = 0; i < MAX_PHOTOS_PER_ROOM; i += 1) await service.addPhoto(roomId, { data: jpeg.toString('base64') });
    await assert.rejects(service.addPhoto(roomId, { data: jpeg.toString('base64') }), /au maximum/);
    const [first, second] = (await service.state()).rooms[0].photos;
    const state = await service.removePhoto(roomId, first.id);
    assert.equal(state.rooms[0].photos[0].id, second.id);
    await assert.rejects(service.removePhoto(roomId, first.id), /Photo introuvable/);
    await assert.rejects(service.photo(first.id), /Photo introuvable/);
    await assert.rejects(service.photo('../etc/passwd'), /Photo introuvable/);
    await service.deleteRoom(roomId);
    assert.equal(rows(CivilRoomPhotoEntity).length, 0);
  });

  it('shows a household only the rooms its people sleep in, and only their photos', async () => {
    const { service, roomId } = await withRoom();
    const other = (await service.createRoom({ building: 'Chalets', name: 'Figuier', bedType: 'double', beds: 1 }))
      .rooms.find(room => room.name === 'Figuier').id;
    const photo = (await service.addPhoto(roomId, { data: jpeg.toString('base64') })).rooms.find(room => room.id === roomId).photos[0];
    const hidden = (await service.addPhoto(other, { data: png.toString('base64') })).rooms.find(room => room.id === other).photos[0];
    await service.saveStay('g1', { roomId });
    await service.saveStay('g2', { roomId: other });
    const household = ['g1', 'g1__plus_one'];
    assert.deepEqual(await service.householdRooms(household), [{ name: 'Bleue', building: 'Maison', floor: '', photoId: photo.id }]);
    assert.deepEqual(await service.householdRooms(['g3']), []);
    assert.equal((await service.householdPhoto(household, photo.id)).contentType, 'image/jpeg');
    await assert.rejects(service.householdPhoto(household, hidden.id), /Photo introuvable/);
    await assert.rejects(service.householdPhoto(['g3'], photo.id), /Photo introuvable/);
    await assert.rejects(service.householdPhoto(household, '../etc/passwd'), /Photo introuvable/);
  });
});
