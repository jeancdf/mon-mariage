import { EventKey, GuestEntity, Kid, Rsvp } from '../guests/guest.entity';

export interface PublicSiteEvent {
  key: EventKey;
  label: string;
}

/** Venue name, address, stay dates ("YYYY-MM-DD", '' while unknown) and ceremony details for the public civil pages. */
export interface PublicCivilVenue {
  name: string;
  address: string;
  startsOn: string;
  endsOn: string;
  townHall: string;
  /** "HH:mm", or '' while unknown. */
  ceremonyTime: string;
  /** Start of the cocktail at the venue, "HH:mm", or ''. */
  cocktailTime: string;
  /** "YYYY-MM-DD", or ''. */
  rsvpDeadline: string;
}

/** What a household's civil invitation adds to the venue: the rooms its people sleep in. */
export interface PublicCivilInvitation {
  rooms: { name: string; building: string; floor: string; photoUrl: string | null }[];
}

export interface PublicSiteInfo {
  coupleNames: string[];
  weddingDate: string;
  weddingPlace: string;
  timeZone: string;
  daysRemaining: number;
  events: PublicSiteEvent[];
}

export interface PublicRsvpPerson {
  id: string;
  name: string;
  /** What the invitation calls them: the guest's first name, a +1's first word, a kid's name; '' when unknown. */
  firstName: string;
  kind: 'guest' | 'plusOne' | 'kid';
  rsvp: Rsvp;
  /** Answer for the civil wedding; only meaningful when the household is invited to it. */
  civilRsvp: Rsvp;
}

export interface PublicRsvpHousehold {
  guestId: string;
  invitedReligious: boolean;
  invitedCivil: boolean;
  people: PublicRsvpPerson[];
  events: EventKey[];
  dietary: string;
  transport: string;
  needsHousing: boolean;
  arrivalDate: string;
}

export const PUBLIC_EVENT_LABELS: Record<EventKey, string> = {
  rehearsal: 'Répétition',
  ceremony: 'Cérémonie',
  dinner: 'Dîner',
};

export const toPublicHousehold = (guest: GuestEntity): PublicRsvpHousehold => {
  const people: PublicRsvpPerson[] = [{
    id: guest.id,
    name: `${guest.firstName} ${guest.lastName}`.trim(),
    firstName: guest.firstName.trim(),
    kind: 'guest',
    rsvp: guest.rsvp,
    civilRsvp: guest.civilRsvp ?? 'pending',
  }];
  if (guest.hasPlusOne) {
    people.push({
      id: `${guest.id}__plus_one`,
      name: guest.plusOneName.trim() || 'Accompagnateur',
      // The +1 is stored as one full name ("Laure de Prémonville").
      firstName: guest.plusOneName.trim().split(/\s+/)[0],
      kind: 'plusOne',
      rsvp: guest.plusOneRsvp ?? 'pending',
      civilRsvp: guest.civilPlusOneRsvp ?? 'pending',
    });
  }
  for (const kid of guest.kids ?? []) {
    const name = String(kid.name ?? '').trim();
    if (!name) continue;
    people.push({
      id: kid.id,
      name,
      firstName: name,
      kind: 'kid',
      rsvp: (kid as Kid).rsvp ?? 'pending',
      civilRsvp: (kid as Kid).civilRsvp ?? 'pending',
    });
  }
  return {
    guestId: guest.id,
    invitedReligious: guest.invitedReligious !== false,
    invitedCivil: Boolean(guest.invitedCivil),
    people,
    events: Array.isArray(guest.events) ? guest.events : [],
    dietary: guest.dietary ?? '',
    transport: guest.transport ?? '',
    needsHousing: Boolean(guest.needsHousing),
    arrivalDate: guest.arrivalDate ?? '',
  };
};
