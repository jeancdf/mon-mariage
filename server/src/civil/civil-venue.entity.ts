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

  /** First and last day of the stay, "YYYY-MM-DD", or empty while unknown. */
  @Column({ type: 'text', default: '' })
  startsOn!: string;

  @Column({ type: 'text', default: '' })
  endsOn!: string;

  /** Where the ceremony takes place, as guests read it: "Mairie de Villeneuve-sur-Yonne". */
  @Column({ type: 'text', default: '' })
  townHall!: string;

  /** Time of the ceremony, "HH:mm", or empty while unknown. */
  @Column({ type: 'text', default: '' })
  ceremonyTime!: string;

  /** Time the cocktail starts at the venue after the ceremony, "HH:mm", or empty while unknown. */
  @Column({ type: 'text', default: '' })
  cocktailTime!: string;

  /** Last day to answer the invitation, "YYYY-MM-DD", or empty. */
  @Column({ type: 'text', default: '' })
  rsvpDeadline!: string;
}
