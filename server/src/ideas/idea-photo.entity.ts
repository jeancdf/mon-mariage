import { Column, CreateDateColumn, Entity, ManyToOne, PrimaryGeneratedColumn } from 'typeorm';
import { IdeaEntity } from './idea.entity';

/** A photo of an idea, kept in the database like the civil room photos. The first one is the card's cover. */
@Entity({ name: 'idea_photos' })
export class IdeaPhotoEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @ManyToOne(() => IdeaEntity, { onDelete: 'CASCADE', nullable: false })
  idea!: IdeaEntity;

  @Column({ type: 'uuid' })
  ideaId!: string;

  /** Detected from the file's first bytes, never taken from the client. */
  @Column({ type: 'text' })
  contentType!: string;

  @Column({ type: 'bytea' })
  data!: Buffer;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt!: Date;
}
