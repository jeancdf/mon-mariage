import { Column, Entity, PrimaryGeneratedColumn } from 'typeorm';

/** The civil wedding venue. One row; real details live in the database, not in the code. */
@Entity({ name: 'civil_venue' })
export class CivilVenueEntity {
  @PrimaryGeneratedColumn()
  id!: number;

  @Column({ type: 'text' })
  name!: string;

  @Column({ type: 'text', default: '' })
  address!: string;

  @Column({ type: 'text', default: '' })
  notes!: string;
}
