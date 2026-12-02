import { McpTokensService } from '../mcp-tokens.service';
import { runCli } from './cli-helpers';

void runCli(async (_args, app) => {
  const tokens = await app.get(McpTokensService).listTokens();
  for (const token of tokens) {
    const state = token.revokedAt ? 'révoqué' : token.expiresAt.getTime() <= Date.now() ? 'expiré' : 'actif';
    console.log(`${token.id}  ${state}  ${token.label}  expire ${token.expiresAt.toISOString()}  dernier usage ${token.lastUsedAt?.toISOString() ?? 'jamais'}`);
  }
});
