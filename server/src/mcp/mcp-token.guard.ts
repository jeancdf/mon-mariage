import { CanActivate, ExecutionContext, HttpException, Injectable, Logger, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { McpAuditService } from './mcp-audit.service';
import { McpRateLimitService } from './mcp-rate-limit.service';
import { redactString } from './mcp-redact';
import { McpTokensService } from './mcp-tokens.service';
import { McpConfigService } from './mcp.config';
import type { McpTokenContext } from './tools/tool.types';
import type { AccountEntity } from '../auth/entities/account.entity';

export interface McpRequestContext { token: McpTokenContext; account: AccountEntity; ip: string }

interface McpHttpRequest {
  headers: Record<string, string | string[] | undefined>;
  body?: { method?: unknown; params?: { name?: unknown } } | unknown[];
  ip?: string;
  mcp?: McpRequestContext;
}

interface McpHttpResponse { setHeader(name: string, value: string): unknown }

const TOO_MANY = 'Trop de requêtes. Réessayez plus tard.';

@Injectable()
export class McpTokenGuard implements CanActivate {
  private readonly logger = new Logger(McpTokenGuard.name);
  private lastWarning = 0;

  constructor(
    private readonly config: McpConfigService,
    private readonly tokens: McpTokensService,
    private readonly audit: McpAuditService,
    private readonly limits: McpRateLimitService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (!this.config.enabled) throw new NotFoundException();
    const http = context.switchToHttp();
    const request = http.getRequest<McpHttpRequest>();
    const response = http.getResponse<McpHttpResponse>();
    const ip = String(request.ip ?? '');

    const header = request.headers.authorization;
    const raw = typeof header === 'string' ? /^Bearer\s+(\S+)$/i.exec(header.trim())?.[1] : undefined;
    const verified = raw && raw.startsWith('mmcp_') ? await this.tokens.verify(raw) : null;

    if (!verified) return this.fail(request, response, ip);

    const cost = Array.isArray(request.body) ? Math.max(1, request.body.length) : 1;
    const minutePeek = this.limits.perToken.peek(verified.token.id, cost);
    const burstPeek = this.limits.burst.peek(verified.token.id, cost);
    if (!minutePeek.allowed || !burstPeek.allowed) {
      response.setHeader('Retry-After', String(Math.max(minutePeek.retryAfterSeconds, burstPeek.retryAfterSeconds, 1)));
      throw new HttpException(TOO_MANY, 429);
    }
    this.limits.perToken.hit(verified.token.id, cost);
    this.limits.burst.hit(verified.token.id, cost);
    request.mcp = { token: verified.token, account: verified.account, ip };
    return true;
  }

  private async fail(request: McpHttpRequest, response: McpHttpResponse, ip: string): Promise<never> {
    const byIp = this.limits.failuresPerIp.hit(ip);
    const global = byIp.allowed ? this.limits.failuresGlobal.hit('*') : this.limits.failuresGlobal.peek('*');
    if (!byIp.allowed || !global.allowed) {
      response.setHeader('Retry-After', String(Math.max(byIp.retryAfterSeconds, global.retryAfterSeconds, 1)));
      const now = Date.now();
      if (now - this.lastWarning > 60_000) {
        this.lastWarning = now;
        this.logger.warn('Trop d’échecs d’authentification MCP : requêtes refusées temporairement.');
      }
      throw new HttpException(TOO_MANY, 429);
    }
    const tool = this.extractTool(request.body);
    await this.audit.record({ tokenId: null, tool, args: {}, status: 'refused', error: '401', durationMs: 0, ip });
    response.setHeader('WWW-Authenticate', 'Bearer');
    throw new UnauthorizedException('Jeton MCP invalide ou expiré.');
  }

  private extractTool(body: unknown): string {
    if (Array.isArray(body)) {
      return body.length === 1 ? this.extractTool(body[0]) : redactString(`batch(${body.length})`);
    }
    const obj = (body && typeof body === 'object' ? body : {}) as { method?: unknown; params?: { name?: unknown } };
    const tool = obj.method === 'tools/call' && typeof obj.params?.name === 'string'
      ? obj.params.name
      : typeof obj.method === 'string' ? obj.method : 'http';
    return redactString(tool);
  }
}
