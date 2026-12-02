import { McpTokensService } from '../mcp-tokens.service';
import { parseScopeSpec } from '../mcp-scopes';
import { runCli } from './cli-helpers';

void runCli(async (args, app) => {
  if (!args.label || !args.scopes) {
    throw new Error('Usage : node dist/mcp/cli/create-token.js --label <libellé> --scopes all|read-only|guests:edit,budget:view [--expires-in-days 1-365, 90 par défaut] [--account-email x]');
  }
  const { token, entity } = await app.get(McpTokensService).createToken({
    label: args.label,
    scopes: parseScopeSpec(args.scopes),
    expiresInDays: args['expires-in-days'] ? Number(args['expires-in-days']) : 90,
    accountEmail: args['account-email'] || undefined,
  });
  console.log(`Jeton (affiché une seule fois, conservez-le) : ${token}`);
  console.log(`Identifiant : ${entity.id}`);
  console.log(`Expire le : ${entity.expiresAt.toISOString()}`);
});
