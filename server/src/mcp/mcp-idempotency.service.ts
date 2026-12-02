import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { McpIdempotencyEntity } from './entities/mcp-idempotency.entity';

export type McpKeyClaim =
  | { state: 'claimed'; id: string }
  | { state: 'pending' }
  | { state: 'conflict' }
  | { state: 'replay'; response: unknown };

/** Rows older than 24 h are ignored here and purged by McpAuditService's daily timer. */
@Injectable()
export class McpIdempotencyService {
  constructor(@InjectRepository(McpIdempotencyEntity) private readonly keys: Repository<McpIdempotencyEntity>) {}

  async claim(tokenId: string, tool: string, key: string, argsHash: string): Promise<McpKeyClaim> {
    // L'index unique arbitre entre les instances. JSON null réserve la clé avant toute écriture métier.
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const claimed: { id: string }[] = await this.keys.query(`
        INSERT INTO mcp_idempotency_keys AS existing ("tokenId", tool, key, "argsHash", response)
        VALUES ($1, $2, $3, $4, 'null'::jsonb)
        ON CONFLICT ("tokenId", tool, key) DO UPDATE
        SET id = EXCLUDED.id, "argsHash" = EXCLUDED."argsHash", response = EXCLUDED.response,
            "createdAt" = EXCLUDED."createdAt"
        WHERE existing."createdAt" <= now() - interval '24 hours'
        RETURNING id`, [tokenId, tool, key, argsHash]);
      if (claimed.length) return { state: 'claimed', id: claimed[0].id };
      const row = await this.keys.findOneBy({ tokenId, tool, key });
      if (row) {
        if (row.argsHash !== argsHash) return { state: 'conflict' };
        return row.response === null ? { state: 'pending' } : { state: 'replay', response: row.response };
      }
    }
    throw new Error("Impossible de réserver la clé d'idempotence après un retrait concurrent.");
  }

  async complete(id: string, response: unknown): Promise<void> {
    const result = await this.keys.update(id, { response: response ?? { ok: true } } as never);
    if (result.affected !== 1) throw new Error("Réservation d'idempotence expirée.");
  }

  /** Frees a reservation whose call was refused by the service, so the same key can be retried. */
  async release(id: string): Promise<void> {
    await this.keys.query(`DELETE FROM mcp_idempotency_keys WHERE id = $1 AND response = 'null'::jsonb`, [id]);
  }
}
