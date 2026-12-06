import { GuestEntity, Kid, Rsvp } from './guest.entity';

type Household = Pick<GuestEntity, 'id' | 'firstName' | 'lastName' | 'category' | 'rsvp' | 'hasPlusOne' | 'plusOneName' | 'plusOneRsvp' | 'kids' | 'needsHousing'>
  & Partial<Pick<GuestEntity, 'invitedReligious' | 'invitedCivil' | 'civilRsvp' | 'civilPlusOneRsvp' | 'plusOneCategory' | 'partnerId'>>;

function people(guest: Household, rsvp: Rsvp, plusOneRsvp: Rsvp, kidRsvp: (kid: Kid) => Rsvp) {
  const person = (id: string, firstName: string, lastName: string, rsvp: Rsvp, isPlusOne = false, isKid = false) => ({
    id, firstName, lastName, rsvp, isPlusOne, isKid, parentGuestId: guest.id,
    category: isKid ? 'enfants' as const : isPlusOne ? guest.plusOneCategory ?? guest.category : guest.category,
    needsHousing: Boolean(guest.needsHousing),
  });
  return [
    // A linked partner (two witnesses or family members on their own lines) rides on the guest's own person.
    { ...person(guest.id, guest.firstName, guest.lastName, rsvp), ...(guest.partnerId ? { partnerId: guest.partnerId } : {}) },
    ...(guest.hasPlusOne ? [person(`${guest.id}__plus_one`, guest.plusOneName || `+1 ${guest.firstName}`, '', plusOneRsvp, true)] : []),
    ...(guest.kids ?? []).filter(kid => kid.name.trim()).map(kid => person(kid.id, kid.name, guest.lastName, kidRsvp(kid), false, true)),
  ];
}

/**
 * People of a household invited to the religious wedding (July), expanded identically for
 * counts, room occupants and cleanup. Seating, housing, budget and dashboard use this list.
 */
export function guestPeople(guest: Household) {
  if (guest.invitedReligious === false) return [];
  return people(guest, guest.rsvp, guest.plusOneRsvp ?? guest.rsvp, kid => kid.rsvp ?? guest.rsvp);
}

/** People of a household invited to the civil wedding (April), with their civil answers. */
export function civilPeople(guest: Household) {
  if (!guest.invitedCivil) return [];
  const rsvp = guest.civilRsvp ?? 'pending';
  return people(guest, rsvp, guest.civilPlusOneRsvp ?? rsvp, kid => kid.civilRsvp ?? rsvp);
}

// One wedding, small write volume: serialize person/placement changes across instances.
// Acquired inside the same transaction as all affected rows.
export const GUEST_PLACEMENT_LOCK = 728_431_003;
