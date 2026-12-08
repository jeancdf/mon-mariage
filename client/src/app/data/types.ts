export type Rsvp = 'confirmed' | 'pending' | 'declined';
export type GuestCategory = 'maries' | 'famille-moi' | 'famille-elle' | 'amis' | 'amis-moi' | 'amis-elle' | 'temoins' | 'temoins-moi' | 'temoins-elle' | 'enfants';
export type EventKey = 'rehearsal' | 'ceremony' | 'dinner';
export type BedType = 'double' | 'single';
export type AssigneeId = 'marie' | 'elle' | 'famille' | 'prestataire';
export type ThemeKey = 'blanc' | 'nuit' | 'ivoire';
export type OrganizationRole = 'parent' | 'sibling' | 'witness' | 'friend_cousin' | 'other';

export interface Kid {
  id: string;
  name: string;
  age: number | string;
  rsvp?: Rsvp;
  /** Answer to the civil wedding (April). */
  civilRsvp?: Rsvp;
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
  plusOneRsvp?: Rsvp;
  /** The +1's own category, kept from their former entry; missing or null means the household's. */
  plusOneCategory?: GuestCategory | null;
  /** Two witnesses or family members in a couple keep their own entries, each pointing at the other. */
  partnerId?: string | null;
  kids: Kid[];
  /** Religious wedding (July): rsvp, plusOneRsvp and the kids' rsvp are its answers. Missing means invited. */
  invitedReligious?: boolean;
  /** Civil wedding (April), with its own answers. */
  invitedCivil?: boolean;
  civilRsvp?: Rsvp;
  civilPlusOneRsvp?: Rsvp;
  dietary: string;
  events: EventKey[];
  transport: string;
  needsHousing?: boolean;
  /** Day the household plans to arrive (YYYY-MM-DD), from its RSVP; '' when unknown. */
  arrivalDate?: string;
  notes: string;
  inviteToken?: string | null;
  hasInviteLink?: boolean;
  /** The invitation link was sent (by hand or by the MCP agent). */
  invitationSent?: boolean;
  /** When the civil invitation was e-mailed from the Mariage civil page; null until then. */
  civilInvitationSentAt?: string | null;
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

/** Booking, price and practical info of a rented logement (all optional: older houses have none). */
export interface HouseDetails {
  status?: HouseStatus;
  /** Place shared by several logements, shown as a group on Hébergement. */
  site?: string;
  landlord?: string;
  city?: string;
  distance?: string;
  mapsUrl?: string;
  /** YYYY-MM-DD; the departure day is not a night. */
  arrivalDate?: string | null;
  departureDate?: string | null;
  price?: number | null;
  announcedBeds?: number | null;
  notes?: string;
  payments?: HousePayment[];
}

export interface House extends HouseDetails {
  id: string;
  name: string;
  rooms: Room[];
}

export type TableShape = 'round' | 'rect';

export interface TableAssignment {
  guestId: string;
  seat: number;
}

export interface Table {
  id: string;
  name: string;
  seats: number;
  shape: TableShape;
  x: number;
  y: number;
  rotation: number;
  assignments: TableAssignment[];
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

/** Who pays: the couple, or one of the two families. */
export type BudgetPayer = 'couple' | 'famille-moi' | 'famille-elle';

export interface BudgetPayment {
  id: string;
  /** expense: paid (part of) a budget item; reimbursement: money given to another party. */
  kind: 'expense' | 'reimbursement';
  payer: BudgetPayer;
  recipient: BudgetPayer | null;
  itemId: string | null;
  amount: number;
  date: string;
}

export interface BudgetSharing {
  /** Percent of the total paid by the couple; the families split the rest by guests. */
  coupleShare: number;
  /** Overall budget not to exceed, in euros; 0 when not set. */
  targetBudget: number;
  payments: BudgetPayment[];
}

export interface Assignee {
  id: AssigneeId;
  label: string;
  color: string;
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

export interface FinalWeeksAccount {
  id: string;
  guestId: string | null;
  name: string;
  status: string;
  disabled?: boolean;
}
