const assert = require('node:assert/strict');
const { describe, it } = require('node:test');

const { McpTokenGuard } = require('../dist/mcp/mcp-token.guard.js');
const { McpRateLimitService } = require('../dist/mcp/mcp-rate-limit.service.js');
const { generateToken } = require('../dist/mcp/mcp-crypto.js');

const GOOD = generateToken();

const makeGuard = ({ enabled = true } = {}) => {
  const audit = [];
  const guard = new McpTokenGuard(
    { enabled },
    {
      verify: async raw => (raw === GOOD
        ? { token: { id: 'tok1', label: 'x', scopes: {}, expiresAt: null, accountId: 'a1' }, account: { id: 'a1' } }
        : null),
    },
    { record: async entry => { audit.push(entry); } },
    new McpRateLimitService(),
  );
  return { guard, audit };
};

const run = async (guard, { authorization, ip = '10.0.0.1', body = { method: 'tools/call', params: { name: 'guests_list' } } } = {}) => {
  const headers = {};
  const request = { headers: authorization ? { authorization } : {}, ip, body };
  const response = { setHeader: (name, value) => { headers[name] = value; } };
  const context = { switchToHttp: () => ({ getRequest: () => request, getResponse: () => response }) };
  try {
    return { ok: await guard.canActivate(context), request, headers };
  } catch (error) {
    return { error, headers, request };
  }
};

describe('mcp token guard', () => {
  it('answers 404 when MCP is disabled', async () => {
    const { guard } = makeGuard({ enabled: false });
    const result = await run(guard, { authorization: `Bearer ${GOOD}` });
    assert.equal(result.error.getStatus(), 404);
  });

  it('answers 401 without or with an invalid token, with the same message and an audit row', async () => {
    const { guard, audit } = makeGuard();
    const missing = await run(guard);
    const invalid = await run(guard, { authorization: 'Bearer mmcp_wrong' });
    for (const result of [missing, invalid]) {
      assert.equal(result.error.getStatus(), 401);
      assert.equal(result.error.message, 'Jeton MCP invalide ou expiré.');
      assert.equal(result.headers['WWW-Authenticate'], 'Bearer');
    }
    assert.equal(audit.length, 2);
    assert.equal(audit[0].tokenId, null);
    assert.equal(audit[0].tool, 'guests_list');
    assert.equal(audit[0].status, 'refused');
    assert.equal(audit[0].error, '401');
    await run(guard, { body: { method: 'initialize' } });
    assert.equal(audit[2].tool, 'initialize');
  });

  it('answers 429 with Retry-After on the 11th failure from one IP, but never blocks a valid token', async () => {
    const { guard, audit } = makeGuard();
    for (let i = 0; i < 10; i += 1) assert.equal((await run(guard)).error.getStatus(), 401);
    const blocked = await run(guard);
    assert.equal(blocked.error.getStatus(), 429);
    assert.ok(Number(blocked.headers['Retry-After']) > 0);
    assert.equal(audit.length, 10);
    const valid = await run(guard, { authorization: `Bearer ${GOOD}` });
    assert.equal(valid.ok, true);
  });

  it('applies the global failure limit across IPs', async () => {
    const { guard } = makeGuard();
    for (let i = 0; i < 60; i += 1) assert.equal((await run(guard, { ip: `10.0.${Math.floor(i / 5)}.${i}` })).error.getStatus(), 401);
    const blocked = await run(guard, { ip: '192.168.1.1' });
    assert.equal(blocked.error.getStatus(), 429);
  });

  it('lets a valid token through and attaches request.mcp', async () => {
    const { guard } = makeGuard();
    const result = await run(guard, { authorization: `Bearer ${GOOD}` });
    assert.equal(result.ok, true);
    assert.equal(result.request.mcp.token.id, 'tok1');
    assert.equal(result.request.mcp.account.id, 'a1');
    assert.equal(result.request.mcp.ip, '10.0.0.1');
  });

  it('answers 429 once a token exceeds its burst quota', async () => {
    const { guard } = makeGuard();
    for (let i = 0; i < 20; i += 1) assert.equal((await run(guard, { authorization: `Bearer ${GOOD}` })).ok, true);
    const blocked = await run(guard, { authorization: `Bearer ${GOOD}` });
    assert.equal(blocked.error.getStatus(), 429);
    assert.equal(blocked.error.message, 'Trop de requêtes. Réessayez plus tard.');
    assert.ok(Number(blocked.headers['Retry-After']) > 0);
  });
});
