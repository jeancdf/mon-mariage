import { House, HouseStatus } from '../../data/types';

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

export const pricePerPersonNight = (house: House): number | null => {
  const beds = houseBeds(house);
  const nights = houseNights(house).length;
  return house.price && beds && nights ? house.price / beds / nights : null;
};

export const paidAmount = (house: House): number =>
  (house.payments ?? []).filter(payment => payment.paid).reduce((sum, payment) => sum + payment.amount, 0);

export const remainingAmount = (house: House): number => Math.max(0, (house.price ?? 0) - paidAmount(house));

export const HOUSE_STATUS_LABELS: Record<HouseStatus, string> = { booked: 'Loué', owned: 'À nous', option: 'À l’étude' };

export const fmtMoney = (amount: number): string =>
  new Intl.NumberFormat('fr-FR', { style: 'currency', currency: 'EUR', maximumFractionDigits: Number.isInteger(amount) ? 0 : 2 }).format(amount);

const day = (date: string): Date => new Date(`${date}T12:00:00Z`);

/** "ven. 10 juil." */
export const fmtDay = (date: string): string =>
  day(date).toLocaleDateString('fr-FR', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });

export const fmtStay = (house: House): string => {
  const nights = houseNights(house).length;
  if (!nights) return 'Dates à renseigner';
  return `${fmtDay(house.arrivalDate!)} → ${fmtDay(house.departureDate!)} · ${nights} nuit${nights > 1 ? 's' : ''}`;
};

