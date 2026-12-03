const assert = require('node:assert/strict');
const { describe, it } = require('node:test');
const { randomUUID } = require('node:crypto');
const { z } = require('zod');
const { QueryFailedError } = require('typeorm');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { InMemoryTransport } = require('@modelcontextprotocol/sdk/inMemory.js');

const { SlidingWindowLimiter } = require('../dist/mcp/mcp-rate-limiter.js');
const { McpRateLimitService } = require('../dist/mcp/mcp-rate-limit.service.js');
const { McpTokenGuard } = require('../dist/mcp/mcp-token.guard.js');
const { generateToken } = require('../dist/mcp/mcp-crypto.js');
const { McpToolRunner } = require('../dist/mcp/mcp-tool-runner.js');
const { redactString } = require('../dist/mcp/mcp-redact.js');
const { McpAuditService } = require('../dist/mcp/mcp-audit.service.js');
const { McpIdempotencyService } = require('../dist/mcp/mcp-idempotency.service.js');
const { McpConfigService } = require('../dist/mcp/mcp.config.js');
const { McpTokensService } = require('../dist/mcp/mcp-tokens.service.js');
const { McpServerFactory } = require('../dist/mcp/mcp-server.factory.js');
const { parseScopeSpec, hasScope } = require('../dist/mcp/mcp-scopes.js');
const { McpToolError, parseParisDateTime } = require('../dist/mcp/tools/tool-helpers.js');
const { civilTools } = require('../dist/mcp/tools/civil.tools.js');
const { overviewTools } = require('../dist/mcp/tools/overview.tools.js');
const { housingTools } = require('../dist/mcp/tools/housing.tools.js');
const { seatingTools } = require('../dist/mcp/tools/seating.tools.js');
const { vendorsTools } = require('../dist/mcp/tools/vendors.tools.js');
const { todosTools } = require('../dist/mcp/tools/todos.tools.js');
const { CivilService } = require('../dist/civil/civil.service.js');
const { CivilVenueEntity } = require('../dist/civil/civil-venue.entity.js');
const { CivilRoomEntity } = require('../dist/civil/civil-room.entity.js');
const { CivilStayEntity } = require('../dist/civil/civil-stay.entity.js');
const { GuestEntity } = require('../dist/guests/guest.entity.js');

const PEPPER = 'test-pepper-0123456789abcdef0123456789';
const GOOD = generateToken();

const makeGuardEnv = () => {
  const audit = [];
  const verifyCalls = [];
  const limits = new McpRateLimitService();
  const guard = new McpTokenGuard(
    { enabled: true },
    {
      verify: async raw => {
        verifyCalls.push(raw);
        return raw === GOOD
          ? { token: { id: 'tok1', label: 'x', scopes: {}, expiresAt: null, accountId: 'a1' }, account: { id: 'a1' } }
          : null;
      },
    },
    { record: async entry => { audit.push(entry); } },
    limits,
  );
  const run = async ({ authorization, ip = '10.0.0.1', body = { method: 'tools/call', params: { name: 'guests_list' } } } = {}) => {
    const headers = {};
    const request = { headers: authorization ? { authorization } : {}, ip, body };
    const response = { setHeader: (name, value) => { headers[name] = value; } };
    const context = { switchToHttp: () => ({ getRequest: () => request, getResponse: () => response }) };
    try {
      return { ok: await guard.canActivate(context), headers, request };
    } catch (error) {
      return { error, headers, request };
    }
  };
  return { guard, audit, verifyCalls, limits, run };
};

describe('C2 & M24: batch cost and peek-before-hit rate limiting', () => {
  it('supports cost > 1 in SlidingWindowLimiter hit and peek without NaN on empty recent', () => {
    const limiter = new SlidingWindowLimiter(10, 60_000, () => 1_000);
    assert.deepEqual(limiter.peek('k', 11), { allowed: false, retryAfterSeconds: 60, remaining: 0 });
    assert.deepEqual(limiter.hit('k', 4), { allowed: true, retryAfterSeconds: 0, remaining: 6 });
    assert.deepEqual(limiter.peek('k', 7), { allowed: false, retryAfterSeconds: 60, remaining: 0 });
    assert.deepEqual(limiter.hit('k', 0), { allowed: true, retryAfterSeconds: 0, remaining: 5 });
    assert.deepEqual(limiter.hit('k', 5), { allowed: true, retryAfterSeconds: 0, remaining: 0 });
  });

  it('charges JSON-RPC batch length against token quotas in McpTokenGuard', async () => {
    const { limits, run } = makeGuardEnv();
    const batch20 = Array.from({ length: 20 }, (_, i) => ({ jsonrpc: '2.0', id: i, method: 'tools/call', params: { name: 'guests_list' } }));
    const res = await run({ authorization: `Bearer ${GOOD}`, body: batch20 });
    assert.equal(res.ok, true);
    assert.equal(limits.perToken.peek('tok1').remaining, 40);
    assert.equal(limits.burst.peek('tok1').remaining, 0);

    const fresh = makeGuardEnv();
    const batch21 = Array.from({ length: 21 }, (_, i) => ({ jsonrpc: '2.0', id: i, method: 'tools/call', params: { name: 'guests_list' } }));
    const denied = await fresh.run({ authorization: `Bearer ${GOOD}`, body: batch21 });
    assert.equal(denied.error.getStatus(), 429);
    assert.ok(Number(denied.headers['Retry-After']) > 0);
    assert.equal(fresh.limits.perToken.peek('tok1').remaining, 60);
  });

  it('M24: burst 429 rejection does not consume the 1-minute token quota', async () => {
    const { limits, run } = makeGuardEnv();
    for (let i = 0; i < 20; i += 1) {
      assert.equal((await run({ authorization: `Bearer ${GOOD}` })).ok, true);
    }
    assert.equal(limits.perToken.peek('tok1').remaining, 40);
    for (let i = 0; i < 5; i += 1) {
      const blocked = await run({ authorization: `Bearer ${GOOD}` });
      assert.equal(blocked.error.getStatus(), 429);
    }
    assert.equal(limits.perToken.peek('tok1').remaining, 40);
  });
});

describe('M23: auth failure isolation', () => {
  it('does not let an already-blocked IP exhaust the global failure bucket', async () => {
    const { run, verifyCalls } = makeGuardEnv();
    for (let i = 0; i < 10; i += 1) {
      assert.equal((await run({ ip: '10.0.0.1', authorization: 'Bearer garbage' })).error.getStatus(), 401);
    }
    assert.equal(verifyCalls.length, 0);
    for (let i = 0; i < 100; i += 1) {
      assert.equal((await run({ ip: '10.0.0.1' })).error.getStatus(), 429);
    }
    const otherIp = await run({ ip: '10.0.0.2' });
    assert.equal(otherIp.error.getStatus(), 401);
    const valid = await run({ ip: '10.0.0.1', authorization: `Bearer ${GOOD}` });
    assert.equal(valid.ok, true);
  });
});

describe('M25, M28, M22 & M29: tool runner, idempotency, redaction and audit', () => {
  const makeRunnerEnv = ({ releaseShouldFail = false, throwKind = 'tool', now = () => 1_000_000 } = {}) => {
    let calls = 0;
    const auditRows = [];
    const logged = [];
    const idem = new Map();
    const runner = new McpToolRunner({
      tools: [
        {
          name: 'test_delete', title: 'Del', description: 'Del', toolset: 'budget', mode: 'D',
          access: [{ section: 'budget', level: 'edit' }], input: z.object({ id: z.string() }),
          preview: async ({ id }) => ({ summary: `Delete ${id}`, impact: { id } }),
          handler: async ({ id }) => { calls += 1; return { deleted: id }; },
        },
        {
          name: 'test_write', title: 'Write', description: 'Write', toolset: 'budget', mode: 'W',
          access: [{ section: 'budget', level: 'edit' }], input: z.object({ x: z.string() }), idempotencyKey: true,
          handler: async () => {
            if (throwKind === 'tool') throw new McpToolError('Refusé');
            if (throwKind === 'pg') {
              throw new QueryFailedError('SELECT * FROM houses WHERE id = $1', ['not-a-uuid'], Object.assign(new Error('invalid input syntax for type uuid: "not-a-uuid"'), { code: '22P02' }));
            }
            if (throwKind === 'multiline') {
              const err = new Error('SQL error for jean@example.fr\nSECRET LINE 2\nSECRET LINE 3');
              err.stack = `Error: SQL error for jean@example.fr\nSECRET LINE 2\nSECRET LINE 3\n    at handler (test.ts:10:5)`;
              throw err;
            }
            return { ok: true };
          },
        },
      ],
      config: { toolsets: ['budget'], readOnly: false, pepper: PEPPER },
      audit: { record: async entry => { auditRows.push(entry); } },
      idempotency: {
        claim: async (tokenId, tool, key, argsHash) => {
          const id = `${tokenId}|${tool}|${key}`;
          if (!idem.has(id)) { idem.set(id, { argsHash, response: null }); return { state: 'claimed', id }; }
          return { state: 'conflict' };
        },
        complete: async (id, response) => { idem.get(id).response = response; },
        release: async id => {
          if (releaseShouldFail) throw new Error('release failed');
          idem.delete(id);
        },
      },
      logger: { error: message => logged.push(message) },
      now,
    });
    const ctx = () => ({
      token: { id: 'tok1', label: 't', scopes: parseScopeSpec('all'), expiresAt: null, accountId: 'a1' },
      account: { id: 'a1' }, ip: '1.2.3.4',
      can: (s, l) => hasScope(parseScopeSpec('all'), s, l),
      canAdminRead: () => true,
      quota: { remaining: 60, resetInSeconds: 60 },
      audit: { entityIds: [] },
    });
    return { runner, ctx, auditRows, logged, idem, getCalls: () => calls };
  };

  it('M25: consumes confirmation_token on first use and rejects replays', async () => {
    const env = makeRunnerEnv();
    const preview = JSON.parse((await env.runner.callTool(env.ctx(), 'test_delete', { id: '1' })).content[0].text);
    const first = await env.runner.callTool(env.ctx(), 'test_delete', { id: '1', confirmation_token: preview.confirmation_token });
    assert.equal(first.isError, undefined);
    assert.equal(env.getCalls(), 1);

    const replay = await env.runner.callTool(env.ctx(), 'test_delete', { id: '1', confirmation_token: preview.confirmation_token });
    assert.equal(replay.isError, true);
    assert.match(replay.content[0].text, /déjà utilisé/);
    assert.equal(env.getCalls(), 1);
    assert.equal(env.auditRows.at(-1).status, 'refused');
  });

  it('M28: idempotency.release failure does not skip audit recording', async () => {
    const env = makeRunnerEnv({ releaseShouldFail: true, throwKind: 'tool' });
    const res = await env.runner.callTool(env.ctx(), 'test_write', { x: 'a', idempotency_key: 'k-12345678' });
    assert.equal(res.isError, true);
    assert.equal(res.content[0].text, 'Refusé');
    assert.equal(env.logged.length, 1);
    assert.equal(env.auditRows.length, 1);
    assert.equal(env.auditRows[0].status, 'error');
  });

  it('M22: QueryFailedError 22P02 releases idempotency key and returns clean message', async () => {
    const env = makeRunnerEnv({ throwKind: 'pg' });
    const res = await env.runner.callTool(env.ctx(), 'test_write', { x: 'a', idempotency_key: 'k-pg-12345' });
    assert.equal(res.isError, true);
    assert.equal(res.content[0].text, 'Paramètre ou identifiant invalide.');
    assert.equal(env.idem.size, 0);
    assert.equal(env.logged.length, 0);
  });

  it('M29: masks embedded emails, strips multi-line error messages from stack, and redacts audit & guard array bodies', async () => {
    assert.equal(redactString('Contacter jean.dupont@example.fr svp'), 'Contacter j***@e***.fr svp');

    const env = makeRunnerEnv({ throwKind: 'multiline' });
    const res = await env.runner.callTool(env.ctx(), 'test_write', { x: 'a' });
    assert.equal(res.isError, true);
    assert.equal(env.logged.length, 1);
    assert.ok(!env.logged[0].includes('jean@example.fr'));
    assert.ok(env.logged[0].includes('j***@e***.fr'));
    assert.equal(env.logged[0].split('SECRET LINE 2').length - 1, 1);

    const inserted = [];
    const audit = new McpAuditService({ insert: async row => { inserted.push(row); } }, {}, { enabled: false });
    await audit.record({
      tokenId: null,
      tool: 'jean@example.fr',
      args: {},
      status: 'error',
      error: 'Erreur pour marie@example.fr',
      durationMs: 1,
      ip: '1.1.1.1',
    });
    assert.equal(inserted[0].tool, 'j***@e***.fr');
    assert.equal(inserted[0].error, 'Erreur pour m***@e***.fr');

    const guardEnv = makeGuardEnv();
    const res401 = await guardEnv.run({ body: [{ method: 'tools/call', params: { name: 'secret@example.fr' } }] });
    assert.equal(res401.error.getStatus(), 401);
    assert.equal(guardEnv.audit[0].tool, 's***@e***.fr');
  });
});

describe('M27: idempotency claim race retry', () => {
  it('retries INSERT when ON CONFLICT yields 0 rows and findOneBy returns null', async () => {
    let queryCalls = 0;
    const repo = {
      query: async () => {
        queryCalls += 1;
        return queryCalls === 1 ? [] : [{ id: 'idem-2' }];
      },
      findOneBy: async () => null,
    };
    const svc = new McpIdempotencyService(repo);
    const claim = await svc.claim('tok1', 'tool', 'key-1', 'hash-1');
    assert.deepEqual(claim, { state: 'claimed', id: 'idem-2' });
    assert.equal(queryCalls, 2);
  });
});

describe('M26 & M22 & M30 & Mineurs #12-#18', () => {
  it('M26: civil_set_stay requires confirmation when a partial null clears the entire stay', async () => {
    let state = new Map();
    const rows = entity => { if (!state.has(entity)) state.set(entity, []); return state.get(entity); };
    const keyOf = entity => entity === CivilStayEntity ? 'personId' : 'id';
    const matches = (row, where = {}) => Object.entries(where).every(([k, v]) => row[k] === v);
    const manager = {
      query: async () => {},
      getRepository: entity => ({
        manager,
        create: input => structuredClone(input),
        find: async (opts = {}) => rows(entity).filter(r => matches(r, opts.where)).map(r => structuredClone(r)),
        findOne: async opts => structuredClone(rows(entity).find(r => matches(r, opts.where)) ?? null),
        count: async (opts = {}) => rows(entity).filter(r => matches(r, opts.where)).length,
        save: async input => {
          const key = keyOf(entity);
          const saved = { ...structuredClone(input), [key]: input[key] ?? randomUUID() };
          const idx = rows(entity).findIndex(r => r[key] === saved[key]);
          if (idx < 0) rows(entity).push(saved); else rows(entity)[idx] = saved;
          return structuredClone(saved);
        },
        delete: async cond => {
          const where = typeof cond === 'string' ? { [keyOf(entity)]: cond } : cond;
          state.set(entity, rows(entity).filter(r => !matches(r, where)));
          return { affected: 1 };
        },
      }),
      transaction: async work => work(manager),
    };
    rows(GuestEntity).push({ id: 'g1', firstName: 'A', lastName: 'B', hasPlusOne: false, kids: [], invitedCivil: true });
    rows(GuestEntity).push({ id: 'g2', firstName: 'C', lastName: 'D', hasPlusOne: false, kids: [], invitedCivil: true });
    const service = new CivilService(manager.getRepository(CivilVenueEntity));
    const { rooms } = await service.createRoom({ building: 'M', name: 'R', bedType: 'double', beds: 1 });
    const roomId = rooms[0].id;
    await service.saveStay('g1', { roomId });
    await service.saveStay('g2', { roomId, arrivalAt: '2027-06-12T15:00' });

    const runner = new McpToolRunner({
      tools: civilTools({ civil: service }),
      config: { toolsets: ['civil'], readOnly: false, pepper: PEPPER },
      audit: { record: async () => {} },
      idempotency: {},
    });
    const ctx = () => ({
      token: { id: 't1', label: 't', scopes: parseScopeSpec('all'), expiresAt: null, accountId: 'a1' },
      account: { id: 'a1' }, ip: '127.0.0.1',
      can: (s, l) => hasScope(parseScopeSpec('all'), s, l),
      canAdminRead: () => true,
      quota: { remaining: 60, resetInSeconds: 60 },
      audit: { entityIds: [] },
    });

    const partialClearAll = JSON.parse((await runner.callTool(ctx(), 'civil_set_stay', { person_id: 'g1', room_id: null })).content[0].text);
    assert.equal(partialClearAll.confirmation_required, true);
    assert.equal((await service.state()).stays.filter(s => s.personId === 'g1').length, 1);

    const confirmed = JSON.parse((await runner.callTool(ctx(), 'civil_set_stay', { person_id: 'g1', room_id: null, confirmation_token: partialClearAll.confirmation_token })).content[0].text);
    assert.equal(confirmed.stay, null);
    assert.equal((await service.state()).stays.filter(s => s.personId === 'g1').length, 0);

    const partialKeepArrival = JSON.parse((await runner.callTool(ctx(), 'civil_set_stay', { person_id: 'g2', room_id: null })).content[0].text);
    assert.equal(partialKeepArrival.confirmation_required, undefined);
    assert.equal(partialKeepArrival.stay.arrival_at, '2027-06-12T15:00');
  });

  it('M30: wedding_get_attention_points checks only weddingDate when stay dates are null', async () => {
    const tools = overviewTools({
      eventConfig: { getConfiguration: () => ({ timeZone: 'Europe/Paris' }) },
      guests: { findAll: async () => [] },
      housing: {
        calendar: async () => ({
          weddingDate: '2027-07-16',
          nights: ['2027-07-15', '2027-07-16', '2027-07-17'],
          houses: [{ id: 'h1', name: 'M', rooms: [{ id: 'r1', name: 'C', beds: 2, bedType: 'single' }] }],
          people: [{ id: 'p1', firstName: 'Ana', lastName: 'B', rsvp: 'confirmed', needsHousing: true, arrivalDate: null, departureDate: null }],
          assignments: [{ guestId: 'p1', roomId: 'r1', night: '2027-07-16' }],
        }),
      },
      seating: { findAll: async () => [] },
      vendors: { findAll: async () => [] },
      todos: { findAll: async () => [] },
    });
    const tool = tools.find(t => t.name === 'wedding_get_attention_points');
    const res = await tool.handler({}, { can: () => true });
    assert.equal(res.alerts.some(a => a.code === 'sans_chambre'), false);
  });

  it('M22: housing and seating tools reject unknown house_id/room_id/table_id before hitting service queries', async () => {
    let called = false;
    const hTools = Object.fromEntries(housingTools({
      housing: {
        findAll: async () => [{ id: 'h1', name: 'H1', rooms: [{ id: 'r1', name: 'R1', bedType: 'single', beds: 1 }] }],
        calendar: async () => ({
          weddingDate: '2027-07-16', startDate: '2027-07-15', endDate: '2027-07-18',
          nights: ['2027-07-15', '2027-07-16'],
          houses: [{ id: 'h1', name: 'H1', rooms: [{ id: 'r1', name: 'R1', bedType: 'single', beds: 1 }] }],
          people: [], assignments: [],
        }),
        createRoom: async () => { called = true; return []; },
        updateHouse: async () => { called = true; return []; },
        deleteHouse: async () => { called = true; return []; },
        assignGuest: async () => { called = true; return []; },
        bulkAssign: async () => { called = true; return { dryRun: false, results: [] }; },
      },
    }).map(t => [t.name, t]));
    const ctx = { audit: { entityIds: [] } };
    await assert.rejects(hTools.housing_update_house.handler({ house_id: 'bad-id', name: 'X' }, ctx), McpToolError);
    await assert.rejects(hTools.housing_delete_house.handler({ house_id: 'bad-id' }, ctx), McpToolError);
    await assert.rejects(hTools.housing_create_room.handler({ house_id: 'bad-id', name: 'X', bed_type: 'single', beds: 1 }, ctx), McpToolError);
    await assert.rejects(hTools.housing_assign_guest.handler({ person_id: 'p1', room_id: 'bad-room' }, ctx), McpToolError);
    await assert.rejects(hTools.housing_bulk_assign.handler({
      assignments: [{ person_id: 'p1', room_id: 'bad-room', from: '2027-07-15', until: '2027-07-16' }],
      dry_run: false,
    }, ctx), McpToolError);
    assert.equal(called, false);

    const sTools = Object.fromEntries(seatingTools({
      seating: {
        findAll: async () => [{ id: 't1', name: 'T1', seats: 4, x: 0, y: 0, rotation: 0, assignments: [] }],
        bulkAssignGuests: async () => { called = true; return { results: [] }; },
      },
      guests: { findAll: async () => [] },
    }).map(t => [t.name, t]));
    await assert.rejects(sTools.seating_bulk_assign.handler({
      assignments: [{ person_id: 'p1', table_id: 'bad-table' }],
      dry_run: false,
    }, ctx), McpToolError);
    assert.equal(called, false);
  });

  it('Mineur #12: validates real dates with offset and hour/minute bounds', () => {
    assert.throws(() => parseParisDateTime('2027-02-30T10:00:00Z'), McpToolError);
    assert.throws(() => parseParisDateTime('2027-07-10T25:00'), McpToolError);
    assert.throws(() => parseParisDateTime('2027-07-10T10:60Z'), McpToolError);
    const vCreate = vendorsTools({ vendors: {} }).find(t => t.name === 'vendors_create');
    assert.equal(vCreate.input.safeParse({ category: 'traiteur', name: 'X', meeting_date: '2027-07-10T24:00' }).success, false);
    assert.equal(vCreate.input.safeParse({ category: 'traiteur', name: 'X', meeting_date: '2027-07-10T12:60' }).success, false);
    assert.equal(vCreate.input.safeParse({ category: 'traiteur', name: 'X', meeting_date: '2027-07-10T23:59' }).success, true);
  });

  it('Mineur #13: vendors_record_deposit does not duplicate an existing deposit note line', async () => {
    const vendor = {
      id: 'v1', category: 'traiteur', name: 'Traiteur', contactName: '', phone: '', email: '',
      website: '', instagram: '', address: '', priceEstimate: 1000, priceFinal: 0,
      depositAmount: 0, depositPaid: false, balanceDueDate: '', status: 'reserve',
      meetingDate: '', contractSigned: false, contractUrl: '', rating: 0, notes: '', details: {},
    };
    const vTools = vendorsTools({
      vendors: {
        findAll: async () => [vendor],
        update: async (_id, next) => { Object.assign(vendor, next); return [vendor]; },
      },
    });
    const tool = vTools.find(t => t.name === 'vendors_record_deposit');
    await tool.handler({ vendor_id: 'v1', amount: 500, paid: true, date: '2027-01-10' }, { audit: { entityIds: [] } });
    await tool.handler({ vendor_id: 'v1', amount: 500, paid: true, date: '2027-01-10' }, { audit: { entityIds: [] } });
    assert.equal(vendor.notes, 'Acompte de 500 € payé le 2027-01-10.');
  });

  it('Mineur #14: todos_add_items rejects unknown fields inside items', () => {
    const addItems = todosTools({ todos: {} }).find(t => t.name === 'todos_add_items');
    assert.equal(addItems.input.safeParse({ items: [{ group_title: 'G', label: 'L', extra: 1 }] }).success, false);
  });

  it('Mineur #15: McpConfigService.validate rejects invalid MCP_BOOTSTRAP_TOKEN_SCOPES', () => {
    const cfg = new McpConfigService({
      get: key => ({ MCP_ENABLED: 'true', MCP_TOKEN_PEPPER: PEPPER, MCP_BOOTSTRAP_TOKEN_SCOPES: 'nope:view' }[key]),
    });
    assert.throws(() => cfg.onModuleInit(), /Portée MCP inconnue/);
  });

  it('Mineur #16: McpTokensService.verify does not touch lastUsedAt when account is disabled', async () => {
    let touched = 0;
    const svc = new McpTokensService(
      {
        createQueryBuilder: () => ({
          addSelect() { return this; },
          where() { return this; },
          getOne: async () => ({
            id: 't1', label: 'x', scopes: {}, expiresAt: new Date(Date.now() + 60_000),
            revokedAt: null, accountId: 'a1',
            tokenHash: require('../dist/mcp/mcp-crypto.js').hashToken(GOOD, PEPPER),
          }),
        }),
        update: async () => { touched += 1; },
      },
      { findOne: async () => ({ id: 'a1', status: 'disabled', isOrganizer: true }) },
      { bootstrapHash: '', pepper: PEPPER },
    );
    assert.equal(await svc.verify(GOOD), null);
    assert.equal(touched, 0);
  });

  it('Mineur #18: McpServerFactory reports perToken.remaining in mcp_whoami quota', async () => {
    const factory = new McpServerFactory(
      { toolsets: ['meta'], readOnly: false, pepper: PEPPER },
      { record: async () => {} },
      { find: async () => null, save: async () => undefined },
      new McpRateLimitService(),
      ...Array(11).fill({}),
    );
    const server = factory.create({
      token: { id: 'tok1', label: 'assistant', scopes: parseScopeSpec('guests:view'), expiresAt: null, accountId: 'a1' },
      account: { id: 'a1', displayName: 'Jean', email: 'jean@example.fr' },
      ip: '127.0.0.1',
    });
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'test-client', version: '1.0.0' });
    await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
    const result = await client.callTool({ name: 'mcp_whoami', arguments: {} });
    const body = JSON.parse(result.content[0].text);
    assert.deepEqual(body.quota, { remaining: 60, resetInSeconds: 60 });
    await client.close();
  });
});
