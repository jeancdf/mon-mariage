import { Column, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

@Entity({ name: 'mcp_idempotency_keys' })
@Index(['tokenId', 'tool', 'key'], { unique: true })
export class McpIdempotencyEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'varchar', length: 64 })
  tokenId!: string;

  @Column({ type: 'varchar', length: 80 })
  tool!: string;

  @Column({ type: 'varchar', length: 128 })
  key!: string;

  @Column({ type: 'varchar', length: 64 })
  argsHash!: string;

  @Column({ type: 'jsonb' })
  response!: unknown;

  @Column({ type: 'timestamptz', default: () => 'now()' })
  createdAt!: Date;
}
