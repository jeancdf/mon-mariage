import { Column, CreateDateColumn, Entity, ManyToOne, PrimaryGeneratedColumn } from 'typeorm';
import { BudgetItemEntity } from './budget-item.entity';

@Entity({ name: 'budget_payments' })
export class BudgetPaymentEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  // 'expense': payer paid (part of) a budget item to a vendor.
  // 'reimbursement': payer gave money to recipient to rebalance shares.
  @Column({ type: 'text', default: 'expense' })
  kind!: string;

  @Column({ type: 'text' })
  payer!: string;

  @Column({ type: 'text', nullable: true })
  recipient!: string | null;

  @ManyToOne(() => BudgetItemEntity, { onDelete: 'CASCADE', nullable: true })
  item!: BudgetItemEntity | null;

  @Column({ type: 'uuid', nullable: true })
  itemId!: string | null;

  @Column({ type: 'numeric', default: 0 })
  amount!: number;

  @Column({ type: 'text', default: '' })
  date!: string;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt!: Date;
}
