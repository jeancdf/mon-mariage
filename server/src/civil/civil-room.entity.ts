import { Column, Entity, PrimaryGeneratedColumn } from 'typeorm';
import { BedType } from '../planner/planner-state.entity';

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
}
