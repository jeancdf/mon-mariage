import { Column, Entity, ManyToOne, PrimaryColumn } from 'typeorm';
import { CivilRoomEntity } from './civil-room.entity';

/** One person at the civil wedding: their room for the whole stay, and when they come and go. */
@Entity({ name: 'civil_stays' })
export class CivilStayEntity {
  /** Guest person id, as produced by guestPeople (guest, +1 or child). */
  @PrimaryColumn({ type: 'text' })
  personId!: string;

  @ManyToOne(() => CivilRoomEntity, { onDelete: 'SET NULL', nullable: true })
  room!: CivilRoomEntity | null;

  @Column({ type: 'uuid', nullable: true })
  roomId!: string | null;

  /** Local wall-clock time at the venue, "YYYY-MM-DDTHH:mm". */
  @Column({ type: 'text', nullable: true })
  arrivalAt!: string | null;

  @Column({ type: 'text', nullable: true })
  departureAt!: string | null;

  /** Invited but sleeps at home (a local): never in a room, and not counted as waiting for one. */
  @Column({ type: 'boolean', default: false })
  offsite!: boolean;
}
