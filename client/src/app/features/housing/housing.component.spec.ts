import { TestBed } from '@angular/core/testing';
import { HousingComponent } from './housing.component';
import { HousingApiService, HousingCalendar } from '../../data/housing-api.service';
import { AuthService } from '../../auth/auth.service';
import { ToastService } from '../../shared/toast.service';

describe('Housing calendar', () => {
  const calendar: HousingCalendar = {
    weddingDate: '2027-07-16', startDate: '2027-07-09', endDate: '2027-07-18',
    nights: ['2027-07-14', '2027-07-15', '2027-07-16', '2027-07-17'],
    houses: [{ id: 'house', name: 'Maison', rooms: [
      { id: 'prep', name: 'Préparation', beds: 1, bedType: 'single', guestIds: [] },
      { id: 'wedding', name: 'Mariage', beds: 1, bedType: 'double', guestIds: [] },
    ] }],
    people: [{ id: 'guest', firstName: 'Camille', lastName: 'Martin', category: 'amis', rsvp: 'confirmed',
      parentGuestId: 'guest', isPlusOne: false, isKid: false, needsHousing: true,
      arrivalDate: '2027-07-15', departureDate: '2027-07-17' }],
    assignments: [
      { guestId: 'guest', roomId: 'prep', night: '2027-07-15' },
      { guestId: 'guest', roomId: 'wedding', night: '2027-07-16' },
    ],
  };
  let component: HousingComponent;
  let assignGuest: ReturnType<typeof vi.fn>;
  let createHouse: ReturnType<typeof vi.fn>;
  let createRoom: ReturnType<typeof vi.fn>;
  let deleteRoom: ReturnType<typeof vi.fn>;
  let deleteHouse: ReturnType<typeof vi.fn>;
  beforeEach(async () => {
    assignGuest = vi.fn().mockRejectedValue({ error: { message: 'Chambre complète.' } });
    createHouse = vi.fn().mockResolvedValue(structuredClone(calendar.houses));
    createRoom = vi.fn().mockResolvedValue(structuredClone(calendar.houses));
    deleteRoom = vi.fn().mockResolvedValue([{ ...structuredClone(calendar.houses[0]), rooms: [structuredClone(calendar.houses[0].rooms[0])] }]);
    deleteHouse = vi.fn().mockResolvedValue([]);
    TestBed.configureTestingModule({ providers: [
      { provide: HousingApiService, useValue: { loadCalendar: async () => structuredClone(calendar), assignGuest, createHouse, createRoom, deleteRoom, deleteHouse } },
      { provide: AuthService, useValue: { can: () => true } },
      { provide: ToastService, useValue: { success: vi.fn(), error: vi.fn() } },
    ] });
    component = TestBed.runInInjectionContext(() => new HousingComponent());
    await Promise.resolve();
  });

  it('shows the wedding night by default and the actual room on each preparation night', () => {
    expect(component.selectedNight()).toBe('2027-07-16');
    expect(component.houses()[0].rooms[1].guestIds).toEqual(['guest']);
    component.selectNight('2027-07-15');
    expect(component.houses()[0].rooms[0].guestIds).toEqual(['guest']);
    expect(component.houses()[0].rooms[1].guestIds).toEqual([]);
    expect(component.roomForNight('guest', '2027-07-16')).toBe('Maison · Mariage');
  });

  it('sums up owned, rented and considered logements, and only charges rented ones', () => {
    const owned = { id: 'grange', name: 'La Grange', status: 'owned' as const, price: null, rooms: [] };
    const rented = { id: 'mas', name: 'Mas', status: 'booked' as const, price: 1900, payments: [{ id: 'p', label: 'Acompte', amount: 1200, paid: true }], rooms: [] };
    const option = { id: 'gite', name: 'Gîte', status: 'option' as const, price: 1500, rooms: [] };
    component.calendar.set({ ...calendar, houses: [owned, rented, option] });
    expect(component.houses().map(house => house.id)).toEqual(['grange', 'mas']);
    expect(component.optionHouses().map(house => house.id)).toEqual(['gite']);
    expect(component.lodgingStats()).toEqual({ summary: '1 à nous · 1 loué · 1 à l’étude', rentedPrice: 1900, rentedPaid: 1200 });
    expect(component.costLabel(owned)).toBe('Gratuit');
    expect(component.costLabel({ ...owned, price: 60 })).toBe('60\u00a0€ de frais');
    expect(component.costLabel(rented)).toBe('1 900 €');
  });

  it('groups logements by site with our own houses first in a fixed order', () => {
    const house = (id: string, name: string, status: 'owned' | 'booked', site = '') => ({ id, name, status, site, rooms: [] });
    component.calendar.set({ ...calendar, houses: [
      house('gamel-gite', 'Gîte de Gamel', 'booked', 'Gamel'),
      house('chenes', 'Maison des Chênes', 'owned'),
      house('couvent', 'Couvent – Gîte', 'booked', 'Couvent'),
      house('grange', 'La Grange', 'owned'),
      house('loose', 'Camping', 'booked'),
      house('gamel-cabane', 'Cabane de Gamel', 'booked', 'Gamel'),
      house('grande', 'Grande Maison', 'owned'),
      house('poterne', 'La Poterne', 'owned'),
    ] });
    expect(component.houseGroups().map(group => [group.title, group.houses.map(item => item.id)])).toEqual([
      ['Nos maisons', ['grande', 'poterne', 'grange', 'chenes']],
      ['Gamel', ['gamel-gite', 'gamel-cabane']],
      ['Couvent', ['couvent']],
      ['Autres logements', ['loose']],
    ]);
  });

  it('does not count arrivals before their stay or on the checkout night as needing beds', () => {
    component.calendar.set({ ...calendar, assignments: [] });
    component.selectNight('2027-07-14');
    expect(component.requestedGuests()).toEqual([]);
    component.selectNight('2027-07-15');
    expect(component.requestedGuests()).toHaveLength(1);
    component.selectNight('2027-07-17');
    expect(component.requestedGuests()).toEqual([]);
    expect(component.roomForNight('guest', '2027-07-17')).toBe('Hors séjour');
  });

  it('retains the itinerary when a period reservation fails', async () => {
    component.selectPerson('guest');
    component.selectedRoomId = 'wedding';
    component.assignmentFrom = '2027-07-15';
    component.assignmentUntil = '2027-07-17';
    await component.assignSelection();
    expect(assignGuest).toHaveBeenCalledWith('guest', 'wedding', '2027-07-15', '2027-07-17');
    expect(component.calendar()?.assignments).toEqual(calendar.assignments);
    expect(component.assigning()).toBe(false);
  });

  it('removes only the displayed night with the room remove action', async () => {
    component.selectNight('2027-07-15');
    await component.unassignGuest('guest');
    expect(assignGuest).toHaveBeenCalledWith('guest', null, '2027-07-15', '2027-07-16');
  });

  it('opens a person on the displayed night with their current room preselected', () => {
    component.selectPerson('guest');
    expect(component.selectedPerson()?.firstName).toBe('Camille');
    expect(component.selectedRoomId).toBe('wedding');
    expect(component.assignmentFrom).toBe('2027-07-16');
    expect(component.assignmentUntil).toBe('2027-07-17');
    component.closePerson();
    expect(component.selectedPerson()).toBeUndefined();
  });

  it('steps between nights and stops at the ends of the calendar', () => {
    expect(component.previousNight()).toBe('2027-07-15');
    expect(component.nextNight()).toBe('2027-07-17');
    component.selectNight('2027-07-14');
    expect(component.previousNight()).toBeUndefined();
    component.selectNight('2027-07-17');
    expect(component.nextNight()).toBeUndefined();
  });

  it('lists everyone without a bed by default', () => {
    component.calendar.set({ ...calendar, assignments: [] });
    component.selectNight('2027-07-15');
    expect(component.housingFilter()).toBe('all');
    expect(component.unassignedGuests().map(guest => guest.id)).toEqual(['guest']);
  });

  it('clears selectedRoomId when the selected room or its house is deleted', async () => {
    component.selectPerson('guest');
    expect(component.selectedRoomId).toBe('wedding');

    component.requestDeleteRoom(calendar.houses[0].rooms[1]);
    await component.confirmDeleteRoom();
    expect(deleteRoom).toHaveBeenCalledWith('wedding');
    expect(component.selectedRoomId).toBe('');

    component.selectedRoomId = 'prep';
    component.requestDeleteHouse(calendar.houses[0]);
    await component.confirmDeleteHouse();
    expect(deleteHouse).toHaveBeenCalledWith('house');
    expect(component.selectedRoomId).toBe('');
  });

  it('refreshes selectedRoomId when switching nights and resets roomForm in openAddRoom', () => {
    component.selectPerson('guest');
    expect(component.selectedRoomId).toBe('wedding');
    component.selectNight('2027-07-15');
    expect(component.selectedRoomId).toBe('prep');
    component.selectNight('2027-07-17');
    expect(component.selectedRoomId).toBe('');

    component.roomForm = { name: 'Ancien nom', bedType: 'single', beds: 3 };
    component.openAddRoom('house');
    expect(component.addingRoomFor).toBe('house');
    expect(component.roomForm).toEqual({ name: '', bedType: 'double', beds: 1 });
  });

  it('prevents concurrent house and room creation while in flight', async () => {
    let resolveHouse!: (value: typeof calendar.houses) => void;
    createHouse.mockImplementation(() => new Promise(resolve => { resolveHouse = resolve; }));
    component.houseName = 'Annexe';
    const first = component.addHouse();
    expect(component.addingHouse()).toBe(true);
    await component.addHouse();
    expect(createHouse).toHaveBeenCalledTimes(1);
    resolveHouse(calendar.houses);
    await first;
    expect(component.addingHouse()).toBe(false);

    let resolveRoom!: (value: typeof calendar.houses) => void;
    createRoom.mockImplementation(() => new Promise(resolve => { resolveRoom = resolve; }));
    component.roomForm = { name: 'Bleue', bedType: 'double', beds: 1 };
    const firstRoom = component.addRoom('house');
    expect(component.addingRoom()).toBe(true);
    await component.addRoom('house');
    expect(createRoom).toHaveBeenCalledTimes(1);
    resolveRoom(calendar.houses);
    await firstRoom;
    expect(component.addingRoom()).toBe(false);
  });
});
