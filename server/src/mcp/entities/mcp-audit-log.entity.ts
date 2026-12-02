import { Column, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

@Entity({ name: 'mcp_audit_log' })
export class McpAuditLogEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Index()
  @Column({ type: 'timestamptz', default: () => 'now()' })
  createdAt!: Date;

  @Column({ type: 'varchar', length: 64, nullable: true })
  tokenId!: string | null;

  @Column({ type: 'varchar', length: 80 })
  tool!: string;

  @Column({ type: 'jsonb', default: () => "'{}'" })
  args!: unknown;

  @Column({ type: 'varchar', length: 16 })
  status!: 'ok' | 'refused' | 'error';

  @Column({ type: 'jsonb', default: () => "'[]'" })
  entityIds!: string[];

  @Column({ type: 'jsonb', nullable: true })
  before!: unknown;

  @Column({ type: 'jsonb', nullable: true })
  after!: unknown;

  @Column({ type: 'text', nullable: true })
  error!: string | null;

  @Column({ type: 'int', default: 0 })
  durationMs!: number;

  @Column({ type: 'varchar', length: 64, default: '' })
  ip!: string;
}
