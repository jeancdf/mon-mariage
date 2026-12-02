import { z } from 'zod';
import { maskEmail } from '../mcp-redact';
import type { McpToolDefinition, McpToolDeps } from './tool.types';

export const metaTools = (_deps: McpToolDeps): McpToolDefinition[] => [
  {
    name: 'mcp_whoami',
    title: 'Mon jeton MCP',
    description: "Affiche le libellé du jeton, le compte associé, les droits accordés, la date d'expiration et le quota de requêtes restant.",
    toolset: 'meta',
    mode: 'R',
    access: [],
    input: z.object({}),
    handler: async (_args, ctx) => ({
      label: ctx.token.label,
      account: { displayName: ctx.account.displayName, email: maskEmail(ctx.account.email) },
      scopes: ctx.token.scopes,
      expiresAt: ctx.token.expiresAt ? ctx.token.expiresAt.toISOString() : null,
      quota: ctx.quota,
    }),
  },
];
