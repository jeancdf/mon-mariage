import { House } from '../../data/types';
import {
  houseBeds, pricePerPersonNight, remainingAmount, stayNights,
} from './lodging-utils';

const gite: House = {
  id: 'h1', name: 'Gîte', rooms: [{ id: 'r1', name: 'Ch. 1', bedType: 'double', beds: 1, guestIds: [] }, { id: 'r2', name: 'Ch. 2', bedType: 'single', beds: 3, guestIds: [] }],
  arrivalDate: '2027-07-10', departureDate: '2027-07-17', price: 790,
  payments: [{ id: 'p1', label: 'Acompte', amount: 197.5, paid: true }, { id: 'p2', label: 'Solde', amount: 592.5, paid: false }],
};

describe('lodging utils', () => {
  it('counts nights without the departure day', () => {
    expect(stayNights('2027-07-10', '2027-07-17')).toHaveLength(7);
    expect(stayNights('2027-07-14', '2027-07-14')).toEqual([]);
    expect(stayNights(null, '2027-07-14')).toEqual([]);
  });

  it('counts beds from rooms, else from the announced number', () => {
    expect(houseBeds(gite)).toBe(5);
    expect(houseBeds({ id: 'h2', name: 'Grange', rooms: [], announcedBeds: 4 })).toBe(4);
  });

  it('computes price per person per night and what is left to pay', () => {
    expect(pricePerPersonNight(gite)).toBeCloseTo(790 / 5 / 7);
    expect(remainingAmount(gite)).toBe(592.5);
  });
});
