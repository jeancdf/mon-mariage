import { Column, CreateDateColumn, Entity, PrimaryGeneratedColumn } from 'typeorm';
import type { McpScopes } from '../mcp-scopes';

@Entity({ name: 'mcp_tokens' })
export class McpTokenEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'varchar', length: 120 })
  label!: string;

  @Column({ type: 'varchar', length: 64, unique: true, select: false })
  tokenHash!: string;

  @Column({ type: 'uuid' })
  accountId!: string;

  @Column({ type: 'jsonb' })
  scopes!: McpScopes;

  @Column({ type: 'timestamptz' })
  expiresAt!: Date;

  @Column({ type: 'timestamptz', nullable: true })
  revokedAt!: Date | null;

  @Column({ type: 'timestamptz', nullable: true })
  lastUsedAt!: Date | null;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt!: Date;
}
