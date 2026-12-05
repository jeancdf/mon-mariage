import { Column, Entity, PrimaryColumn, UpdateDateColumn } from 'typeorm';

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
export type BedType = 'double' | 'single';
export type AssigneeId = 'marie' | 'elle' | 'famille' | 'prestataire';
export type ThemeKey = 'blanc' | 'nuit' | 'ivoire';
export type OrganizationRole = 'parent' | 'sibling' | 'witness' | 'friend_cousin' | 'other';

export interface Kid {
  id: string;
  name: string;
  age: number | string;
}

export interface Guest {
  id: string;
  firstName: string;
  lastName: string;
  email: string;
  organizationRole: OrganizationRole;
  category: GuestCategory;
  rsvp: Rsvp;
  hasPlusOne: boolean;
  plusOneName: string;
  kids: Kid[];
  dietary: string;
  events: EventKey[];
  transport: string;
  notes: string;
}

export interface Room {
  id: string;
  name: string;
  bedType: BedType;
  beds: number;
  guestIds: string[];
}

/** booked: rented; owned: ours, nothing to pay; option: still being considered. */
export type HouseStatus = 'booked' | 'owned' | 'option';

export interface HousePayment {
  id: string;
  label: string;
  amount: number;
  paid: boolean;
}

/** What the organisers note about a rented logement: booking, price, payments, practical info. */
export interface HouseDetails {
  status: HouseStatus;
  site: string;
  landlord: string;
  city: string;
  distance: string;
  mapsUrl: string;
  arrivalDate: string | null;
  departureDate: string | null;
  price: number | null;
  announcedBeds: number | null;
  notes: string;
  payments: HousePayment[];
}

export interface House extends HouseDetails {
  id: string;
  name: string;
  rooms: Room[];
}

export interface Table {
  id: string;
  name: string;
  seats: number;
  guestIds: string[];
}

export interface Task {
  id: string;
  label: string;
  done: boolean;
  assignee: AssigneeId;
  dueDate: string;
}

export interface TodoGroup {
  id: string;
  title: string;
  tasks: Task[];
}

export interface BudgetItem {
  id: string;
  label: string;
  amount: number;
  date: string;
}

export interface BudgetCategory {
  id: string;
  name: string;
  estimated: number;
  items: BudgetItem[];
}

export interface Budget {
  categories: BudgetCategory[];
}

export type VendorCategoryKey =
  | 'traiteur'
  | 'photographe'
  | 'videaste'
  | 'dj'
  | 'musique'
  | 'fleuriste'
  | 'location-vaisselle'
  | 'decoration'
  | 'coiffure-maquillage'
  | 'voiture'
  | 'officiant';

export type VendorStatus =
  | 'a-contacter'
  | 'contacte'
  | 'devis-demande'
  | 'devis-recu'
  | 'reserve'
  | 'acompte-paye'
  | 'solde-paye'
  | 'ecarte';

export type VendorDetails = Record<string, string | number | boolean>;

export interface Vendor {
  id: string;
  category: VendorCategoryKey;
  name: string;
  contactName: string;
  phone: string;
  email: string;
  website: string;
  instagram: string;
  address: string;
  priceEstimate: number;
  priceFinal: number;
  depositAmount: number;
  depositPaid: boolean;
  balanceDueDate: string;
  status: VendorStatus;
  meetingDate: string;
  contractSigned: boolean;
  contractUrl: string;
  rating: number;
  notes: string;
  details: VendorDetails;
}

export interface PlannerState {
  guests: Guest[];
  houses: House[];
  tables: Table[];
  budget: Budget;
  todos: TodoGroup[];
  theme: ThemeKey;
  vendors?: Vendor[];
}

@Entity({ name: 'planner_states' })
export class PlannerStateEntity {
  @PrimaryColumn({ type: 'text' })
  id!: string;

  @Column({ type: 'jsonb' })
  state!: PlannerState;

  @UpdateDateColumn()
  updatedAt!: Date;
}
