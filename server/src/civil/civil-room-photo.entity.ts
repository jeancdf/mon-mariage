import { Column, CreateDateColumn, Entity, ManyToOne, PrimaryGeneratedColumn } from 'typeorm';
import { CivilRoomEntity } from './civil-room.entity';

/** A photo of a civil wedding room, kept in the database so the public repository holds no picture of the venue. */
@Entity({ name: 'civil_room_photos' })
export class CivilRoomPhotoEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @ManyToOne(() => CivilRoomEntity, { onDelete: 'CASCADE', nullable: false })
  room!: CivilRoomEntity;

  @Column({ type: 'uuid' })
  roomId!: string;

  /** Detected from the file's first bytes, never taken from the client. */
  @Column({ type: 'text' })
  contentType!: string;

  @Column({ type: 'bytea' })
  data!: Buffer;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt!: Date;
}
