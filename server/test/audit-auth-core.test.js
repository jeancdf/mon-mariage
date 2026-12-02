const assert = require('node:assert/strict');
const { describe, it } = require('node:test');

const { AccountsService } = require('../dist/auth/accounts.service.js');
const { AuthController } = require('../dist/auth/auth.controller.js');
const { PasswordService } = require('../dist/auth/password.service.js');
const { EventConfigService } = require('../dist/event-config/event-config.service.js');
const { PlannerService } = require('../dist/planner/planner.service.js');
const { DashboardService } = require('../dist/dashboard/dashboard.service.js');
const { DatabaseErrorFilter } = require('../dist/database-error.filter.js');
const { QueryFailedError } = require('typeorm');

const config = values => ({
  get(key, fallback) {
    return Object.prototype.hasOwnProperty.call(values, key) ? values[key] : fallback;
  },
});

const emptyRepository = () => ({
  create: value => ({ ...value }),
  save: async value => value,
  findOne: async () => null,
  find: async () => [],
  count: async () => 0,
  update: async () => undefined,
  upsert: async () => undefined,
  delete: async () => undefined,
  remove: async value => value,
});

const makeAccountsService = ({
  accounts = emptyRepository(),
  sessions = emptyRepository(),
  profiles = emptyRepository(),
  permissions = emptyRepository(),
  guests = emptyRepository(),
  passwords = new PasswordService(),
  cfg = config({ SESSION_SECRET: 's'.repeat(32) }),
  mailer = { sendAccountInvitation: async () => undefined },
} = {}) => new AccountsService(accounts, sessions, profiles, permissions, guests, passwords, cfg, mailer);

describe('C1: guest email collision and organizer account protection', () => {
  it('does not hijack another guest account when syncing an "other" role guest with matching email', async () => {
    const existingAccount = {
      id: 'acc-1',
      guestId: 'guest-parent',
      email: 'parent@example.com',
      profileKey: 'parent',
      isOrganizer: false,
      status: 'active',
    };
    const saves = [];
    const accounts = {
      ...emptyRepository(),
      findOne: async ({ where }) => {
        if (where.guestId === 'guest-other') return null;
        if (where.email === 'parent@example.com') return existingAccount;
        return null;
      },
      save: async value => { saves.push(value); return value; },
    };
    const service = makeAccountsService({ accounts });

    await service.syncGuestAccount({
      id: 'guest-other',
      email: 'parent@example.com',
      organizationRole: 'other',
    });

    assert.equal(saves.length, 0);
    assert.equal(existingAccount.guestId, 'guest-parent');
    assert.equal(existingAccount.profileKey, 'parent');
  });

  it('never overwrites organizer email or profileKey in syncGuestAccount or enableGuestAccount', async () => {
    const organizerAccount = {
      id: 'org-1',
      guestId: 'guest-org',
      email: 'organizer@example.com',
      profileKey: 'organizer',
      isOrganizer: true,
      status: 'active',
      passwordHash: 'scrypt:abc:def',
    };
    const saves = [];
    const accounts = {
      ...emptyRepository(),
      findOne: async ({ where }) => (where?.guestId === 'guest-org' ? organizerAccount : null),
      createQueryBuilder: () => {
        const qb = { addSelect: () => qb, where: () => qb, getOne: async () => organizerAccount };
        return qb;
      },
      save: async value => { saves.push({ ...value }); return value; },
    };
    const guests = {
      ...emptyRepository(),
      findOne: async () => ({
        id: 'guest-org',
        firstName: 'Jean',
        lastName: 'Dupont',
        email: 'guest-alias@example.com',
        organizationRole: 'witness',
      }),
    };
    const service = makeAccountsService({ accounts, guests });

    await service.syncGuestAccount({
      id: 'guest-org',
      email: 'guest-alias@example.com',
      organizationRole: 'witness',
    });
    assert.equal(saves.length, 0);
    assert.equal(organizerAccount.email, 'organizer@example.com');
    assert.equal(organizerAccount.profileKey, 'organizer');

    await service.enableGuestAccount('guest-org');
    assert.equal(organizerAccount.email, 'organizer@example.com');
    assert.equal(organizerAccount.profileKey, 'organizer');
  });

  it('rejects new eligible guest reusing an organizer email (with guestId null)', async () => {
    const accounts = {
      ...emptyRepository(),
      findOne: async ({ where }) => (where?.email === 'org@example.com'
        ? { id: 'org-1', guestId: null, email: 'org@example.com', isOrganizer: true }
        : null),
    };
    const service = makeAccountsService({ accounts });

    await assert.rejects(
      () => service.assertGuestAccountEmail('org@example.com', undefined, 'parent'),
      error => error.status === 409,
    );
  });
});

describe('M1 & Mineur #4: password bounds, timing safety, rate limiting, and login CSRF', () => {
  it('rejects oversized or empty passwords immediately and handles null storedHash safely', async () => {
    const passwords = new PasswordService();
    assert.equal(await passwords.verify('x'.repeat(257), 'scrypt:aa:bb'), false);
    assert.equal(await passwords.verify('', 'scrypt:aa:bb'), false);
    assert.equal(await passwords.verify(null, 'scrypt:aa:bb'), false);
    assert.equal(await passwords.verify('valid-password-123', null), false);
  });

  it('rejects non-JSON login requests when Content-Type header is present', async () => {
    const controller = new AuthController(makeAccountsService());
    const res = { cookie: () => undefined, clearCookie: () => undefined };

    await assert.rejects(
      () => controller.login(
        { email: 'a@b.com', password: 'secret' },
        { headers: { 'content-type': 'application/x-www-form-urlencoded' }, ip: '1.2.3.4' },
        res,
      ),
      error => error.status === 415,
    );

    await assert.rejects(
      () => controller.login(
        { email: 'a@b.com', password: 'secret' },
        { headers: { 'content-type': 'text/plain; charset=utf-8' }, ip: '1.2.3.4' },
        res,
      ),
      error => error.status === 415,
    );
  });

  it('rate-limits login by IP and normalized email and sets Retry-After', async () => {
    const mockAccounts = {
      login: async () => { throw new Error('bad credentials'); },
    };
    const controller = new AuthController(mockAccounts);
    const headersSet = {};
    const res = {
      cookie: () => undefined,
      clearCookie: () => undefined,
      setHeader: (name, value) => { headersSet[name] = value; },
    };

    // 10 requests for the same email from different IPs -> 11th triggers 429
    for (let i = 0; i < 10; i++) {
      await assert.rejects(() => controller.login(
        { email: 'Alice@Example.com', password: 'wrong' },
        { headers: { 'content-type': 'application/json' }, ip: `10.0.0.${i}` },
        res,
      ));
    }
    await assert.rejects(
      () => controller.login(
        { email: '  alice@example.com ', password: 'wrong' },
        { headers: { 'content-type': 'application/json' }, ip: '10.0.0.99' },
        res,
      ),
      error => error.status === 429,
    );
    assert.ok(Number(headersSet['Retry-After']) >= 1);

    // Fresh controller: 15 requests from same IP with distinct emails -> 16th triggers 429
    const controllerByIp = new AuthController(mockAccounts);
    for (let i = 0; i < 15; i++) {
      await assert.rejects(() => controllerByIp.login(
        { email: `user${i}@example.com`, password: 'wrong' },
        { headers: {}, ip: '192.168.1.5' },
        res,
      ));
    }
    await assert.rejects(
      () => controllerByIp.login(
        { email: 'user99@example.com', password: 'wrong' },
        { headers: {}, ip: '192.168.1.5' },
        res,
      ),
      error => error.status === 429,
    );
  });

  it('rate-limits invitation verification by IP', async () => {
    const controller = new AuthController({
      verifyInvitation: async () => ({ valid: true }),
    });
    const res = { cookie: () => undefined, clearCookie: () => undefined, setHeader: () => undefined };
    for (let i = 0; i < 20; i++) {
      await controller.verifyInvitation({ token: 'tok' }, { headers: {}, ip: '127.0.0.1' }, res);
    }
    assert.throws(
      () => controller.verifyInvitation({ token: 'tok' }, { headers: {}, ip: '127.0.0.1' }, res),
      error => error.status === 429,
    );
  });
});

describe('M7, M8, M9, Mineurs #1, #2, #5: accounts lifecycle hardening', () => {
  it('M7: seedProfiles does not overwrite customized profile names', async () => {
    const savedProfiles = [];
    const customParent = { key: 'parent', name: 'Famille proche' };
    const profiles = {
      ...emptyRepository(),
      findOne: async ({ where }) => (where.key === 'parent' ? customParent : null),
      save: async value => { savedProfiles.push(value); return value; },
    };
    const permissions = {
      ...emptyRepository(),
      findOne: async () => ({ profileKey: 'any', section: 'dashboard', canView: true, canEdit: false }),
    };
    const service = makeAccountsService({
      profiles,
      permissions,
      accounts: { ...emptyRepository(), findOne: async () => ({ id: 'org', isOrganizer: true }) },
      cfg: config({ NODE_ENV: 'test', SESSION_SECRET: 's'.repeat(32) }),
    });

    await service.onModuleInit();
    assert.equal(savedProfiles.some(p => p.key === 'parent'), false);
    assert.equal(customParent.name, 'Famille proche');
    assert.equal(savedProfiles.length, 5);
  });

  it('M8: acceptInvitation clears invitationSentAt alongside token and expiry', async () => {
    let updatedPayload = null;
    const accounts = {
      ...emptyRepository(),
      createQueryBuilder: () => {
        const qb = {
          update: () => qb,
          set: values => { updatedPayload = values; return qb; },
          where: () => qb,
          andWhere: () => qb,
          returning: () => qb,
          execute: async () => ({ affected: 1, raw: [{ id: 'acc-1' }] }),
        };
        return qb;
      },
    };
    const service = makeAccountsService({ accounts });
    await service.acceptInvitation('A'.repeat(43), 'mot-de-passe-super-solide');

    assert.equal(updatedPayload.invitationTokenHash, null);
    assert.equal(updatedPayload.invitationSentAt, null);
    assert.equal(updatedPayload.invitationExpiresAt, null);
    assert.equal(updatedPayload.status, 'active');
  });

  it('M9: enableGuestAccount rejects disabled accounts and rolls back newly created pending account on SMTP failure', async () => {
    const disabledAccount = { id: 'acc-dis', guestId: 'guest-dis', status: 'disabled', isOrganizer: false };
    const accountsForDisabled = {
      ...emptyRepository(),
      createQueryBuilder: () => {
        const qb = { addSelect: () => qb, where: () => qb, getOne: async () => disabledAccount };
        return qb;
      },
    };
    const guests = {
      ...emptyRepository(),
      findOne: async ({ where }) => ({
        id: where.id, firstName: 'Paul', lastName: 'Martin', email: 'paul@example.com', organizationRole: 'parent',
      }),
    };
    const serviceDisabled = makeAccountsService({ accounts: accountsForDisabled, guests });
    await assert.rejects(
      () => serviceDisabled.enableGuestAccount('guest-dis'),
      error => error.status === 400,
    );

    const deletedIds = [];
    const accountsForNew = {
      ...emptyRepository(),
      createQueryBuilder: () => {
        const qb = { addSelect: () => qb, where: () => qb, getOne: async () => null };
        return qb;
      },
      save: async value => ({ id: 'acc-new', ...value }),
      delete: async where => { deletedIds.push(where.id); },
    };
    const failingMailer = {
      sendAccountInvitation: async () => { throw new Error('SMTP down'); },
    };
    const serviceFailing = makeAccountsService({ accounts: accountsForNew, guests, mailer: failingMailer });
    await assert.rejects(() => serviceFailing.enableGuestAccount('guest-new'), /SMTP down/);
    assert.deepEqual(deletedIds, ['acc-new']);
  });

  it('M9: inviteAccount restores previous invitation metadata when SMTP fails', async () => {
    const oldDate = new Date('2026-01-01T00:00:00.000Z');
    const account = {
      id: 'acc-1',
      guestId: null,
      email: 'guest@example.com',
      status: 'pending',
      invitationTokenHash: 'old-hash',
      invitationSentAt: oldDate,
      invitationExpiresAt: oldDate,
    };
    const accounts = {
      ...emptyRepository(),
      createQueryBuilder: () => {
        const qb = { addSelect: () => qb, where: () => qb, getOne: async () => account };
        return qb;
      },
      save: async value => value,
    };
    const failingMailer = {
      sendAccountInvitation: async () => { throw new Error('SMTP unavailable'); },
    };
    const service = makeAccountsService({ accounts, mailer: failingMailer });
    await assert.rejects(() => service.inviteAccount('acc-1'), /SMTP unavailable/);

    assert.equal(account.invitationTokenHash, 'old-hash');
    assert.equal(account.invitationSentAt, oldDate);
    assert.equal(account.invitationExpiresAt, oldDate);
  });

  it('Mineur #1: resolveSession ignores malformed URI encoding in cookies without throwing', async () => {
    const service = makeAccountsService();
    const resolved = await service.resolveSession('mm_session=%E0%A4%A');
    assert.equal(resolved, null);
  });

  it('Mineur #2: changePassword clears any pending invitation token fields', async () => {
    const passwords = new PasswordService();
    const hash = await passwords.hash('ancien-mot-de-passe');
    const account = {
      id: 'acc-1',
      passwordHash: hash,
      invitationTokenHash: 'stale-hash',
      invitationSentAt: new Date(),
      invitationExpiresAt: new Date(),
    };
    const accounts = {
      ...emptyRepository(),
      createQueryBuilder: () => {
        const qb = { addSelect: () => qb, where: () => qb, getOne: async () => account };
        return qb;
      },
      save: async value => value,
    };
    const service = makeAccountsService({ accounts, passwords });
    await service.changePassword('acc-1', 'ancien-mot-de-passe', 'nouveau-mot-de-passe');

    assert.equal(account.invitationTokenHash, null);
    assert.equal(account.invitationSentAt, null);
    assert.equal(account.invitationExpiresAt, null);
  });

  it('Mineur #5: reconcileGuestAccounts deletes unactivated pending accounts and disables activated ones', async () => {
    const pendingOrphan = { id: 'acc-pending', guestId: 'removed-1', status: 'pending', passwordHash: null, isOrganizer: false };
    const activeOrphan = { id: 'acc-active', guestId: 'removed-2', status: 'active', passwordHash: 'scrypt:a:b', isOrganizer: false };
    const deleted = [];
    const saved = [];
    const accounts = {
      ...emptyRepository(),
      createQueryBuilder: () => {
        const qb = {
          addSelect: () => qb,
          where: () => qb,
          getMany: async () => [pendingOrphan, activeOrphan],
        };
        return qb;
      },
      delete: async where => { deleted.push(where.id); },
      save: async value => { saved.push({ ...value }); return value; },
    };
    const service = makeAccountsService({ accounts });
    await service.reconcileGuestAccounts([]);

    assert.deepEqual(deleted, ['acc-pending']);
    assert.equal(saved.length, 1);
    assert.equal(saved[0].id, 'acc-active');
    assert.equal(saved[0].status, 'disabled');
  });
});

describe('Mineurs #6, #10 & #21: planner vendors, timezone daysRemaining, dashboard seatedConfirmed', () => {
  it('Mineur #6: PlannerService preserves vendors and rejects invalid state payloads', async () => {
    let upserted = null;
    const repo = {
      ...emptyRepository(),
      upsert: async row => { upserted = row; },
    };
    const service = new PlannerService(repo);
    const vendors = [{ id: 'v1', name: 'Traiteur' }];

    const saved = await service.save({ guests: [], houses: [], tables: [], budget: { categories: [] }, todos: [], theme: 'blanc', vendors });
    assert.deepEqual(saved.vendors, vendors);
    assert.deepEqual(upserted.state.vendors, vendors);

    await assert.rejects(() => service.save(null), error => error.status === 400);
    await assert.rejects(() => service.save([]), error => error.status === 400);
  });

  it('Mineur #10: EventConfigService.getDaysRemaining uses configured Europe/Paris timezone', () => {
    const service = new EventConfigService(config({
      WEDDING_DATE: '2027-07-16',
      TIMEZONE: 'Europe/Paris',
    }));
    // 22:30 UTC on July 15 is 00:30 CEST on July 16 in Europe/Paris
    assert.equal(service.getDaysRemaining(new Date('2027-07-15T22:30:00.000Z')), 0);
    // 21:30 UTC on July 15 is 23:30 CEST on July 15 in Europe/Paris
    assert.equal(service.getDaysRemaining(new Date('2027-07-15T21:30:00.000Z')), 1);
  });

  it('#21: DashboardService computes seatedConfirmed from confirmed people and falls back when guests hidden', async () => {
    const guestsService = {
      findAll: async () => [
        {
          id: 'g1',
          firstName: 'Alice',
          lastName: 'Martin',
          category: 'amis',
          rsvp: 'confirmed',
          hasPlusOne: true,
          plusOneName: 'Bob',
          plusOneRsvp: 'pending',
          kids: [{ id: 'k1', name: 'Léo', rsvp: 'confirmed' }],
          needsHousing: false,
        },
        {
          id: 'g2',
          firstName: 'Claire',
          lastName: 'Durand',
          category: 'amis',
          rsvp: 'declined',
          hasPlusOne: false,
          plusOneName: '',
          kids: [],
          needsHousing: false,
        },
      ],
    };
    const seatingService = {
      findAll: async () => [
        {
          id: 't1',
          seats: 8,
          assignments: [
            { guestId: 'g1' },
            { guestId: 'g1__plus_one' },
            { guestId: 'k1' },
            { guestId: 'g2' },
          ],
        },
      ],
    };
    const dashboard = new DashboardService(
      guestsService,
      { findAll: async () => [] },
      seatingService,
      { find: async () => ({ categories: [] }) },
      { findAll: async () => [] },
      { findAll: async () => [] },
      new EventConfigService(config({ WEDDING_DATE: '2027-07-16', TIMEZONE: 'Europe/Paris' })),
      { getDashboardSummary: async () => ({}) },
    );

    const organizerSummary = await dashboard.getSummary({ isOrganizer: true, profile: { permissions: [] } });
    assert.equal(organizerSummary.seating.seated, 4);
    assert.equal(organizerSummary.seating.seatedConfirmed, 2);

    const seatingOnlySummary = await dashboard.getSummary({
      isOrganizer: false,
      profile: {
        permissions: [
          { section: 'dashboard', canView: true },
          { section: 'seating', canView: true },
          { section: 'guests', canView: false },
        ],
      },
    });
    assert.equal(seatingOnlySummary.seating.seated, 4);
    assert.equal(seatingOnlySummary.seating.seatedConfirmed, 4);
  });
});

describe('M22: DatabaseErrorFilter', () => {
  it('maps Postgres syntax/range/date QueryFailedError codes to 400 and hides unknown errors as 500', () => {
    const filter = new DatabaseErrorFilter();
    const capture = code => {
      let statusCode = null;
      let body = null;
      const host = {
        switchToHttp: () => ({
          getResponse: () => ({
            status: s => {
              statusCode = s;
              return { json: b => { body = b; } };
            },
          }),
        }),
      };
      const err = new QueryFailedError('SELECT 1', [], Object.assign(new Error('pg fail'), { code }));
      filter.catch(err, host);
      return { statusCode, body };
    };

    assert.equal(capture('22P02').statusCode, 400);
    assert.equal(capture('22003').statusCode, 400);
    assert.equal(capture('22007').statusCode, 400);
    assert.equal(capture('22008').statusCode, 400);
    assert.equal(capture('42000').statusCode, 500);
  });
});
