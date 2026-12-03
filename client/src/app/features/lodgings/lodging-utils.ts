import { HousingCalendar } from '../../data/housing-api.service';
import { House } from '../../data/types';

export type PaymentState = 'none' | 'unpaid' | 'partial' | 'paid';

export const PAYMENT_LABELS: Record<PaymentState, string> = {
  none: 'Prix à renseigner',
  unpaid: 'Rien payé',
  partial: 'Acompte versé',
  paid: 'Payé',
};

/** Beds from the rooms entered on Hébergement, or the landlord's announced count before that. */
export const houseBeds = (house: House): number =>
  house.rooms.reduce((sum, room) => sum + room.beds * (room.bedType === 'double' ? 2 : 1), 0) || house.announcedBeds || 0;

const nextDay = (date: string): string => {
  const value = new Date(`${date}T12:00:00Z`);
  value.setUTCDate(value.getUTCDate() + 1);
  return value.toISOString().slice(0, 10);
};

/** Nights from the arrival day up to the day before departure. */
export const stayNights = (arrival: string | null | undefined, departure: string | null | undefined): string[] => {
  const nights: string[] = [];
  if (!arrival || !departure) return nights;
  for (let night = arrival; night < departure && nights.length < 366; night = nextDay(night)) nights.push(night);
  return nights;
};

export const houseNights = (house: House): string[] => stayNights(house.arrivalDate, house.departureDate);

/** A house without booking dates is counted as available every night. */
export const coversNight = (house: House, night: string): boolean =>
  !house.arrivalDate || !house.departureDate || (house.arrivalDate <= night && night < house.departureDate);

export const pricePerPersonNight = (house: House): number | null => {
  const beds = houseBeds(house);
  const nights = houseNights(house).length;
  return house.price && beds && nights ? house.price / beds / nights : null;
};

export const paidAmount = (house: House): number =>
  (house.payments ?? []).filter(payment => payment.paid).reduce((sum, payment) => sum + payment.amount, 0);

export const remainingAmount = (house: House): number => Math.max(0, (house.price ?? 0) - paidAmount(house));

export const paymentState = (house: House): PaymentState => {
  const paid = paidAmount(house);
  if (!house.price) return paid ? 'partial' : 'none';
  if (paid >= house.price) return 'paid';
  return paid > 0 ? 'partial' : 'unpaid';
};

export const isBooked = (house: House): boolean => house.status !== 'option';

/** People placed in each house, per night. */
export const occupancyByHouse = (calendar: HousingCalendar): Map<string, Map<string, number>> => {
  const houseOfRoom = new Map(calendar.houses.flatMap(house => house.rooms.map(room => [room.id, house.id] as const)));
  const occupancy = new Map<string, Map<string, number>>();
  for (const assignment of calendar.assignments) {
    const houseId = houseOfRoom.get(assignment.roomId);
    if (!houseId) continue;
    const nights = occupancy.get(houseId) ?? new Map<string, number>();
    nights.set(assignment.night, (nights.get(assignment.night) ?? 0) + 1);
    occupancy.set(houseId, nights);
  }
  return occupancy;
};

/** Guests already placed that night, plus those who asked for a bed and are there (not declined). */
export const bedNeedsByNight = (calendar: HousingCalendar): Map<string, number> => new Map(calendar.nights.map(night => {
  const placed = new Set(calendar.assignments.filter(item => item.night === night).map(item => item.guestId));
  return [night, calendar.people.filter(person => placed.has(person.id) || (person.needsHousing && person.rsvp !== 'declined'
    && (!person.arrivalDate || person.arrivalDate <= night) && (!person.departureDate || night < person.departureDate))).length];
}));

/** Beds of booked houses available each night. */
export const bookedBedsByNight = (calendar: HousingCalendar): Map<string, number> => new Map(calendar.nights.map(night => [night,
  calendar.houses.filter(house => isBooked(house) && coversNight(house, night)).reduce((sum, house) => sum + houseBeds(house), 0),
]));

export const fmtMoney = (amount: number): string =>
  new Intl.NumberFormat('fr-FR', { style: 'currency', currency: 'EUR', maximumFractionDigits: Number.isInteger(amount) ? 0 : 2 }).format(amount);

const day = (date: string): Date => new Date(`${date}T12:00:00Z`);

/** "ven. 10" for the night columns. */
export const fmtNight = (date: string): string =>
  day(date).toLocaleDateString('fr-FR', { weekday: 'short', day: 'numeric', timeZone: 'UTC' });

/** "ven. 10 juil." */
export const fmtDay = (date: string): string =>
  day(date).toLocaleDateString('fr-FR', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });

export const fmtStay = (house: House): string => {
  const nights = houseNights(house).length;
  if (!nights) return 'Dates à renseigner';
  return `${fmtDay(house.arrivalDate!)} → ${fmtDay(house.departureDate!)} · ${nights} nuit${nights > 1 ? 's' : ''}`;
};

export const houseWhere = (house: House): string => [house.landlord, house.city].filter(Boolean).join(' · ');
