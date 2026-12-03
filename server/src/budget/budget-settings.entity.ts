import { Column, Entity, PrimaryColumn } from 'typeorm';

// Single row (id = 1) holding how the wedding cost is split.
@Entity({ name: 'budget_settings' })
export class BudgetSettingsEntity {
  @PrimaryColumn({ type: 'integer' })
  id!: number;

  // Share of the total paid by the couple, in percent. The rest is split
  // between both families in proportion to their guests.
  @Column({ type: 'numeric', default: 15 })
  coupleShare!: number;
}
