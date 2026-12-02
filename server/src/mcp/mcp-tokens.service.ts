import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { AccountEntity } from '../auth/entities/account.entity';
import { McpTokenEntity } from './entities/mcp-token.entity';
import { McpConfigService } from './mcp.config';
import { generateToken, hashToken, safeEqualHex, sha256Hex } from './mcp-crypto';
import { McpScopes, parseScopeSpec } from './mcp-scopes';
import type { McpTokenContext } from './tools/tool.types';

const TOKEN_FORMAT = /^mmcp_[A-Za-z0-9_-]{43}$/;
const LAST_USED_INTERVAL_MS = 60_000;
export const MAX_TOKEN_DAYS = 365;

@Injectable()
export class McpTokensService {
  private readonly logger = new Logger(McpTokensService.name);
  private readonly lastUsedWrites = new Map<string, number>();

  constructor(
    @InjectRepository(McpTokenEntity) private readonly tokens: Repository<McpTokenEntity>,
    @InjectRepository(AccountEntity) private readonly accounts: Repository<AccountEntity>,
    private readonly config: McpConfigService,
  ) {}

  async createToken(input: {
    label: string;
    accountId?: string;
    accountEmail?: string;
    scopes: McpScopes;
    expiresInDays?: number;
  }): Promise<{ token: string; entity: McpTokenEntity }> {
    const pepper = this.config.pepper;
    if (pepper.length < 32) throw new BadRequestException('MCP_TOKEN_PEPPER doit contenir au moins 32 caractères.');
    const label = String(input.label ?? '').trim().slice(0, 120);
    if (!label) throw new BadRequestException('Un libellé est obligatoire.');
    const days = input.expiresInDays ?? 90;
    if (!Number.isInteger(days) || days < 1 || days > MAX_TOKEN_DAYS) {
      throw new BadRequestException(`La durée de validité doit être comprise entre 1 et ${MAX_TOKEN_DAYS} jours.`);
    }
    const account = await this.resolveAccount(input);
    if (!account || account.status !== 'active' || !account.isOrganizer) {
      throw new BadRequestException('Le compte doit être un organisateur actif.');
    }
    const token = generateToken();
    const entity = await this.tokens.save(this.tokens.create({
      label,
      tokenHash: hashToken(token, pepper),
      accountId: account.id,
      scopes: input.scopes,
      expiresAt: new Date(Date.now() + days * 24 * 60 * 60 * 1000),
      revokedAt: null,
      lastUsedAt: null,
    }));
    return { token, entity };
  }

  async revokeToken(id: string): Promise<boolean> {
    const result = await this.tokens.createQueryBuilder()
      .update(McpTokenEntity).set({ revokedAt: new Date() })
      .where('id = :id AND "revokedAt" IS NULL', { id }).execute();
    return Boolean(result.affected);
  }

  listTokens(): Promise<McpTokenEntity[]> {
    return this.tokens.find({ order: { createdAt: 'DESC' } });
  }

  async verify(rawToken: string): Promise<{ token: McpTokenContext; account: AccountEntity } | null> {
    if (typeof rawToken !== 'string' || !TOKEN_FORMAT.test(rawToken)) return null;
    const bootstrapHash = this.config.bootstrapHash;
    let context: McpTokenContext | null = null;
    let dbTokenId: string | null = null;

    if (bootstrapHash && safeEqualHex(sha256Hex(rawToken), bootstrapHash)) {
      const organizer = await this.firstActiveOrganizer();
      if (!organizer) return null;
      context = { id: 'bootstrap', label: 'bootstrap', scopes: parseScopeSpec(this.config.bootstrapScopes), expiresAt: null, accountId: organizer.id };
    } else {
      const tokenHash = hashToken(rawToken, this.config.pepper);
      const row = await this.tokens.createQueryBuilder('token')
        .addSelect('token.tokenHash').where('token.tokenHash = :tokenHash', { tokenHash }).getOne();
      if (!row || !safeEqualHex(row.tokenHash, tokenHash)) return null;
      if (row.revokedAt || row.expiresAt.getTime() <= Date.now()) return null;
      context = { id: row.id, label: row.label, scopes: row.scopes, expiresAt: row.expiresAt, accountId: row.accountId };
      dbTokenId = row.id;
    }

    const account = await this.accounts.findOne({
      where: { id: context.accountId },
      relations: { profile: { permissions: true } },
    });
    if (!account || account.status !== 'active' || !account.isOrganizer) return null;
    if (dbTokenId) this.touch(dbTokenId);
    return { token: context, account };
  }

  private async resolveAccount(input: { accountId?: string; accountEmail?: string }): Promise<AccountEntity | null> {
    if (input.accountId) return this.accounts.findOne({ where: { id: input.accountId } });
    if (input.accountEmail) return this.accounts.findOne({ where: { email: input.accountEmail.trim().toLowerCase() } });
    return this.firstActiveOrganizer();
  }

  private firstActiveOrganizer(): Promise<AccountEntity | null> {
    return this.accounts.findOne({ where: { isOrganizer: true, status: 'active' }, order: { createdAt: 'ASC' } });
  }

  private touch(id: string): void {
    const now = Date.now();
    if (now - (this.lastUsedWrites.get(id) ?? 0) < LAST_USED_INTERVAL_MS) return;
    this.lastUsedWrites.set(id, now);
    this.tokens.update({ id }, { lastUsedAt: new Date(now) }).catch(error => {
      this.logger.warn(`Mise à jour de lastUsedAt impossible : ${error instanceof Error ? error.message : 'erreur inconnue'}`);
    });
  }
}
