import { BadRequestException, Body, Controller, Delete, Get, NotFoundException, Param, Post, Req } from '@nestjs/common';
import { OrganizerOnly } from '../auth/auth.decorators';
import type { AuthenticatedRequest } from '../auth/auth.types';
import { McpTokenEntity } from './entities/mcp-token.entity';
import { McpScopes, parseScopeSpec } from './mcp-scopes';
import { McpTokensService } from './mcp-tokens.service';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ACCESS = ['all', 'read-only'] as const;
type McpTokenAccess = (typeof ACCESS)[number];

export interface McpTokenSummary {
  id: string;
  label: string;
  access: McpTokenAccess | 'custom';
  state: 'active' | 'expired' | 'revoked';
  createdAt: Date;
  expiresAt: Date;
  lastUsedAt: Date | null;
  revokedAt: Date | null;
}

const sameScopes = (a: McpScopes, b: McpScopes): boolean => {
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const keys = Object.keys(right);
  return Object.keys(left).length === keys.length && keys.every(key => left[key] === right[key]);
};

const accessOf = (scopes: McpScopes): McpTokenSummary['access'] =>
  ACCESS.find(access => sameScopes(scopes ?? {}, parseScopeSpec(access))) ?? 'custom';

const summarize = (token: McpTokenEntity, now: number): McpTokenSummary => ({
  id: token.id,
  label: token.label,
  access: accessOf(token.scopes),
  state: token.revokedAt ? 'revoked' : token.expiresAt.getTime() <= now ? 'expired' : 'active',
  createdAt: token.createdAt,
  expiresAt: token.expiresAt,
  lastUsedAt: token.lastUsedAt,
  revokedAt: token.revokedAt,
});

/** Lets organizers manage MCP tokens from the app. Only loaded with the MCP module. */
@Controller('admin/mcp-tokens')
@OrganizerOnly()
export class McpTokensAdminController {
  constructor(private readonly tokens: McpTokensService) {}

  @Get()
  list(): Promise<McpTokenSummary[]> {
    return this.summaries();
  }

  @Post()
  async create(
    @Req() request: AuthenticatedRequest,
    @Body() body: { label?: string; access?: string; expiresInDays?: number },
  ): Promise<{ token: string; tokens: McpTokenSummary[] }> {
    const access = ACCESS.find(value => value === body?.access);
    if (!access) throw new BadRequestException('Accès inconnu : lecture et écriture, ou lecture seule.');
    const { token } = await this.tokens.createToken({
      label: String(body.label ?? ''),
      accountId: request.account.id,
      scopes: parseScopeSpec(access),
      expiresInDays: body.expiresInDays,
    });
    return { token, tokens: await this.summaries() };
  }

  @Delete(':id')
  async revoke(@Param('id') id: string): Promise<McpTokenSummary[]> {
    if (!UUID.test(id)) throw new NotFoundException('Jeton introuvable.');
    const revoked = await this.tokens.revokeToken(id);
    const tokens = await this.summaries();
    if (!revoked && !tokens.some(token => token.id === id)) throw new NotFoundException('Jeton introuvable.');
    return tokens;
  }

  private async summaries(): Promise<McpTokenSummary[]> {
    const now = Date.now();
    return (await this.tokens.listTokens()).map(token => summarize(token, now));
  }
}
