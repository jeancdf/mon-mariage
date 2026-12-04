import { EventKey, GuestEntity, Kid, Rsvp } from '../guests/guest.entity';

export interface PublicSiteEvent {
  key: EventKey;
  label: string;
}

/** Venue name, address and stay dates ("YYYY-MM-DD", '' while unknown) for the public civil page. */
export interface PublicCivilVenue {
  name: string;
  address: string;
  startsOn: string;
  endsOn: string;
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
    kind: 'guest',
    rsvp: guest.rsvp,
    civilRsvp: guest.civilRsvp ?? 'pending',
  }];
  if (guest.hasPlusOne) {
    people.push({
      id: `${guest.id}__plus_one`,
      name: guest.plusOneName.trim() || 'Accompagnateur',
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
