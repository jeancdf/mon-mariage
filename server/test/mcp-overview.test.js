const assert = require('node:assert/strict');
const { describe, it } = require('node:test');

const { overviewTools } = require('../dist/mcp/tools/overview.tools.js');
const { adminTools } = require('../dist/mcp/tools/admin.tools.js');
const { McpToolError } = require('../dist/mcp/tools/tool-helpers.js');

const TZ = 'Europe/Paris';
const dayOffset = days => {
  const date = new Date(Date.now() + days * 86_400_000);
  return new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
};

const makeCtx = (allowed = 'all') => ({
  audit: { entityIds: [] },
  account: { id: 'a1' },
  can: section => allowed === 'all' || allowed.includes(section),
});

const guest = (id, overrides = {}) => ({
  id, firstName: id, lastName: 'Dupont', email: `${id}@x.fr`, category: 'amis', rsvp: 'confirmed',
  hasPlusOne: false, plusOneName: '', plusOneRsvp: 'pending', kids: [], needsHousing: false,
  inviteToken: 'SECRET-TOKEN', inviteTokenCreatedAt: new Date(), ...overrides,
});

const makeDeps = (overrides = {}) => ({
  eventConfig: {
    getConfiguration: () => ({
      weddingDate: dayOffset(40), weddingPlace: 'Escayrac', preparationStart: dayOffset(-16), dailyStart: dayOffset(33),
      timeZone: TZ, coupleNames: ['Marie', 'Elle'],
    }),
  },
  dashboard: {
    getSummary: async () => ({
      guests: { total: 10, confirmed: 6, pending: 3, declined: 1 },
      housing: { occupiedBeds: 2, totalBeds: 8 },
      seating: { seated: 4, totalSeats: 20 },
      budget: { totalEstimated: 1000, totalSpent: 400, categories: [{ id: 'c', name: 'Traiteur', estimated: 1000, spent: 400 }] },
      todos: { total: 5, done: 2 },
      vendors: { count: 3, reserved: 1, totalCommitted: 900 },
      daysRemaining: 40,
      finalWeeks: { currentlyPresent: 0, overdue: 1 },
    }),
  },
  guests: { findAll: async () => [guest('anna', { rsvp: 'pending' }), guest('bob')] },
  housing: { calendar: async () => ({ nights: ['2027-01-01', '2027-01-02'], houses: [], people: [], assignments: [] }) },
  seating: { findAll: async () => [] },
  vendors: { findAll: async () => [] },
  todos: { findAll: async () => [] },
  budget: { find: async () => ({ categories: [] }) },
  finalWeeks: { getHub: async () => ({ tasks: [] }) },
  accounts: {},
  ...overrides,
});

const tool = (deps, name) => [...overviewTools(deps), ...adminTools(deps)].find(item => item.name === name);
const call = (deps, name, args = {}, ctx = makeCtx()) => {
  const definition = tool(deps, name);
  return definition.handler(definition.input.parse(args), ctx);
};

describe('overview tools registry', () => {
  it('declares the expected names, toolsets and access', () => {
    const deps = makeDeps();
    assert.deepEqual(overviewTools(deps).map(item => item.name), [
      'wedding_get_overview', 'wedding_get_deadlines', 'wedding_get_attention_points', 'wedding_export_snapshot',
    ]);
    assert.ok(overviewTools(deps).every(item => item.toolset === 'overview' && item.mode === 'R'));
    assert.deepEqual(tool(deps, 'wedding_export_snapshot').access, ['admin_read']);
    assert.deepEqual(adminTools(deps).map(item => [item.name, item.toolset, item.access[0]]), [
      ['admin_list_accounts', 'admin', 'admin_read'], ['admin_list_profiles', 'admin', 'admin_read'],
    ]);
  });
});

describe('wedding_get_overview', () => {
  it('returns config and only the sections the token can view', async () => {
    const result = await call(makeDeps(), 'wedding_get_overview', {}, makeCtx(['dashboard', 'guests', 'budget']));
    assert.equal(result.config.place, 'Escayrac');
    assert.equal(result.config.days_remaining, 40);
    assert.equal(result.config.phase, 'preparation');
    assert.deepEqual(result.guests, { total: 10, confirmed: 6, pending: 3, declined: 1 });
    assert.deepEqual(result.budget.categories, [{ name: 'Traiteur', estimated: 1000, spent: 400 }]);
    assert.equal(result.budget.total_spent, 400);
    assert.equal(result.housing, undefined);
    assert.equal(result.vendors, undefined);
    assert.equal(result.final_weeks, undefined);
  });
});

describe('wedding_get_deadlines', () => {
  const deps = () => makeDeps({
    todos: {
      findAll: async () => [{ id: 'g', title: 'Mairie', tasks: [
        { id: 't1', label: 'Retard', done: false, assignee: 'marie', dueDate: dayOffset(-3) },
        { id: 't2', label: 'Bientôt', done: false, assignee: 'elle', dueDate: dayOffset(5) },
        { id: 't3', label: 'Fait', done: true, assignee: 'elle', dueDate: dayOffset(2) },
        { id: 't4', label: 'Loin', done: false, assignee: 'elle', dueDate: dayOffset(90) },
        { id: 't5', label: 'Sans date', done: false, assignee: 'elle', dueDate: '' },
      ] }],
    },
    vendors: {
      findAll: async () => [
        { id: 'v1', name: 'Traiteur', status: 'reserve', balanceDueDate: dayOffset(10), meetingDate: dayOffset(1) },
        { id: 'v2', name: 'DJ', status: 'solde-paye', balanceDueDate: dayOffset(-5), meetingDate: '' },
        { id: 'v3', name: 'Fleuriste', status: 'ecarte', balanceDueDate: dayOffset(3), meetingDate: '' },
        { id: 'v4', name: 'Photo', status: 'acompte-paye', balanceDueDate: dayOffset(-1), meetingDate: dayOffset(-2) },
      ],
    },
    budget: { find: async () => ({ categories: [{ id: 'c', name: 'Traiteur', items: [
      { id: 'i1', label: 'Acompte', amount: 300, date: dayOffset(7) },
      { id: 'i2', label: 'Passé', amount: 50, date: dayOffset(-7) },
    ] }] }) },
  });

  it('sorts upcoming and overdue items by date and flags overdue ones', async () => {
    const result = await call(deps(), 'wedding_get_deadlines', {});
    assert.deepEqual(result.deadlines.map(item => [item.kind, item.label, item.overdue]), [
      ['tache', 'Retard', true],
      ['solde_prestataire', 'Solde Photo', true],
      ['rendez_vous_prestataire', 'Rendez-vous Traiteur', false],
      ['tache', 'Bientôt', false],
      ['depense_budget', 'Acompte', false],
      ['solde_prestataire', 'Solde Traiteur', false],
    ]);
    assert.equal(result.overdue_count, 2);
  });

  it('honours within_days', async () => {
    const result = await call(deps(), 'wedding_get_deadlines', { within_days: 2 });
    assert.deepEqual(result.deadlines.map(item => item.label), ['Retard', 'Solde Photo', 'Rendez-vous Traiteur']);
    assert.throws(() => tool(deps(), 'wedding_get_deadlines').input.parse({ within_days: 0 }));
    assert.throws(() => tool(deps(), 'wedding_get_deadlines').input.parse({ within_days: 366 }));
  });
});

describe('wedding_get_attention_points', () => {
  const fullDeps = () => makeDeps({
    guests: { findAll: async () => [
      guest('anna', { rsvp: 'pending' }),
      guest('bob'),
      guest('carl', { needsHousing: true }),
    ] },
    housing: { calendar: async () => ({
      nights: ['2027-01-01', '2027-01-02'],
      houses: [{ id: 'h', name: 'Maison', rooms: [{ id: 'r1', name: 'Bleue', beds: 1, bedType: 'single' }] }],
      people: [
        { id: 'carl', firstName: 'carl', lastName: 'Dupont', rsvp: 'confirmed', needsHousing: true, arrivalDate: null, departureDate: null },
        { id: 'bob', firstName: 'bob', lastName: 'Dupont', rsvp: 'confirmed', needsHousing: false, arrivalDate: null, departureDate: null },
      ],
      assignments: [
        { guestId: 'carl', roomId: 'r1', night: '2027-01-01' },
        { guestId: 'bob', roomId: 'r1', night: '2027-01-01' },
      ],
    }) },
    seating: { findAll: async () => [
      { id: 't', name: 'Table 1', seats: 1, assignments: [{ guestId: 'bob', seat: 0 }, { guestId: 'x', seat: 1 }] },
    ] },
    vendors: { findAll: async () => [
      { id: 'v1', name: 'Traiteur', status: 'reserve', contractSigned: false, depositAmount: 200, depositPaid: false },
      { id: 'v2', name: 'DJ', status: 'a-contacter', contractSigned: false, depositAmount: 0, depositPaid: false },
    ] },
    todos: { findAll: async () => [{ id: 'g', title: 'G', tasks: [{ id: 't1', label: 'Retard', done: false, dueDate: dayOffset(-1) }] }] },
  });

  it('reports every alert family with counts', async () => {
    const result = await call(fullDeps(), 'wedding_get_attention_points');
    const byCode = Object.fromEntries(result.alerts.map(alert => [alert.code, alert]));
    assert.equal(byCode.rsvp_en_attente.count, 1);
    assert.deepEqual(byCode.confirmes_sans_table.sample, ['carl Dupont']);
    assert.deepEqual(byCode.sans_chambre.sample, [{ name: 'carl Dupont', nights_without_room: 1 }]);
    assert.equal(byCode.chambre_en_surcapacite.count, 1);
    assert.equal(byCode.table_en_surcapacite.count, 1);
    assert.deepEqual(byCode.contrat_non_signe.sample.map(item => item.name), ['Traiteur']);
    assert.equal(byCode.acompte_non_paye.count, 1);
    assert.equal(byCode.taches_en_retard.count, 1);
    assert.equal(result.alert_count, result.alerts.length);
  });

  it('skips families whose section the token cannot view, without reading them', async () => {
    const deps = fullDeps();
    let housingRead = false;
    deps.housing.calendar = async () => { housingRead = true; return {}; };
    const result = await call(deps, 'wedding_get_attention_points', {}, makeCtx(['dashboard', 'guests', 'todos']));
    assert.equal(housingRead, false);
    assert.deepEqual(result.alerts.map(alert => alert.code).sort(), ['rsvp_en_attente', 'taches_en_retard']);
  });
});

describe('wedding_export_snapshot', () => {
  it('never exposes invite tokens and states who has a link', async () => {
    const result = await call(makeDeps(), 'wedding_export_snapshot', { sections: ['guests', 'todos'] });
    assert.deepEqual(result.sections, ['guests', 'todos']);
    assert.ok(!JSON.stringify(result).includes('SECRET-TOKEN'));
    assert.ok(!JSON.stringify(result).includes('inviteToken'));
    assert.equal(result.data.guests[0].hasInviteLink, true);
  });

  it('defaults to the sections the token can view and refuses explicit forbidden ones', async () => {
    const ctx = makeCtx(['guests', 'todos']);
    const result = await call(makeDeps(), 'wedding_export_snapshot', {}, ctx);
    assert.deepEqual(result.sections, ['guests', 'todos']);
    assert.deepEqual(result.skipped_sections, ['housing', 'civil', 'seating', 'budget', 'vendors', 'final_weeks']);
    await assert.rejects(call(makeDeps(), 'wedding_export_snapshot', { sections: ['budget'] }, ctx), McpToolError);
  });

  it('refuses exports above 5 MB', async () => {
    const deps = makeDeps({ todos: { findAll: async () => [{ id: 'g', title: 'x'.repeat(5 * 1024 * 1024 + 10), tasks: [] }] } });
    await assert.rejects(call(deps, 'wedding_export_snapshot', { sections: ['todos'] }), /5 Mo/);
  });
});

describe('admin tools', () => {
  const accountsDeps = () => makeDeps({
    accounts: {
      listAccounts: async () => [
        { id: 'a1', guestId: 'g1', email: 'a@x.fr', status: 'active', hasPassword: true, invitationSentAt: new Date('2027-01-01T10:00:00Z'), invitationExpiresAt: null, profileKey: 'organizer', isOrganizer: true, lastLoginAt: null, name: 'Anna', passwordHash: 'HASH', invitationTokenHash: 'TOKHASH', sessions: [{ id: 's' }] },
        { id: 'a2', guestId: null, email: 'b@x.fr', status: 'pending', hasPassword: false, invitationSentAt: null, invitationExpiresAt: null, profileKey: 'other', isOrganizer: false, lastLoginAt: null, name: 'Bob' },
      ],
      listProfiles: async () => [
        { key: 'organizer', name: 'Organisateur', updatedAt: new Date(), permissions: [{ id: 'p', profileKey: 'organizer', section: 'guests', canView: true, canEdit: true }] },
      ],
    },
  });

  it('whitelists account fields and filters by status', async () => {
    const all = await call(accountsDeps(), 'admin_list_accounts', {});
    const json = JSON.stringify(all);
    for (const forbidden of ['HASH', 'passwordHash', 'invitationTokenHash', 'sessions', 'TOKHASH']) assert.ok(!json.includes(forbidden), forbidden);
    assert.equal(all.total, 2);
    assert.equal(all.accounts[0].has_password, true);
    assert.equal(all.accounts[0].invitation_sent_at, '2027-01-01T10:00:00.000Z');
    const pending = await call(accountsDeps(), 'admin_list_accounts', { status: 'pending' });
    assert.deepEqual(pending.accounts.map(account => account.id), ['a2']);
    assert.throws(() => tool(accountsDeps(), 'admin_list_accounts').input.parse({ status: 'weird' }));
  });

  it('lists profiles with one permission row per section', async () => {
    const result = await call(accountsDeps(), 'admin_list_profiles');
    const [profile] = result.profiles;
    assert.equal(profile.key, 'organizer');
    assert.deepEqual(profile.permissions.find(item => item.section === 'guests'), { section: 'guests', can_view: true, can_edit: true });
    assert.deepEqual(profile.permissions.find(item => item.section === 'budget'), { section: 'budget', can_view: false, can_edit: false });
    assert.equal(profile.permissions.length, 9);
  });
});
