import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { LessThan, Repository } from 'typeorm';
import { McpAuditLogEntity } from './entities/mcp-audit-log.entity';
import { McpIdempotencyEntity } from './entities/mcp-idempotency.entity';
import { McpConfigService } from './mcp.config';
import { redact, redactString, truncateJson } from './mcp-redact';
import type { McpAuditEntry } from './mcp-tool-runner';

const DAY_MS = 24 * 60 * 60 * 1000;

/** Owns the audit log and the daily purge of audit rows and expired idempotency keys. */
@Injectable()
export class McpAuditService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(McpAuditService.name);
  private timer?: NodeJS.Timeout;

  constructor(
    @InjectRepository(McpAuditLogEntity) private readonly logs: Repository<McpAuditLogEntity>,
    @InjectRepository(McpIdempotencyEntity) private readonly idempotencyKeys: Repository<McpIdempotencyEntity>,
    private readonly config: McpConfigService,
  ) {}

  onModuleInit(): void {
    if (!this.config.enabled) return;
    void this.purge();
    this.timer = setInterval(() => void this.purge(), DAY_MS);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  async record(entry: McpAuditEntry): Promise<void> {
    try {
      const clean = (value: unknown) => (value === undefined || value === null ? null : truncateJson(redact(value)));
      await this.logs.insert({
        tokenId: entry.tokenId,
        tool: redactString(entry.tool).slice(0, 80),
        args: clean(entry.args) ?? {},
        status: entry.status,
        entityIds: entry.entityIds ?? [],
        before: clean(entry.before),
        after: clean(entry.after),
        error: entry.error ? redactString(String(entry.error)).slice(0, 1000) : null,
        durationMs: Math.max(0, Math.round(entry.durationMs)),
        ip: String(entry.ip ?? '').slice(0, 64),
      } as never);
    } catch (error) {
      this.logger.warn(`Écriture du journal MCP impossible : ${error instanceof Error ? error.name : 'erreur inconnue'}`);
    }
  }

  async purge(): Promise<void> {
    try {
      await this.logs.delete({ createdAt: LessThan(new Date(Date.now() - 365 * DAY_MS)) });
      await this.idempotencyKeys.delete({ createdAt: LessThan(new Date(Date.now() - DAY_MS)) });
    } catch (error) {
      this.logger.warn(`Purge MCP impossible : ${error instanceof Error ? error.name : 'erreur inconnue'}`);
    }
  }
}
