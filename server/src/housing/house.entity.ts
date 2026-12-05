import { Column, Entity, OneToMany, PrimaryGeneratedColumn } from 'typeorm';
import { RoomEntity } from './room.entity';
import type { HousePayment, HouseStatus } from '../planner/planner-state.entity';

@Entity({ name: 'houses' })
export class HouseEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'text' })
  name!: string;

  /** booked (rented) and owned: rooms can receive guests; option: still being considered, out of the night plan. */
  @Column({ type: 'text', default: 'booked' })
  status!: HouseStatus;

  /** Place the logement belongs to (several logements can share one site), shown as a group on Hébergement. */
  @Column({ type: 'text', default: '' })
  site!: string;

  /** Who rents it (one landlord can rent several logements). */
  @Column({ type: 'text', default: '' })
  landlord!: string;

  @Column({ type: 'text', default: '' })
  city!: string;

  @Column({ type: 'text', default: '' })
  distance!: string;

  @Column({ type: 'text', default: '' })
  mapsUrl!: string;

  /** Booked stay, YYYY-MM-DD; the departure day is not a night. */
  @Column({ type: 'text', nullable: true })
  arrivalDate!: string | null;

  @Column({ type: 'text', nullable: true })
  departureDate!: string | null;

  @Column({ type: 'numeric', nullable: true })
  price!: number | null;

  /** Beds announced by the landlord, before the rooms are entered. */
  @Column({ type: 'int', nullable: true })
  announcedBeds!: number | null;

  @Column({ type: 'text', default: '' })
  notes!: string;

  @Column({ type: 'jsonb', default: () => "'[]'::jsonb" })
  payments!: HousePayment[];

  @OneToMany(() => RoomEntity, room => room.house, {
    cascade: true,
  })
  rooms!: RoomEntity[];
}
