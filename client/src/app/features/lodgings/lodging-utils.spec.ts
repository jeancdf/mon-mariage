import { HousingCalendar } from '../../data/housing-api.service';
import { House } from '../../data/types';
import {
  bedNeedsByNight, bookedBedsByNight, houseBeds, occupancyByHouse, paymentState, pricePerPersonNight, remainingAmount, stayNights,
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
    expect(paymentState(gite)).toBe('partial');
    expect(paymentState({ ...gite, payments: [] })).toBe('unpaid');
    expect(paymentState({ ...gite, price: null, payments: [] })).toBe('none');
  });

  it('compares beds booked with guests who need one, night by night', () => {
    const calendar: HousingCalendar = {
      weddingDate: '2027-07-16', startDate: '2027-07-15', endDate: '2027-07-18', nights: ['2027-07-16', '2027-07-17'],
      houses: [gite, { id: 'h3', name: 'Option', rooms: [], announcedBeds: 8, status: 'option' }],
      people: [
        ...Array.from({ length: 6 }, (_, index) => ({ id: `g${index}`, name: `Invité ${index}`, rsvp: 'confirmed', needsHousing: true, arrivalDate: null, departureDate: null })),
        { id: 'gx', name: 'Absent', rsvp: 'declined', needsHousing: true, arrivalDate: null, departureDate: null },
        { id: 'gp', name: 'Placé sans demande', rsvp: 'confirmed', needsHousing: false, arrivalDate: null, departureDate: null },
      ] as unknown as HousingCalendar['people'],
      assignments: [{ guestId: 'g1', roomId: 'r1', night: '2027-07-16' }, { guestId: 'gp', roomId: 'r2', night: '2027-07-16' }],
    };
    expect(occupancyByHouse(calendar).get('h1')?.get('2027-07-16')).toBe(2);
    expect(bookedBedsByNight(calendar).get('2027-07-16')).toBe(5);
    expect(bookedBedsByNight(calendar).get('2027-07-17')).toBe(0);
    expect(bedNeedsByNight(calendar).get('2027-07-16')).toBe(7);
    expect(bedNeedsByNight(calendar).get('2027-07-17')).toBe(6);
  });
});
