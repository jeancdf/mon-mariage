const assert = require('node:assert/strict');
const { describe, it } = require('node:test');
const { z } = require('zod');
const { BadRequestException } = require('@nestjs/common');

const { McpToolRunner } = require('../dist/mcp/mcp-tool-runner.js');
const { McpToolError } = require('../dist/mcp/tools/tool-helpers.js');
const { parseScopeSpec, hasScope } = require('../dist/mcp/mcp-scopes.js');
const { signConfirmation, canonicalArgsHash } = require('../dist/mcp/mcp-crypto.js');
const { buildTools } = require('../dist/mcp/tools/index.js');

const PEPPER = 'test-pepper-0123456789abcdef0123456789';

const makeEnv = ({ toolsets = ['guests', 'budget'], readOnly = false, scopes = 'all', now = () => 1_000_000 } = {}) => {
  const calls = { read: 0, write: 0, del: 0, boom: 0 };
  const auditRows = [];
  const idem = new Map();
  const logged = [];
  const tools = [
    {
      name: 'guests_list', title: 'Liste', description: 'Liste', toolset: 'guests', mode: 'R',
      access: [{ section: 'guests', level: 'view' }], input: z.object({ q: z.string().optional() }),
      handler: async () => { calls.read += 1; return { guests: [] }; },
    },
    {
      name: 'guests_add', title: 'Ajout', description: 'Ajout', toolset: 'guests', mode: 'W',
      access: [{ section: 'guests', level: 'edit' }], input: z.object({ name: z.string(), fail: z.enum(['tool', 'other']).optional() }), idempotencyKey: true,
      handler: async ({ name, fail }, ctx) => {
        if (fail === 'tool') throw new McpToolError('Refusé par le service.');
        if (fail === 'other') throw new Error('connexion perdue');
        calls.write += 1;
        ctx.audit.entityIds.push('g1');
        ctx.audit.after = { name, inviteToken: 'LEAK-ME' };
        return { id: 'g1', name };
      },
    },
    {
      name: 'budget_delete', title: 'Suppr', description: 'Suppr', toolset: 'budget', mode: 'D',
      access: [{ section: 'budget', level: 'edit' }], input: z.object({ id: z.string() }),
      preview: async ({ id }) => ({ summary: `Supprimer ${id}`, impact: { items: 2 } }),
      handler: async ({ id }) => { calls.del += 1; return { deleted: id }; },
    },
    {
      name: 'admin_secret', title: 'Admin', description: 'Admin', toolset: 'admin', mode: 'R', access: ['admin_read'],
      input: z.object({}), handler: async () => ({}),
    },
    {
      name: 'guests_boom', title: 'Boom', description: 'Boom', toolset: 'guests', mode: 'R', access: [],
      input: z.object({ kind: z.enum(['tool', 'http', 'other']) }),
      handler: async ({ kind }) => {
        calls.boom += 1;
        if (kind === 'tool') throw new McpToolError('Invité introuvable.');
        if (kind === 'http') throw new BadRequestException(['champ a', 'champ b']);
        throw new Error('select * from guests -- SQL secret');
      },
    },
  ];
  const runner = new McpToolRunner({
    tools,
    config: { toolsets, readOnly, pepper: PEPPER },
    audit: { record: async entry => { auditRows.push(entry); } },
    idempotency: {
      claim: async (tokenId, tool, key, argsHash) => {
        const id = `${tokenId}|${tool}|${key}`;
        const row = idem.get(id);
        if (!row) { idem.set(id, { argsHash, response: null }); return { state: 'claimed', id }; }
        if (row.argsHash !== argsHash) return { state: 'conflict' };
        return row.response === null ? { state: 'pending' } : { state: 'replay', response: row.response };
      },
      complete: async (id, response) => { idem.get(id).response = response; },
      release: async id => { if (idem.get(id)?.response === null) idem.delete(id); },
    },
    logger: { error: message => logged.push(message) },
    now,
  });
  const ctxFor = (spec = scopes) => {
    const parsed = parseScopeSpec(spec);
    return {
      token: { id: 'tok1', label: 'test', scopes: parsed, expiresAt: null, accountId: 'a1' },
      account: { id: 'a1' }, ip: '1.2.3.4',
      can: (section, level) => hasScope(parsed, section, level),
      canAdminRead: () => parsed.admin_read === true,
      quota: { remaining: 59, resetInSeconds: 60 },
      audit: { entityIds: [] },
    };
  };
  return { runner, calls, auditRows, ctxFor, logged };
};

const text = result => result.content[0].text;

describe('mcp runner listing', () => {
  it('filters by toolsets, read-only mode and scopes', () => {
    const names = (env, ctx) => env.runner.listTools(ctx).map(tool => tool.name);
    const env = makeEnv();
    assert.deepEqual(names(env, env.ctxFor('all')), ['guests_list', 'guests_add', 'budget_delete', 'guests_boom']);
    assert.deepEqual(names(env, env.ctxFor('guests:view')), ['guests_list', 'guests_boom']);
    const ro = makeEnv({ readOnly: true });
    assert.deepEqual(names(ro, ro.ctxFor('all')), ['guests_list', 'guests_boom']);
    const budgetOnly = makeEnv({ toolsets: ['budget'] });
    assert.deepEqual(names(budgetOnly, budgetOnly.ctxFor('all')), ['budget_delete']);
  });

  it('publishes JSON schemas and annotations', () => {
    const env = makeEnv();
    const tools = env.runner.listTools(env.ctxFor('all'));
    const add = tools.find(tool => tool.name === 'guests_add');
    assert.equal(add.inputSchema.type, 'object');
    assert.ok(add.inputSchema.properties.idempotency_key);
    assert.equal(add.inputSchema.additionalProperties, false);
    assert.equal(add.annotations.readOnlyHint, false);
    const del = tools.find(tool => tool.name === 'budget_delete');
    assert.ok(del.inputSchema.properties.confirmation_token);
    assert.equal(del.annotations.destructiveHint, true);
    assert.equal(tools.find(tool => tool.name === 'guests_list').annotations.idempotentHint, true);
  });

  it('shows admin tools only with admin_read', () => {
    const env = makeEnv({ toolsets: ['admin'] });
    assert.equal(env.runner.listTools(env.ctxFor('guests:edit')).length, 0);
    assert.equal(env.runner.listTools(env.ctxFor('guests:edit,admin_read')).length, 1);
  });
});

describe('mcp runner calls', () => {
  it('refuses unknown tools, disabled toolsets, read-only mode and missing scopes', async () => {
    const env = makeEnv({ toolsets: ['guests'] });
    let result = await env.runner.callTool(env.ctxFor(), 'nope', {});
    assert.equal(result.isError, true);
    assert.match(text(result), /Outil inconnu ou désactivé : nope/);
    result = await env.runner.callTool(env.ctxFor(), 'budget_delete', { id: 'x' });
    assert.match(text(result), /Outil inconnu ou désactivé/);
    result = await env.runner.callTool(env.ctxFor('guests:view'), 'guests_add', { name: 'Zoé' });
    assert.match(text(result), /Droit manquant : guests:edit\./);
    assert.equal(env.calls.write, 0);

    const ro = makeEnv({ readOnly: true });
    result = await ro.runner.callTool(ro.ctxFor(), 'guests_add', { name: 'Zoé' });
    assert.match(text(result), /Serveur MCP en lecture seule\./);
    assert.deepEqual(ro.auditRows.map(row => row.status), ['refused']);

    const admin = makeEnv({ toolsets: ['admin'] });
    result = await admin.runner.callTool(admin.ctxFor('guests:edit'), 'admin_secret', {});
    assert.match(text(result), /Droit manquant : admin_read\./);
  });

  it('parses arguments strictly', async () => {
    const env = makeEnv();
    let result = await env.runner.callTool(env.ctxFor(), 'guests_list', { q: 'a', extra: 1 });
    assert.equal(result.isError, true);
    assert.match(text(result), /Paramètres invalides/);
    result = await env.runner.callTool(env.ctxFor(), 'guests_add', {});
    assert.match(text(result), /Paramètres invalides : name/);
    result = await env.runner.callTool(env.ctxFor(), 'guests_list', undefined);
    assert.equal(result.isError, undefined);
    assert.equal(env.calls.read, 1);
  });

  it('previews destructive tools and only runs them with a matching confirmation token', async () => {
    let now = 1_000_000;
    const env = makeEnv({ now: () => now });
    const first = JSON.parse(text(await env.runner.callTool(env.ctxFor(), 'budget_delete', { id: 'c1' })));
    assert.equal(first.confirmation_required, true);
    assert.equal(first.summary, 'Supprimer c1');
    assert.ok(first.confirmation_token);
    assert.equal(env.calls.del, 0);
    assert.deepEqual(env.auditRows[0].after, { preview: true });

    let result = await env.runner.callTool(env.ctxFor(), 'budget_delete', { id: 'c2', confirmation_token: first.confirmation_token });
    assert.match(text(result), /Jeton de confirmation invalide/);
    const otherTool = signConfirmation({ tool: 'other', argsHash: canonicalArgsHash({ id: 'c1' }), tokenId: 'tok1', expiresAt: now + 60_000 }, PEPPER);
    result = await env.runner.callTool(env.ctxFor(), 'budget_delete', { id: 'c1', confirmation_token: otherTool });
    assert.match(text(result), /Jeton de confirmation invalide/);
    const otherMcpToken = signConfirmation({ tool: 'budget_delete', argsHash: canonicalArgsHash({ id: 'c1' }), tokenId: 'tok2', expiresAt: now + 60_000 }, PEPPER);
    result = await env.runner.callTool(env.ctxFor(), 'budget_delete', { id: 'c1', confirmation_token: otherMcpToken });
    assert.match(text(result), /Jeton de confirmation invalide/);
    result = await env.runner.callTool(env.ctxFor(), 'budget_delete', { id: 'c1', confirmation_token: 'garbage' });
    assert.match(text(result), /Jeton de confirmation invalide/);
    now += 5 * 60 * 1000 + 1;
    result = await env.runner.callTool(env.ctxFor(), 'budget_delete', { id: 'c1', confirmation_token: first.confirmation_token });
    assert.match(text(result), /Jeton de confirmation invalide/);
    assert.equal(env.calls.del, 0);
    assert.ok(env.auditRows.slice(1).every(row => row.status === 'refused'));

    now = 1_000_000;
    result = await env.runner.callTool(env.ctxFor(), 'budget_delete', { id: 'c1', confirmation_token: first.confirmation_token });
    assert.equal(result.isError, undefined);
    assert.deepEqual(JSON.parse(text(result)), { deleted: 'c1' });
    assert.equal(env.calls.del, 1);
  });

  it('replays idempotent writes and refuses key reuse with other arguments', async () => {
    const env = makeEnv();
    const args = { name: 'Zoé', idempotency_key: 'key-12345678' };
    const first = JSON.parse(text(await env.runner.callTool(env.ctxFor(), 'guests_add', args)));
    assert.deepEqual(first, { id: 'g1', name: 'Zoé' });
    const replay = JSON.parse(text(await env.runner.callTool(env.ctxFor(), 'guests_add', args)));
    assert.deepEqual(replay, { id: 'g1', name: 'Zoé', idempotent_replay: true });
    assert.equal(env.calls.write, 1);
    const clash = await env.runner.callTool(env.ctxFor(), 'guests_add', { name: 'Autre', idempotency_key: 'key-12345678' });
    assert.equal(clash.isError, true);
    assert.match(text(clash), /Clé d'idempotence déjà utilisée/);
    assert.equal(env.calls.write, 1);
  });

  it('frees an idempotency key after a refusal and keeps it after an unknown failure', async () => {
    const env = makeEnv();
    const refused = await env.runner.callTool(env.ctxFor(), 'guests_add', { name: 'Zoé', fail: 'tool', idempotency_key: 'key-refused' });
    assert.equal(text(refused), 'Refusé par le service.');
    const retried = await env.runner.callTool(env.ctxFor(), 'guests_add', { name: 'Zoé', idempotency_key: 'key-refused' });
    assert.equal(retried.isError, undefined);
    const unknown = { name: 'Zoé', fail: 'other', idempotency_key: 'key-unknown' };
    await env.runner.callTool(env.ctxFor(), 'guests_add', unknown);
    assert.match(text(await env.runner.callTool(env.ctxFor(), 'guests_add', unknown)), /résultat indéterminé/);
    assert.equal(env.calls.write, 1);
  });

  it('maps errors without leaking stacks or SQL', async () => {
    const env = makeEnv();
    assert.equal(text(await env.runner.callTool(env.ctxFor(), 'guests_boom', { kind: 'tool' })), 'Invité introuvable.');
    assert.equal(text(await env.runner.callTool(env.ctxFor(), 'guests_boom', { kind: 'http' })), 'champ a champ b');
    const other = await env.runner.callTool(env.ctxFor(), 'guests_boom', { kind: 'other' });
    assert.equal(other.isError, true);
    assert.equal(text(other), 'Erreur interne. Consultez les journaux du serveur.');
    assert.equal(env.logged.length, 1);
    assert.ok(env.auditRows.every(row => row.status === 'error'));
  });

  it('writes exactly one audit row per call', async () => {
    const env = makeEnv();
    await env.runner.callTool(env.ctxFor(), 'guests_add', { name: 'Zoé' });
    await env.runner.callTool(env.ctxFor(), 'guests_list', {});
    await env.runner.callTool(env.ctxFor(), 'nope', {});
    await env.runner.callTool(env.ctxFor(), 'budget_delete', { id: 'x' });
    assert.equal(env.auditRows.length, 4);
    const [write, read, unknown, preview] = env.auditRows;
    assert.equal(write.status, 'ok');
    assert.deepEqual(write.entityIds, ['g1']);
    assert.equal(write.tokenId, 'tok1');
    assert.equal(write.ip, '1.2.3.4');
    assert.equal(read.status, 'ok');
    assert.equal(unknown.status, 'refused');
    assert.equal(preview.status, 'ok');
    assert.equal(typeof write.durationMs, 'number');
  });
});

describe('mcp audit service redaction', () => {
  it('redacts secrets from audit entries and never throws', async () => {
    const { McpAuditService } = require('../dist/mcp/mcp-audit.service.js');
    const inserted = [];
    const service = new McpAuditService({ insert: async row => { inserted.push(row); } }, {}, { enabled: false });
    await service.record({
      tokenId: 't', tool: 'x', args: { email: 'jean@example.fr', confirmation_token: 'LEAK' }, status: 'ok',
      after: { inviteToken: 'LEAK' }, durationMs: 3, ip: '1.1.1.1',
    });
    assert.ok(!JSON.stringify(inserted).includes('LEAK'));
    assert.equal(inserted[0].args.email, 'j***@e***.fr');
    const failing = new McpAuditService({ insert: async () => { throw new Error('db down LEAK'); } }, {}, { enabled: false });
    await assert.doesNotReject(failing.record({ tokenId: null, tool: 'x', args: {}, status: 'error', durationMs: 0, ip: '' }));
  });
});

describe('mcp buildTools', () => {
  it('registers whoami and every tool once, with a preview on destructive ones', () => {
    const tools = buildTools({});
    assert.ok(tools.some(tool => tool.name === 'mcp_whoami'));
    assert.equal(new Set(tools.map(tool => tool.name)).size, tools.length);
    assert.ok(tools.filter(tool => tool.mode === 'D').every(tool => typeof tool.preview === 'function'));
  });
});
