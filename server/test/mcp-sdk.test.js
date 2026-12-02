const assert = require('node:assert/strict');
const { describe, it } = require('node:test');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { InMemoryTransport } = require('@modelcontextprotocol/sdk/inMemory.js');

const { McpServerFactory, MCP_INSTRUCTIONS } = require('../dist/mcp/mcp-server.factory.js');
const { McpRateLimitService } = require('../dist/mcp/mcp-rate-limit.service.js');
const { parseScopeSpec } = require('../dist/mcp/mcp-scopes.js');

describe('mcp SDK round trip', () => {
  it('initializes, lists tools and calls mcp_whoami through the factory', async () => {
    const audit = [];
    const factory = new McpServerFactory(
      { toolsets: ['meta'], readOnly: false, pepper: 'test-pepper-0123456789abcdef0123456789' },
      { record: async entry => { audit.push(entry); } },
      { find: async () => null, save: async () => undefined },
      new McpRateLimitService(),
      ...Array(10).fill({}),
    );
    const server = factory.create({
      token: { id: 'tok1', label: 'assistant-test', scopes: parseScopeSpec('guests:view'), expiresAt: null, accountId: 'a1' },
      account: { id: 'a1', displayName: 'Jean', email: 'jean@example.fr' },
      ip: '127.0.0.1',
    });
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'test-client', version: '1.0.0' });
    await Promise.all([server.connect(serverSide), client.connect(clientSide)]);

    assert.equal(client.getInstructions(), MCP_INSTRUCTIONS);
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map(tool => tool.name), ['mcp_whoami']);
    assert.equal(tools[0].annotations.readOnlyHint, true);

    const result = await client.callTool({ name: 'mcp_whoami', arguments: {} });
    assert.equal(result.isError, undefined);
    const body = JSON.parse(result.content[0].text);
    assert.equal(body.label, 'assistant-test');
    assert.equal(body.account.email, 'j***@e***.fr');
    assert.deepEqual(body.scopes, { guests: 'view' });
    assert.equal(body.quota.remaining, 20);
    assert.equal(audit.length, 1);
    assert.equal(audit[0].tool, 'mcp_whoami');

    const unknown = await client.callTool({ name: 'nope', arguments: {} });
    assert.equal(unknown.isError, true);
    await client.close();
  });
});
