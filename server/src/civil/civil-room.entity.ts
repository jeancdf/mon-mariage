import { Column, Entity, PrimaryGeneratedColumn } from 'typeorm';
import { BedType } from '../planner/planner-state.entity';

export const CIVIL_AMBIANCES = ['calme', 'bruyante', 'passage'] as const;
/** How quiet the room is; '' when nobody said. */
export type CivilAmbiance = typeof CIVIL_AMBIANCES[number] | '';

@Entity({ name: 'civil_rooms' })
export class CivilRoomEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  /** House, chalet or wing the room belongs to. */
  @Column({ type: 'text' })
  building!: string;

  @Column({ type: 'text' })
  name!: string;

  @Column({ type: 'text', default: '' })
  floor!: string;

  @Column({ type: 'text', default: 'double' })
  bedType!: BedType;

  @Column({ type: 'int', default: 1 })
  beds!: number;

  /** Free description of the beds, e.g. "1 lit double + 1 lit simple". Capacity still comes from bedType × beds. */
  @Column({ type: 'text', default: '' })
  bedding!: string;

  /** null only on rooms created before this column, until startup fills it once from the seed. */
  @Column({ type: 'text', nullable: true })
  ambiance!: CivilAmbiance | null;
}
