import { Column, Entity, PrimaryGeneratedColumn } from 'typeorm';

export type Rsvp = 'confirmed' | 'pending' | 'declined';
export type GuestCategory =
  | 'maries'
  | 'famille-moi'
  | 'famille-elle'
  | 'amis'
  | 'amis-moi'
  | 'amis-elle'
  | 'temoins'
  | 'temoins-moi'
  | 'temoins-elle'
  | 'enfants';
export type EventKey = 'rehearsal' | 'ceremony' | 'dinner';
export type OrganizationRole = 'parent' | 'sibling' | 'witness' | 'friend_cousin' | 'other';

export interface Kid {
  id: string;
  name: string;
  age: number | string;
  rsvp?: Rsvp;
  civilRsvp?: Rsvp;
}

@Entity({ name: 'guests' })
export class GuestEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'text' })
  firstName!: string;

  @Column({ type: 'text', default: '' })
  lastName!: string;

  @Column({ type: 'text', default: '' })
  email!: string;

  @Column({ type: 'text', default: 'other' })
  organizationRole!: OrganizationRole;

  @Column({ type: 'text' })
  category!: GuestCategory;

  @Column({ type: 'text', default: 'pending' })
  rsvp!: Rsvp;

  @Column({ type: 'boolean', default: false })
  hasPlusOne!: boolean;

  @Column({ type: 'text', default: '' })
  plusOneName!: string;

  @Column({ type: 'text', default: 'pending' })
  plusOneRsvp!: Rsvp;

  /** The +1's own category, kept from their former entry when they became the +1; null means the household's. */
  @Column({ type: 'text', nullable: true })
  plusOneCategory!: GuestCategory | null;

  /** Two witnesses or family members in a couple keep their own entries, each pointing at the other. */
  @Column({ type: 'text', nullable: true })
  partnerId!: string | null;

  @Column({ type: 'jsonb', default: () => "'[]'::jsonb" })
  kids!: Kid[];

  /** Religious wedding (July). The rsvp, plusOneRsvp and kid rsvp fields hold its answers. */
  @Column({ type: 'boolean', default: true })
  invitedReligious!: boolean;

  /** Civil wedding (April), with its own answers. */
  @Column({ type: 'boolean', default: false })
  invitedCivil!: boolean;

  @Column({ type: 'text', default: 'pending' })
  civilRsvp!: Rsvp;

  @Column({ type: 'text', default: 'pending' })
  civilPlusOneRsvp!: Rsvp;

  @Column({ type: 'text', default: '' })
  dietary!: string;

  @Column({ type: 'jsonb', default: () => "'[]'::jsonb" })
  events!: EventKey[];

  @Column({ type: 'text', default: '' })
  transport!: string;

  @Column({ type: 'boolean', default: false })
  needsHousing!: boolean;

  /** Day the household plans to arrive (YYYY-MM-DD), given in the RSVP; '' when unknown. */
  @Column({ type: 'text', default: '' })
  arrivalDate!: string;

  @Column({ type: 'text', default: '' })
  notes!: string;

  /** The invitation link was sent to the household (marked by hand or by the MCP agent that sends it). */
  @Column({ type: 'boolean', default: false })
  invitationSent!: boolean;

  /** When the civil wedding invitation was e-mailed to this entry; null until then. */
  @Column({ type: 'timestamptz', nullable: true })
  civilInvitationSentAt!: Date | null;

  @Column({ type: 'text', unique: true, nullable: true })
  inviteToken!: string | null;

  @Column({ type: 'timestamptz', nullable: true })
  inviteTokenCreatedAt!: Date | null;
}
