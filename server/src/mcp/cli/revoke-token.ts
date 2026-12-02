import { McpTokensService } from '../mcp-tokens.service';
import { runCli } from './cli-helpers';

void runCli(async (args, app) => {
  if (!args.id) throw new Error('Usage : node dist/mcp/cli/revoke-token.js --id <uuid>');
  const revoked = await app.get(McpTokensService).revokeToken(args.id);
  console.log(revoked ? 'Jeton révoqué.' : 'Aucun jeton actif avec cet identifiant.');
});
