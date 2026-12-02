import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { MoreThan, Repository } from 'typeorm';
import { McpIdempotencyEntity } from './entities/mcp-idempotency.entity';

const DAY_MS = 24 * 60 * 60 * 1000;

/** Rows older than 24 h are ignored here and purged by McpAuditService's daily timer. */
@Injectable()
export class McpIdempotencyService {
  constructor(@InjectRepository(McpIdempotencyEntity) private readonly keys: Repository<McpIdempotencyEntity>) {}

  async find(tokenId: string, tool: string, key: string): Promise<{ argsHash: string; response: unknown } | null> {
    const row = await this.keys.findOne({ where: { tokenId, tool, key, createdAt: MoreThan(new Date(Date.now() - DAY_MS)) } });
    return row ? { argsHash: row.argsHash, response: row.response } : null;
  }

  async save(tokenId: string, tool: string, key: string, argsHash: string, response: unknown): Promise<void> {
    await this.keys.upsert(
      { tokenId, tool, key, argsHash, response: response ?? {}, createdAt: new Date() } as never,
      ['tokenId', 'tool', 'key'],
    );
  }
}
