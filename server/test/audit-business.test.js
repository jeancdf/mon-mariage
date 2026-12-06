const assert = require('node:assert/strict');
const { describe, it } = require('node:test');
const { randomUUID } = require('node:crypto');
const { BadRequestException, ConflictException, NotFoundException } = require('@nestjs/common');

const { GuestsService } = require('../dist/guests/guests.service.js');
const { GuestEntity } = require('../dist/guests/guest.entity.js');
const { RoomGuestEntity } = require('../dist/housing/room-guest.entity.js');
const { HousingStayEntity } = require('../dist/housing/housing-stay.entity.js');
const { HouseEntity } = require('../dist/housing/house.entity.js');
const { RoomEntity } = require('../dist/housing/room.entity.js');
const { TableGuestEntity } = require('../dist/seating/table-guest.entity.js');
const { SeatingTableEntity } = require('../dist/seating/seating-table.entity.js');
const { PresenceEntity } = require('../dist/final-weeks/entities/presence.entity.js');
const { CivilStayEntity } = require('../dist/civil/civil-stay.entity.js');
const { CivilRoomEntity } = require('../dist/civil/civil-room.entity.js');
const { CivilVenueEntity } = require('../dist/civil/civil-venue.entity.js');
const { CivilRoomPhotoEntity } = require('../dist/civil/civil-room-photo.entity.js');
const { SeatingService } = require('../dist/seating/seating.service.js');
const { SeatingController } = require('../dist/seating/seating.controller.js');
const { FinalWeeksService } = require('../dist/final-weeks/final-weeks.service.js');
const { expandRecurrenceDates, isDateInWindow, isRealIsoDate } = require('../dist/final-weeks/final-weeks.utils.js');
const { OperationalTaskEntity } = require('../dist/final-weeks/entities/operational-task.entity.js');
const { TaskAssigneeEntity } = require('../dist/final-weeks/entities/task-assignee.entity.js');
const { MealPlanEntity } = require('../dist/final-weeks/entities/meal-plan.entity.js');
const { MealCookEntity } = require('../dist/final-weeks/entities/meal-cook.entity.js');
const { AccountEntity } = require('../dist/auth/entities/account.entity.js');
const { HousingService } = require('../dist/housing/housing.service.js');
const { BudgetService } = require('../dist/budget/budget.service.js');
const { VendorsService } = require('../dist/vendors/vendors.service.js');
const { validateVendorDetails } = require('../dist/vendors/vendor-schema.js');
const { CivilService } = require('../dist/civil/civil.service.js');
const { TodosService } = require('../dist/todos/todos.service.js');
const { TodoGroupEntity } = require('../dist/todos/todo-group.entity.js');
const { TodoTaskEntity } = require('../dist/todos/todo-task.entity.js');

const guest = (id = 'g1', patch = {}) => ({
  id,
  firstName: 'Paul',
  lastName: 'Martin',
  email: '',
  organizationRole: 'other',
  category: 'amis',
  rsvp: 'confirmed',
  hasPlusOne: false,
  plusOneName: '',
  plusOneRsvp: 'pending',
  kids: [],
  events: ['dinner'],
  dietary: '',
  transport: '',
  needsHousing: false,
  notes: 'secret-note',
  inviteToken: `secret-token-${id}`,
  inviteTokenCreatedAt: new Date(0),
  ...patch,
});

function makeRelationalDb(seed = {}) {
  let state = new Map(Object.entries(seed).map(([k, v]) => [k, structuredClone(v)]));
  const locks = [];
  const rows = entity => {
    const key = typeof entity === 'string' ? entity : entity.name;
    if (!state.has(key)) state.set(key, []);
    return state.get(key);
  };
  const keyOf = entity => {
    if (entity === HousingStayEntity) return 'guestId';
    if (entity === CivilStayEntity) return 'personId';
    if (entity === PresenceEntity) return 'guestPersonId';
    return 'id';
  };
  const matches = (row, where = {}) => Object.entries(where).every(([key, value]) =>
    value?.type === 'in' ? value.value.includes(row[key])
      : value?.type === 'isNull' ? row[key] == null
        : row[key] === value);

  const manager = {
    query: async (sql, params = []) => {
      if (/pg_advisory_xact_lock/.test(sql)) locks.push(params[0]);
    },
    getRepository(entity) {
      return {
        manager,
        create: input => structuredClone(input),
        find: async (options = {}) => rows(entity).filter(row => matches(row, options.where)).map(row => {
          const copy = structuredClone(row);
          if (entity === SeatingTableEntity && options.relations?.assignments) {
            copy.assignments = rows(TableGuestEntity).filter(a => a.tableId === row.id).map(a => ({ ...a }));
          }
          if (entity === HouseEntity && options.relations) {
            copy.rooms = rows(RoomEntity).filter(room => room.houseId === row.id).map(room => ({
              ...room,
              assignments: rows(RoomGuestEntity).filter(a => a.roomId === room.id).map(a => ({ ...a })),
            }));
          }
          return copy;
        }),
        findOne: async options => {
          const found = rows(entity).find(row => matches(row, options.where));
          if (!found) return null;
          const copy = structuredClone(found);
          if (entity === SeatingTableEntity && options.relations?.assignments) {
            copy.assignments = rows(TableGuestEntity).filter(a => a.tableId === found.id).map(a => ({ ...a }));
          }
          if (entity === OperationalTaskEntity && options.relations?.assignees) {
            copy.assignees = rows(TaskAssigneeEntity).filter(a => a.taskId === found.id).map(a => ({ ...a }));
          }
          if (entity === MealPlanEntity && options.relations?.cooks) {
            copy.cooks = rows(MealCookEntity).filter(c => c.mealId === found.id).map(c => ({ ...c }));
          }
          return copy;
        },
        count: async (options = {}) => rows(entity).filter(row => matches(row, options.where)).length,
        save: async input => {
          const items = Array.isArray(input) ? input : [input];
          const savedList = items.map(item => {
            const key = keyOf(entity);
            const copy = structuredClone(item);
            if (entity === SeatingTableEntity) delete copy.assignments;
            if (entity === OperationalTaskEntity) delete copy.assignees;
            if (entity === MealPlanEntity) delete copy.cooks;
            const saved = { ...copy, [key]: copy[key] ?? randomUUID() };
            const index = rows(entity).findIndex(row => row[key] === saved[key]);
            if (index < 0) rows(entity).push(saved); else rows(entity)[index] = saved;
            return structuredClone(saved);
          });
          return Array.isArray(input) ? savedList : savedList[0];
        },
        insert: async input => {
          const items = Array.isArray(input) ? input : [input];
          for (const item of items) rows(entity).push(structuredClone(item));
        },
        update: async (where, patch) => {
          for (const row of rows(entity)) if (matches(row, where)) Object.assign(row, patch);
        },
        delete: async condition => {
          const list = rows(entity);
          const before = list.length;
          const where = typeof condition === 'string' ? { [keyOf(entity)]: condition } : condition;
          const remaining = list.filter(row => !matches(row, where));
          state.set(entity.name, remaining);
          return { affected: before - remaining.length };
        },
      };
    },
    async transaction(work) {
      const snapshot = new Map([...state].map(([k, v]) => [k, structuredClone(v)]));
      try {
        return await work(manager);
      } catch (error) {
        state = snapshot;
        throw error;
      }
    },
  };

  return { manager, rows, locks };
}

describe('C1 & M13 & Mineur #9: GuestsService', () => {
  it('C1: normalizes guest before asserting email so category temoins maps to witness', async () => {
    const db = makeRelationalDb();
    const checked = [];
    const accounts = {
      withManager: () => accounts,
      assertGuestAccountEmail: async (email, guestId, role) => {
        checked.push({ email, guestId, role });
        if (email === 'taken@example.com' && role === 'witness') {
          throw new ConflictException('Cette adresse e-mail est déjà rattachée à un compte.');
        }
      },
      syncGuestAccount: async () => {},
      reconcileGuestAccounts: async () => {},
    };
    const service = new GuestsService(
      db.manager.getRepository(GuestEntity),
      db.manager.getRepository(RoomGuestEntity),
      db.manager.getRepository(TableGuestEntity),
      accounts,
    );

    await assert.rejects(
      () => service.create({ firstName: 'Luc', email: '  TAKEN@Example.COM ', category: 'temoins' }),
      ConflictException,
    );
    assert.deepEqual(checked, [{ email: 'taken@example.com', guestId: undefined, role: 'witness' }]);
  });

  it('M13: removeDeclinedAssignments frees rooms and seats while preserving stay and presence', async () => {
    const db = makeRelationalDb({
      [GuestEntity.name]: [guest('g1', { rsvp: 'confirmed' }), guest('g2', { rsvp: 'confirmed' })],
      [RoomGuestEntity.name]: [{ id: 'r1', guestId: 'g1', roomId: 'room1', night: '2027-07-16' }],
      [TableGuestEntity.name]: [{ id: 't1', guestId: 'g1', tableId: 'tab1', seat: 0 }],
      [PresenceEntity.name]: [
        { guestPersonId: 'g1', arrivalAt: new Date(), departureAt: null, mealSelections: {} },
        { guestPersonId: 'g2', arrivalAt: new Date(), departureAt: null, mealSelections: {} },
      ],
      [HousingStayEntity.name]: [
        { guestId: 'g1', arrivalDate: '2027-07-15', departureDate: '2027-07-17' },
        { guestId: 'g2', arrivalDate: '2027-07-15', departureDate: '2027-07-17' },
      ],
    });
    const accounts = {
      withManager: () => accounts,
      assertGuestAccountEmail: async () => {},
      syncGuestAccount: async () => {},
      reconcileGuestAccounts: async () => {},
    };
    const service = new GuestsService(
      db.manager.getRepository(GuestEntity),
      db.manager.getRepository(RoomGuestEntity),
      db.manager.getRepository(TableGuestEntity),
      accounts,
    );

    await service.update('g1', { rsvp: 'declined' });
    assert.equal(db.rows(RoomGuestEntity).length, 0);
    assert.equal(db.rows(TableGuestEntity).length, 0);
    assert.deepEqual(db.rows(PresenceEntity).map(p => p.guestPersonId), ['g1', 'g2']);
    assert.deepEqual(db.rows(HousingStayEntity).map(s => s.guestId), ['g1', 'g2']);
  });

  it('Mineur #9: normalizeKids rejects boolean age and normalizes null to empty string', async () => {
    const db = makeRelationalDb();
    const accounts = {
      withManager: () => accounts,
      assertGuestAccountEmail: async () => {},
      syncGuestAccount: async () => {},
      reconcileGuestAccounts: async () => {},
    };
    const service = new GuestsService(
      db.manager.getRepository(GuestEntity),
      db.manager.getRepository(RoomGuestEntity),
      db.manager.getRepository(TableGuestEntity),
      accounts,
    );

    await assert.rejects(
      () => service.create({ firstName: 'Marc', kids: [{ id: 'k1', name: 'Léo', age: true }] }),
      BadRequestException,
    );
    await assert.rejects(
      () => service.create({ firstName: 'Marc', kids: [{ id: 'k1', name: 'Léo', age: false }] }),
      BadRequestException,
    );
    const created = await service.create({
      firstName: 'Marc',
      kids: [
        { id: 'k1', name: 'Léo', age: null },
        { id: 'k2', name: 'Mia', age: '7' },
      ],
    });
    assert.equal(created.kids[0].age, '');
    assert.equal(created.kids[1].age, '7');
  });
});

describe('C6 & M10 & M11 & M22: SeatingService & SeatingController', () => {
  it('C6: findPeople returns safe GuestPerson projections without secrets', async () => {
    const db = makeRelationalDb({
      [GuestEntity.name]: [
        guest('g1', {
          firstName: 'Alice',
          lastName: 'Dupont',
          dietary: 'Végétarien',
          needsHousing: true,
          hasPlusOne: true,
          plusOneName: 'Bob',
          plusOneRsvp: 'pending',
          kids: [{ id: 'k1', name: 'Chloé', age: 8, rsvp: 'confirmed' }],
        }),
      ],
    });
    const service = new SeatingService(
      db.manager.getRepository(SeatingTableEntity),
      db.manager.getRepository(TableGuestEntity),
      db.manager.getRepository(GuestEntity),
    );
    const controller = new SeatingController(service);
    const people = await controller.findPeople();
    assert.equal(people.length, 3);
    assert.deepEqual(people[0], {
      id: 'g1',
      guestId: 'g1',
      parentGuestId: 'g1',
      firstName: 'Alice',
      lastName: 'Dupont',
      fullName: 'Alice Dupont',
      category: 'amis',
      rsvp: 'confirmed',
      dietary: 'Végétarien',
      isPlusOne: false,
      isKid: false,
      age: null,
      needsHousing: true,
    });
    assert.equal(people[2].age, 8);
    assert.equal(people[2].isKid, true);
    const json = JSON.stringify(people);
    assert.equal(json.includes('secret-note'), false);
    assert.equal(json.includes('secret-token'), false);
    assert.equal('email' in people[0], false);
  });

  it('M10/M11/M22: validates name and rotation, locks updateTable, throws ConflictException on full seat/overflow', async () => {
    const tableId = randomUUID();
    const db = makeRelationalDb({
      [GuestEntity.name]: [guest('g1'), guest('g2'), guest('g3')],
      [SeatingTableEntity.name]: [
        { id: tableId, name: 'Table 1', seats: 2, shape: 'rect', x: 100, y: 100, rotation: 0 },
      ],
      [TableGuestEntity.name]: [
        { id: 'a1', guestId: 'g1', tableId, seat: 0 },
        { id: 'a2', guestId: 'g2', tableId, seat: 1 },
      ],
    });
    const service = new SeatingService(
      db.manager.getRepository(SeatingTableEntity),
      db.manager.getRepository(TableGuestEntity),
      db.manager.getRepository(GuestEntity),
    );

    await assert.rejects(() => service.createTable({ name: '   ', seats: 8 }), BadRequestException);
    await assert.rejects(() => service.updateTable(tableId, { name: '' }), BadRequestException);
    await assert.rejects(() => service.updateTable(tableId, { rotation: Number.NaN }), BadRequestException);
    await assert.rejects(() => service.updateTable(tableId, { rotation: Infinity }), BadRequestException);

    const updated = await service.updateTable(tableId, { rotation: -90 });
    assert.equal(updated[0].rotation, 270);
    assert.ok(db.locks.length > 0);

    // M22: assigning to a full table throws ConflictException
    await assert.rejects(() => service.assignGuest('g3', tableId, null), ConflictException);
    await assert.rejects(
      () => new SeatingController(service).assignGuest('g3', { tableId, seat: 0 }),
      ConflictException,
    );
  });
});

describe('M12, M14, M15, M38, Mineurs #7-#8: FinalWeeks', () => {
  const eventConfig = {
    getConfiguration: () => ({
      weddingDate: '2027-07-16',
      weddingPlace: 'Escayrac',
      preparationStart: '2027-05-21',
      dailyStart: '2027-07-09',
      timeZone: 'Europe/Paris',
    }),
    getTimeZone: () => 'Europe/Paris',
  };

  it('M12: validates real ISO dates and recurrence types', () => {
    assert.equal(isRealIsoDate('2027-02-28'), true);
    assert.equal(isRealIsoDate('2027-02-29'), false);
    assert.equal(isRealIsoDate('2027-02-30'), false);
    assert.equal(isDateInWindow('2027-06-31', '2027-05-21', '2027-07-16'), false);
    assert.throws(() => expandRecurrenceDates('2027-07-10', '2027-07-16', { type: 'daily', untilDate: '2027-02-30' }), BadRequestException);
    assert.throws(() => expandRecurrenceDates('2027-07-10', '2027-07-16', { type: 'monthly' }), BadRequestException);
  });

  it('M12: createTasks pre-validates occurrenceEnd before writing any task', async () => {
    const db = makeRelationalDb({
      [AccountEntity.name]: [{ id: 'acc-1', status: 'active' }],
    });
    const service = new FinalWeeksService(
      db.manager.getRepository(PresenceEntity),
      db.manager.getRepository(MealPlanEntity),
      db.manager.getRepository(MealCookEntity),
      db.manager.getRepository(OperationalTaskEntity),
      db.manager.getRepository(TaskAssigneeEntity),
      db.manager.getRepository(GuestEntity),
      db.manager.getRepository(AccountEntity),
      db.manager.getRepository(RoomGuestEntity),
      eventConfig,
    );

    // Last occurrence on 2027-07-16 23:00 Paris (21:00Z) ends on 2027-07-17 01:00 Paris (23:00Z) -> outside window -> 0 tasks written
    await assert.rejects(
      () => service.createTasks(
        { id: 'org', isOrganizer: true },
        {
          title: 'Rangement',
          scheduledAt: '2027-07-15T21:00:00.000Z',
          endsAt: '2027-07-15T23:00:00.000Z',
          recurrence: { type: 'daily', untilDate: '2027-07-16' },
        },
      ),
      BadRequestException,
    );
    assert.equal(db.rows(OperationalTaskEntity).length, 0);
  });

  it('M12: saveMeal and updateTask validate accounts before persisting and roll back atomically', async () => {
    const db = makeRelationalDb({
      [AccountEntity.name]: [{ id: 'acc-1', status: 'active' }],
      [OperationalTaskEntity.name]: [{
        id: 'task-1', title: 'Courses', notes: '', category: 'groceries',
        scheduledAt: new Date('2027-07-12T10:00:00.000Z'), endsAt: null, status: 'todo',
        recurrenceGroupId: null, createdByAccountId: 'acc-1',
      }],
    });
    const service = new FinalWeeksService(
      db.manager.getRepository(PresenceEntity),
      db.manager.getRepository(MealPlanEntity),
      db.manager.getRepository(MealCookEntity),
      db.manager.getRepository(OperationalTaskEntity),
      db.manager.getRepository(TaskAssigneeEntity),
      db.manager.getRepository(GuestEntity),
      db.manager.getRepository(AccountEntity),
      db.manager.getRepository(RoomGuestEntity),
      eventConfig,
    );

    await assert.rejects(
      () => service.saveMeal({ id: 'org', isOrganizer: true }, '2027-07-12', 'lunch', { menu: 'Pâtes', cookIds: ['missing'] }),
      BadRequestException,
    );
    assert.equal(db.rows(MealPlanEntity).length, 0);

    await assert.rejects(
      () => service.updateTask({ id: 'org', isOrganizer: true }, 'task-1', { title: 'Modifié', assigneeIds: ['missing'] }),
      BadRequestException,
    );
    assert.equal(db.rows(OperationalTaskEntity)[0].title, 'Courses');
  });

  it('M14, M15, M38, Mineur #7 & #8: hub counts, local overdue, disabled accounts, and presence input validation', async () => {
    const db = makeRelationalDb({
      [GuestEntity.name]: [
        guest('g-ok', { rsvp: 'confirmed', firstName: 'Alice' }),
        guest('g-no', { rsvp: 'declined', firstName: 'Bob' }),
      ],
      [PresenceEntity.name]: [
        {
          guestPersonId: 'g-ok',
          arrivalAt: new Date('2027-07-11T10:00:00.000Z'),
          departureAt: new Date('2027-07-15T10:00:00.000Z'),
          mealSelections: { '2027-07-12': ['lunch'] },
        },
        {
          guestPersonId: 'g-no',
          arrivalAt: new Date('2027-07-11T10:00:00.000Z'),
          departureAt: new Date('2027-07-15T10:00:00.000Z'),
          mealSelections: { '2027-07-12': ['lunch'] },
        },
      ],
      [AccountEntity.name]: [
        { id: 'acc-active', guestId: 'g-ok', email: 'alice@example.com', status: 'active' },
        { id: 'acc-disabled-used', guestId: null, email: 'used@example.com', status: 'disabled' },
        { id: 'acc-disabled-unused', guestId: null, email: 'unused@example.com', status: 'disabled' },
      ],
      [MealPlanEntity.name]: [{
        id: 'm1', date: '2027-07-12', kind: 'lunch', menu: 'Salade', notes: '',
        cooks: [{ mealId: 'm1', accountId: 'acc-disabled-used' }],
      }],
      [MealCookEntity.name]: [{ mealId: 'm1', accountId: 'acc-disabled-used' }],
      [OperationalTaskEntity.name]: [
        // 2027-07-11T23:00:00.000Z is 2027-07-12 01:00 in Europe/Paris -> NOT overdue on 2027-07-12
        {
          id: 't1', title: 'Matin', notes: '', category: 'other',
          scheduledAt: new Date('2027-07-11T23:00:00.000Z'), endsAt: null, status: 'todo',
          recurrenceGroupId: null, createdByAccountId: 'acc-active',
        },
        {
          id: 't2', title: 'Fait', notes: '', category: 'other',
          scheduledAt: new Date('2027-07-12T10:00:00.000Z'), endsAt: null, status: 'done',
          recurrenceGroupId: null, createdByAccountId: 'acc-active',
        },
        {
          id: 't3', title: 'Annulé', notes: '', category: 'other',
          scheduledAt: new Date('2027-07-12T10:00:00.000Z'), endsAt: null, status: 'cancelled',
          recurrenceGroupId: null, createdByAccountId: 'acc-active',
        },
      ],
    });
    const service = new FinalWeeksService(
      db.manager.getRepository(PresenceEntity),
      db.manager.getRepository(MealPlanEntity),
      db.manager.getRepository(MealCookEntity),
      db.manager.getRepository(OperationalTaskEntity),
      db.manager.getRepository(TaskAssigneeEntity),
      db.manager.getRepository(GuestEntity),
      db.manager.getRepository(AccountEntity),
      db.manager.getRepository(RoomGuestEntity),
      eventConfig,
    );

    const hub = await service.getHub(new Date('2027-07-12T10:00:00.000Z'));
    assert.equal(hub.people.length, 1);
    assert.equal(hub.summary.currentlyPresent, 1);
    assert.equal(hub.summary.todayMeals.lunch, 1);
    assert.equal(hub.summary.overdue, 0);
    // Mineur #7: 1 done out of 2 non-cancelled tasks = 50% (not 33%)
    assert.equal(hub.summary.completion, 50);
    // M38: includes acc-active (disabled: false) and acc-disabled-used (disabled: true), excludes unused disabled
    assert.deepEqual(
      hub.accounts.map(a => ({ id: a.id, disabled: a.disabled })),
      [{ id: 'acc-active', disabled: false }, { id: 'acc-disabled-used', disabled: true }],
    );

    // Mineur #8: updatePresence input validation
    await assert.rejects(() => service.updatePresence({ id: 'org', isOrganizer: true }, 'g-ok', null), BadRequestException);
    await assert.rejects(() => service.updatePresence({ id: 'org', isOrganizer: true }, 'g-ok', { mealSelections: [] }), BadRequestException);
    await assert.rejects(() => service.updatePresence({ id: 'org', isOrganizer: true }, 'g-ok', { mealSelections: null }), BadRequestException);
  });
});

describe('M16 & M19: HousingService', () => {
  it('M16 & M19: rejects declined stays, excludes declined from needsHousing, validates strict firstNight', async () => {
    const db = makeRelationalDb({
      [GuestEntity.name]: [
        guest('g-ok', { rsvp: 'confirmed', needsHousing: true }),
        guest('g-no', { rsvp: 'declined', needsHousing: true }),
      ],
      [HouseEntity.name]: [{ id: 'h1', name: 'Maison' }],
      [RoomEntity.name]: [{ id: 'r1', houseId: 'h1', name: 'Chambre', beds: 1, bedType: 'double' }],
      [HousingStayEntity.name]: [{ guestId: 'g-no', arrivalDate: '2027-07-15', departureDate: '2027-07-17' }],
    });
    const config = {
      getConfiguration: () => ({ weddingDate: '2027-07-16', dailyStart: '2027-07-09' }),
      getTimeZone: () => 'Europe/Paris',
    };
    const service = new HousingService(
      db.manager.getRepository(HouseEntity),
      db.manager.getRepository(RoomEntity),
      db.manager.getRepository(RoomGuestEntity),
      config,
    );

    await assert.rejects(() => service.saveStay('g-no', '2027-07-15', '2027-07-17'), ConflictException);
    const cal = await service.calendar();
    assert.equal(cal.people.find(p => p.id === 'g-ok').needsHousing, true);
    assert.equal(cal.people.find(p => p.id === 'g-no').needsHousing, false);

    await assert.rejects(() => service.assignGuest('g-ok', 'r1', '2027-02-30'), BadRequestException);
    await assert.rejects(() => service.assignGuest('g-ok', 'r1', 'July 15, 2027'), BadRequestException);
  });
});

describe('M17: BudgetService', () => {
  it('rejects invalid numbers and empty labels on create and patch while keeping negative refunds', async () => {
    const repo = (list = []) => ({
      find: async () => list,
      findOne: async ({ where }) => list.find(i => i.id === where.id) ?? null,
      create: v => ({ ...v }),
      save: async v => v,
      delete: async () => ({ affected: 1 }),
    });
    const cat = { id: 'c1', name: 'Traiteur', estimated: 1000, items: [] };
    const item = { id: 'i1', categoryId: 'c1', label: 'Acompte', amount: 200, date: '' };
    const service = new BudgetService(repo([cat]), repo([item]), { transaction: async () => {} });

    await assert.rejects(() => service.createCategory({ name: '   ', estimated: 100 }), BadRequestException);
    await assert.rejects(() => service.createCategory({ name: 'Fleurs', estimated: -10 }), BadRequestException);
    await assert.rejects(() => service.createCategory({ name: 'Fleurs', estimated: true }), BadRequestException);
    await assert.rejects(() => service.updateCategory('c1', { estimated: 'abc' }), BadRequestException);
    await assert.rejects(() => service.updateCategory('c1', { estimated: Infinity }), BadRequestException);
    await assert.rejects(() => service.createItem('c1', { label: '', amount: 50, date: '' }), BadRequestException);
    await assert.rejects(() => service.updateItem('i1', { amount: 'Infinity' }), BadRequestException);
    await assert.rejects(() => service.updateItem('i1', { amount: null }), BadRequestException);
    await service.updateItem('i1', { amount: -100 });
  });
});

describe('M18: VendorsService & vendor-schema', () => {
  it('validates category, status, prices, rating, details, and real calendar dates', async () => {
    const existing = {
      id: 'v1', category: 'traiteur', name: 'Dupont', contactName: '', phone: '', email: '', website: '',
      instagram: '', address: '', priceEstimate: 1000, priceFinal: 0, depositAmount: 0, depositPaid: false,
      balanceDueDate: '', status: 'a-contacter', meetingDate: '', contractSigned: false, contractUrl: '',
      rating: 3, notes: '', details: {},
    };
    const repo = {
      find: async () => [existing],
      findOne: async ({ where }) => (where.id === 'v1' ? { ...existing } : null),
      create: v => ({ ...v }),
      save: async v => v,
      delete: async () => ({ affected: 1 }),
    };
    const service = new VendorsService(repo);

    await assert.rejects(() => service.create({ name: 'Test' }), BadRequestException);
    await assert.rejects(() => service.create({ category: 'inconnue', name: 'Test' }), BadRequestException);
    await assert.rejects(() => service.update('v1', { category: null }), BadRequestException);
    await assert.rejects(() => service.update('v1', { status: 'bogus' }), BadRequestException);
    await assert.rejects(() => service.update('v1', { priceEstimate: -5 }), BadRequestException);
    await assert.rejects(() => service.update('v1', { priceFinal: 'nan' }), BadRequestException);
    await assert.rejects(() => service.update('v1', { rating: 6 }), BadRequestException);
    await assert.rejects(() => service.update('v1', { rating: 2.5 }), BadRequestException);
    await assert.rejects(() => service.update('v1', { details: [] }), BadRequestException);

    const errors = validateVendorDetails('traiteur', { tastingDate: '2027-02-30' });
    assert.equal(errors.length, 1);
  });
});

describe('M20: CivilService', () => {
  it('cleans up dateless stays on deleteRoom and rejects non-UUID roomId in saveStay', async () => {
    const roomId = randomUUID();
    const db = makeRelationalDb({
      [GuestEntity.name]: [guest('g1'), guest('g2')],
      [CivilVenueEntity.name]: [{ id: 1, name: 'Mairie', address: '', notes: '' }],
      [CivilRoomEntity.name]: [{ id: roomId, building: 'A', name: 'Bleue', floor: '', bedType: 'double', beds: 1, bedding: '', ambiance: '' }],
      [CivilStayEntity.name]: [
        { personId: 'g1', roomId, arrivalAt: null, departureAt: null },
        { personId: 'g2', roomId, arrivalAt: '2027-06-12T15:00', departureAt: null },
      ],
    });
    const service = new CivilService(db.manager.getRepository(CivilVenueEntity));

    await assert.rejects(() => service.saveStay('g1', { roomId: 'not-a-uuid' }), NotFoundException);
    const state = await service.deleteRoom(roomId);
    assert.deepEqual(state.stays, [
      { personId: 'g2', roomId: null, arrivalAt: '2027-06-12T15:00', departureAt: null, offsite: false },
    ]);
  });

  it('keeps a person who sleeps off site out of every room, until a room is given again', async () => {
    const roomId = randomUUID();
    const db = makeRelationalDb({
      [GuestEntity.name]: [guest('g1', { invitedCivil: true })],
      [CivilVenueEntity.name]: [{ id: 1, name: 'Mairie', address: '', notes: '' }],
      [CivilRoomEntity.name]: [{ id: roomId, building: 'A', name: 'Bleue', floor: '', bedType: 'double', beds: 1, bedding: '', ambiance: '' }],
      [CivilStayEntity.name]: [{ personId: 'g1', roomId, arrivalAt: null, departureAt: null, offsite: false }],
    });
    const service = new CivilService(db.manager.getRepository(CivilVenueEntity));

    let state = await service.saveStay('g1', { offsite: true });
    assert.deepEqual(state.stays, [{ personId: 'g1', roomId: null, arrivalAt: null, departureAt: null, offsite: true }]);
    await assert.rejects(() => service.saveStay('g1', { offsite: 'oui' }), BadRequestException);
    await assert.rejects(() => service.saveStay('g1', { roomId, offsite: true }), BadRequestException);

    state = await service.saveStay('g1', { roomId });
    assert.deepEqual(state.stays, [{ personId: 'g1', roomId, arrivalAt: null, departureAt: null, offsite: false }]);
    state = await service.saveStay('g1', { offsite: true });
    state = await service.saveStay('g1', { offsite: false });
    assert.deepEqual(state.stays, []);
  });
});

describe('M21: TodosService', () => {
  it('validates title/label, done boolean, assignee enum, and acquires lock in addItems', async () => {
    const db = makeRelationalDb({
      [TodoGroupEntity.name]: [{ id: 'grp1', title: 'Mairie' }],
      [TodoTaskEntity.name]: [{ id: 't1', groupId: 'grp1', label: 'Dossier', done: false, assignee: 'marie', dueDate: '' }],
    });
    const service = new TodosService(
      db.manager.getRepository(TodoGroupEntity),
      db.manager.getRepository(TodoTaskEntity),
    );

    await assert.rejects(() => service.createGroup({ title: '  ' }), BadRequestException);
    await assert.rejects(() => service.updateGroup('grp1', { title: '' }), BadRequestException);
    await assert.rejects(() => service.createTask('grp1', { label: '' }), BadRequestException);
    await assert.rejects(() => service.updateTask('t1', { label: '  ' }), BadRequestException);
    await assert.rejects(() => service.updateTask('t1', { done: 'yes' }), BadRequestException);
    await assert.rejects(() => service.updateTask('t1', { assignee: 'inconnu' }), BadRequestException);

    await service.addItems([{ groupTitle: 'Mairie', label: 'Bans', assignee: 'elle' }]);
    assert.ok(db.locks.length > 0);
  });
});
