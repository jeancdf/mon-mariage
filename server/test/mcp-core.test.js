const assert = require('node:assert/strict');
const { describe, it } = require('node:test');

const { parseScopeSpec, hasScope } = require('../dist/mcp/mcp-scopes.js');
const crypto = require('../dist/mcp/mcp-crypto.js');
const { redact, truncateJson } = require('../dist/mcp/mcp-redact.js');
const { SlidingWindowLimiter } = require('../dist/mcp/mcp-rate-limiter.js');
const { McpConfigService } = require('../dist/mcp/mcp.config.js');
const { parseParisDateTime, paginate } = require('../dist/mcp/tools/tool-helpers.js');

const PEPPER = 'test-pepper-0123456789abcdef0123456789';

describe('mcp scopes', () => {
  it('expands all and read-only', () => {
    const all = parseScopeSpec('all');
    assert.equal(all.guests, 'edit');
    assert.equal(all.admin_read, true);
    const readOnly = parseScopeSpec('read-only');
    assert.equal(readOnly.budget, 'view');
    assert.equal(readOnly.admin_read, true);
  });

  it('parses a list and applies edit includes view', () => {
    const scopes = parseScopeSpec('guests:edit,budget:view');
    assert.equal(hasScope(scopes, 'guests', 'view'), true);
    assert.equal(hasScope(scopes, 'guests', 'edit'), true);
    assert.equal(hasScope(scopes, 'budget', 'view'), true);
    assert.equal(hasScope(scopes, 'budget', 'edit'), false);
    assert.equal(hasScope(scopes, 'todos', 'view'), false);
    assert.equal(scopes.admin_read, undefined);
    assert.equal(parseScopeSpec('admin_read').admin_read, true);
  });

  it('rejects unknown sections and levels', () => {
    assert.throws(() => parseScopeSpec('nope:view'));
    assert.throws(() => parseScopeSpec('guests:write'));
    assert.throws(() => parseScopeSpec(''));
  });
});

describe('mcp crypto', () => {
  it('generates well-formed tokens and hashes them with the pepper', () => {
    const token = crypto.generateToken();
    assert.match(token, /^mmcp_[A-Za-z0-9_-]{43}$/);
    const hash = crypto.hashToken(token, PEPPER);
    assert.match(hash, /^[0-9a-f]{64}$/);
    assert.notEqual(hash, crypto.hashToken(token, `${PEPPER}x`));
    assert.notEqual(token, crypto.generateToken());
  });

  it('compares hashes in constant time and rejects bad lengths', () => {
    const a = crypto.sha256Hex('a');
    assert.equal(crypto.safeEqualHex(a, crypto.sha256Hex('a')), true);
    assert.equal(crypto.safeEqualHex(a, crypto.sha256Hex('b')), false);
    assert.equal(crypto.safeEqualHex(a, a.slice(2)), false);
    assert.equal(crypto.safeEqualHex('', ''), false);
  });

  it('hashes args canonically without confirmation_token and idempotency_key', () => {
    const one = crypto.canonicalArgsHash({ b: 1, a: { y: 2, x: [1, { d: 1, c: 2 }] }, confirmation_token: 'x', idempotency_key: 'k' });
    const two = crypto.canonicalArgsHash({ a: { x: [1, { c: 2, d: 1 }], y: 2 }, b: 1 });
    assert.equal(one, two);
    assert.notEqual(one, crypto.canonicalArgsHash({ a: 1 }));
  });

  describe('confirmation tokens', () => {
    const now = 1_000_000;
    const base = { tool: 'guests_delete', argsHash: 'h1', tokenId: 't1' };
    const sign = (extra = {}) => crypto.signConfirmation({ ...base, expiresAt: now + 300_000, ...extra }, PEPPER);

    it('accepts a valid token', () => {
      assert.equal(crypto.verifyConfirmation(sign(), { ...base, now }, PEPPER), true);
    });
    it('rejects expired, other tool, other args, other MCP token, other pepper', () => {
      assert.equal(crypto.verifyConfirmation(sign(), { ...base, now: now + 300_001 }, PEPPER), false);
      assert.equal(crypto.verifyConfirmation(sign(), { ...base, tool: 'other', now }, PEPPER), false);
      assert.equal(crypto.verifyConfirmation(sign(), { ...base, argsHash: 'h2', now }, PEPPER), false);
      assert.equal(crypto.verifyConfirmation(sign(), { ...base, tokenId: 't2', now }, PEPPER), false);
      assert.equal(crypto.verifyConfirmation(sign(), { ...base, now }, `${PEPPER}x`), false);
    });
    it('rejects tampered and garbage tokens', () => {
      const [body, mac] = sign().split('.');
      const forged = Buffer.from(JSON.stringify({ ...base, expiresAt: now + 9_999_999 })).toString('base64url');
      assert.equal(crypto.verifyConfirmation(`${forged}.${mac}`, { ...base, now }, PEPPER), false);
      assert.equal(crypto.verifyConfirmation(`${body}.AAAA`, { ...base, now }, PEPPER), false);
      assert.equal(crypto.verifyConfirmation('garbage', { ...base, now }, PEPPER), false);
      assert.equal(crypto.verifyConfirmation('', { ...base, now }, PEPPER), false);
    });
  });
});

describe('mcp redact', () => {
  it('never lets secrets through', () => {
    const output = JSON.stringify(redact({
      inviteToken: 'SECRET-INVITE', confirmation_token: 'SECRET-CONF', passwordHash: 'SECRET-HASH',
      nested: [{ password: 'SECRET-PW', smtpHost: 'SECRET-SMTP' }],
    }));
    for (const secret of ['SECRET-INVITE', 'SECRET-CONF', 'SECRET-HASH', 'SECRET-PW', 'SECRET-SMTP']) {
      assert.ok(!output.includes(secret), secret);
    }
    assert.ok(output.includes('[expurgé]'));
  });

  it('masks e-mails and phones, truncates long strings', () => {
    const out = redact({ email: 'jean@example.fr', phone: '06 12 34 56 42', note: 'x'.repeat(600) });
    assert.equal(out.email, 'j***@e***.fr');
    assert.equal(out.phone, '******42');
    assert.equal(out.note.length, 501);
    assert.ok(out.note.endsWith('…'));
  });

  it('truncates large JSON and leaves small JSON alone', () => {
    assert.deepEqual(truncateJson({ a: 1 }), { a: 1 });
    const big = truncateJson({ text: 'y'.repeat(3000) });
    assert.equal(big.truncated, true);
    assert.equal(big.preview.length, 2000);
  });
});

describe('mcp rate limiter', () => {
  it('denies the 61st request in a minute with a Retry-After', () => {
    let now = 0;
    const limiter = new SlidingWindowLimiter(60, 60_000, () => now);
    for (let i = 0; i < 60; i += 1) { now += 900; assert.equal(limiter.hit('t').allowed, true); }
    const denied = limiter.hit('t');
    assert.equal(denied.allowed, false);
    assert.ok(denied.retryAfterSeconds > 0);
    now += 60_000;
    assert.equal(limiter.hit('t').allowed, true);
  });

  it('denies the 21st request within one second', () => {
    const limiter = new SlidingWindowLimiter(20, 1_000, () => 5_000);
    for (let i = 0; i < 20; i += 1) assert.equal(limiter.hit('t').allowed, true);
    assert.equal(limiter.hit('t').allowed, false);
    assert.equal(limiter.hit('other').allowed, true);
  });

  it('denies the 11th failure from one IP and peek does not consume', () => {
    const limiter = new SlidingWindowLimiter(10, 60_000, () => 1);
    assert.equal(limiter.peek('ip').remaining, 10);
    for (let i = 0; i < 10; i += 1) limiter.hit('ip');
    assert.equal(limiter.peek('ip').allowed, false);
    assert.equal(limiter.hit('ip').allowed, false);
  });
});

describe('mcp config validation', () => {
  const make = values => new McpConfigService({ get: key => values[key] });

  it('does nothing when disabled', () => {
    assert.doesNotThrow(() => make({ MCP_ENABLED: 'false' }).onModuleInit());
  });

  it('refuses weak or reused peppers, unknown toolsets and bad bootstrap hashes', () => {
    const ok = { MCP_ENABLED: 'true', MCP_TOKEN_PEPPER: PEPPER };
    assert.doesNotThrow(() => make(ok).onModuleInit());
    assert.throws(() => make({ MCP_ENABLED: 'true' }).onModuleInit(), /MCP_TOKEN_PEPPER/);
    assert.throws(() => make({ ...ok, MCP_TOKEN_PEPPER: 'short' }).onModuleInit(), /32/);
    assert.throws(() => make({ ...ok, SESSION_SECRET: PEPPER }).onModuleInit(), /SESSION_SECRET/);
    assert.throws(() => make({ ...ok, MCP_TOOLSETS: 'guests,nope' }).onModuleInit(), /nope/);
    assert.throws(() => make({ ...ok, MCP_BOOTSTRAP_TOKEN_SHA256: 'ABC' }).onModuleInit(), /SHA-256/);
  });
});

describe('mcp tool helpers', () => {
  it('reads date-times without offset as Europe/Paris', () => {
    assert.equal(parseParisDateTime('2027-07-10T14:00').toISOString(), '2027-07-10T12:00:00.000Z');
    assert.equal(parseParisDateTime('2027-01-10T14:00:00').toISOString(), '2027-01-10T13:00:00.000Z');
    assert.equal(parseParisDateTime('2027-07-10T14:00:00Z').toISOString(), '2027-07-10T14:00:00.000Z');
  });

  it('paginates with opaque cursors', () => {
    const first = paginate([1, 2, 3], 2);
    assert.deepEqual(first.items, [1, 2]);
    assert.equal(first.total, 3);
    const second = paginate([1, 2, 3], 2, first.next_cursor);
    assert.deepEqual(second.items, [3]);
    assert.equal(second.next_cursor, null);
    assert.throws(() => paginate([1], 2, '!!'), /Curseur invalide/);
  });
});
