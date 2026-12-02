const assert = require('node:assert/strict');
const { describe, it } = require('node:test');

const { McpTokensAdminController } = require('../dist/mcp/mcp-tokens-admin.controller.js');
const { parseScopeSpec } = require('../dist/mcp/mcp-scopes.js');

const DAY = 24 * 60 * 60 * 1000;
const ID = '11111111-2222-4333-8444-555555555555';
const OTHER = '99999999-2222-4333-8444-555555555555';

const row = (overrides = {}) => ({
  id: ID,
  label: 'assistant',
  tokenHash: 'secret-hash',
  accountId: 'a1',
  scopes: parseScopeSpec('all'),
  expiresAt: new Date(Date.now() + 30 * DAY),
  revokedAt: null,
  lastUsedAt: null,
  createdAt: new Date(),
  ...overrides,
});

const makeController = rows => {
  const created = [];
  const service = {
    listTokens: async () => rows,
    createToken: async input => {
      created.push(input);
      rows.unshift(row({ id: OTHER, label: input.label, scopes: input.scopes }));
      return { token: 'mmcp_new', entity: rows[0] };
    },
    revokeToken: async id => {
      const found = rows.find(item => item.id === id && !item.revokedAt);
      if (found) found.revokedAt = new Date();
      return Boolean(found);
    },
  };
  return { controller: new McpTokensAdminController(service), created };
};

describe('MCP tokens administration', () => {
  it('lists tokens with their access and state, without their hash', async () => {
    const { controller } = makeController([
      row(),
      row({ id: OTHER, scopes: parseScopeSpec('read-only'), expiresAt: new Date(Date.now() - DAY) }),
      row({ id: 'c', scopes: parseScopeSpec('guests:view'), revokedAt: new Date() }),
    ]);
    const list = await controller.list();
    assert.deepEqual(list.map(token => [token.access, token.state]), [
      ['all', 'active'], ['read-only', 'expired'], ['custom', 'revoked'],
    ]);
    assert.equal('tokenHash' in list[0], false);
    assert.equal('scopes' in list[0], false);
  });

  it('creates a token for the signed-in organizer and returns it once with the list', async () => {
    const { controller, created } = makeController([row()]);
    const result = await controller.create({ account: { id: 'me' } }, { label: 'Claude', access: 'read-only', expiresInDays: 30 });
    assert.equal(result.token, 'mmcp_new');
    assert.deepEqual(created[0], { label: 'Claude', accountId: 'me', scopes: parseScopeSpec('read-only'), expiresInDays: 30 });
    assert.deepEqual(result.tokens.map(token => [token.label, token.access]), [['Claude', 'read-only'], ['assistant', 'all']]);
  });

  it('refuses an unknown access level', async () => {
    const { controller, created } = makeController([]);
    for (const access of [undefined, 'admin', 'guests:edit']) {
      await assert.rejects(controller.create({ account: { id: 'me' } }, { label: 'x', access }), error => error.getStatus() === 400);
    }
    assert.equal(created.length, 0);
  });

  it('revokes a token, again without error, and answers 404 for an unknown one', async () => {
    const { controller } = makeController([row()]);
    const list = await controller.revoke(ID);
    assert.equal(list[0].state, 'revoked');
    assert.equal((await controller.revoke(ID))[0].state, 'revoked');
    await assert.rejects(controller.revoke(OTHER), error => error.getStatus() === 404);
    await assert.rejects(controller.revoke('not-a-uuid'), error => error.getStatus() === 404);
  });
});

describe('MCP token validity', () => {
  const { McpTokensService } = require('../dist/mcp/mcp-tokens.service.js');
  const service = () => new McpTokensService(
    { create: value => value, save: async value => value },
    { findOne: async () => ({ id: 'me', status: 'active', isOrganizer: true }) },
    { pepper: 'p'.repeat(32) },
  );

  it('lasts up to a year, 90 days by default', async () => {
    const days = async expiresInDays => {
      const { entity } = await service().createToken({ label: 'x', accountId: 'me', scopes: {}, expiresInDays });
      return Math.round((entity.expiresAt.getTime() - Date.now()) / DAY);
    };
    assert.equal(await days(365), 365);
    assert.equal(await days(undefined), 90);
    for (const expiresInDays of [0, 366, 1.5]) {
      await assert.rejects(days(expiresInDays), /entre 1 et 365 jours/);
    }
  });
});
