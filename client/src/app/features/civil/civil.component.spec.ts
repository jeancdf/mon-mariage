import { TestBed } from '@angular/core/testing';
import { CivilComponent } from './civil.component';
import { CivilApiService, CivilState } from '../../data/civil-api.service';
import { GuestApiService } from '../../data/guest-api.service';
import { AuthService } from '../../auth/auth.service';
import { ToastService } from '../../shared/toast.service';
import { GuestPerson } from '../../shared/wedding-utils';

const person = (id: string, firstName: string): GuestPerson => ({
  id, firstName, lastName: 'Martin', category: 'amis', rsvp: 'confirmed', parentGuestId: id, isPlusOne: false, isKid: false,
});

describe('Civil wedding page', () => {
  const state: CivilState = {
    venue: {
      name: 'Lieu', address: '1 rue du Test', notes: '', startsOn: '2027-04-23', endsOn: '2027-04-25',
      townHall: '', ceremonyTime: '', cocktailTime: '', rsvpDeadline: '',
    },
    rooms: [
      { id: 'r1', building: 'Maison', name: 'Chambre 1', floor: '', bedType: 'double', beds: 1, bedding: '', ambiance: 'calme',
        photos: [{ id: 'p1', url: '/api/civil/photos/p1' }, { id: 'p2', url: '/api/civil/photos/p2' }] },
      { id: 'r2', building: 'Chalets', name: 'Chalet 1', floor: '', bedType: 'single', beds: 1, bedding: 'Canapé-lit', ambiance: '', photos: [] },
    ],
    stays: [
      { personId: 'a', roomId: 'r1', arrivalAt: '2027-06-12T16:00', departureAt: '2027-06-14T11:00', offsite: false },
      { personId: 'b', roomId: 'r2', arrivalAt: '2027-06-13T09:30', departureAt: null, offsite: false },
    ],
    people: [person('a', 'Anna'), person('b', 'Basile'), person('c', 'Chloé')],
  };
  let component: CivilComponent;
  let saveStay: ReturnType<typeof vi.fn>;
  let deleteRoom: ReturnType<typeof vi.fn>;
  let updateRoom: ReturnType<typeof vi.fn>;
  let removePhoto: ReturnType<typeof vi.fn>;
  let toast: { success: ReturnType<typeof vi.fn>; error: ReturnType<typeof vi.fn> };

  beforeEach(async () => {
    saveStay = vi.fn().mockResolvedValue(structuredClone(state));
    deleteRoom = vi.fn().mockResolvedValue({ ...structuredClone(state), rooms: [structuredClone(state.rooms[1])] });
    updateRoom = vi.fn().mockResolvedValue(structuredClone(state));
    removePhoto = vi.fn().mockResolvedValue(structuredClone(state));
    toast = { success: vi.fn(), error: vi.fn() };
    TestBed.configureTestingModule({ providers: [
      { provide: CivilApiService, useValue: { load: async () => structuredClone(state), saveStay, deleteRoom, updateRoom, removePhoto } },
      { provide: AuthService, useValue: { can: () => true } },
      { provide: ToastService, useValue: toast },
    ] });
    component = TestBed.runInInjectionContext(() => new CivilComponent());
    await Promise.resolve();
    await Promise.resolve();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  async function pageWithInvitations(can: (section: string, level?: string) => boolean = () => true) {
    TestBed.resetTestingModule();
    const loadInvitations = vi.fn().mockResolvedValue({ total: 3, sent: 1, missingEmails: [{ guestId: 'c', name: 'Chloé Martin' }] });
    const sendInvitations = vi.fn().mockResolvedValue({ total: 3, sent: 3, missingEmails: [] });
    TestBed.configureTestingModule({ providers: [
      { provide: CivilApiService, useValue: { load: async () => structuredClone(state), loadInvitations, sendInvitations } },
      { provide: GuestApiService, useValue: { loadGuests: async () => [] } },
      { provide: AuthService, useValue: { can } },
      { provide: ToastService, useValue: toast },
    ] });
    const page = TestBed.runInInjectionContext(() => new CivilComponent());
    await new Promise(resolve => setTimeout(resolve));
    return { page, loadInvitations, sendInvitations };
  }

  it('lists the invitations still missing an e-mail, then sends the rest once confirmed', async () => {
    const { page, sendInvitations } = await pageWithInvitations();
    expect(page.invitationsToSend()).toBe(2);
    expect(page.invitations()?.missingEmails.map(entry => entry.name)).toEqual(['Chloé Martin']);

    page.confirmingInvitations = true;
    await page.sendInvitations();
    expect(page.confirmingInvitations).toBe(false);
    expect(sendInvitations).toHaveBeenCalledTimes(1);
    expect(page.invitationsToSend()).toBe(0);
    expect(toast.success).toHaveBeenCalledWith('2 invitations envoyées par e-mail.');
  });

  it('does not offer the e-mails to someone who cannot edit guests', async () => {
    const { page, loadInvitations } = await pageWithInvitations(section => section !== 'guests');
    expect(loadInvitations).not.toHaveBeenCalled();
    expect(page.invitations()).toBeNull();
  });

  it('opens the venue in a side panel and closes it on Escape, after the confirmation dialog', () => {
    component.openPanel('venue');
    component.startEditingVenue();
    expect(component.editingVenue).toBe(true);
    component.onKeydown(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(component.panel()).toBeNull();
    expect(component.editingVenue).toBe(false);

    component.openPanel('invitations');
    component.confirmingInvitations = true;
    component.onKeydown(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(component.panel()).toBe('invitations');
  });

  it('groups rooms by building and shows who sleeps where', () => {
    expect(component.buildings().map(building => building.name)).toEqual(['Maison', 'Chalets']);
    expect(component.roomGuests(state.rooms[0])).toEqual(['a']);
    expect(component.withoutRoom().map(item => item.id)).toEqual(['c']);
    expect(component.totals()).toEqual({ capacity: 3, occupied: 2, expected: 2 });
    expect(component.bedLabel(state.rooms[0])).toBe('1 lit double');
    expect(component.bedLabel(state.rooms[1])).toBe('Canapé-lit');
  });

  it('takes locals who sleep at home out of « Sans chambre » and saves them without a room', async () => {
    const withLocal: CivilState = { ...structuredClone(state), stays: [...structuredClone(state.stays),
      { personId: 'c', roomId: null, arrivalAt: null, departureAt: null, offsite: true }] };
    component.state.set(withLocal);
    expect(component.withoutRoom()).toEqual([]);
    expect(component.offsitePeople().map(item => item.id)).toEqual(['c']);
    expect(component.roomLabel(withLocal.stays[2])).toBe('Ne dort pas sur place');

    component.selectPerson('b');
    component.stayOffsite = true;
    await component.saveStay();
    expect(saveStay).toHaveBeenCalledWith('b', { roomId: null, offsite: true, arrivalAt: '2027-06-13T09:30', departureAt: null });
  });

  it('offers the same room to the linked partner, unless they sleep at home', async () => {
    const stay = (personId: string, roomId: string | null, offsite = false) => ({ personId, roomId, arrivalAt: null, departureAt: null, offsite });
    const linked: CivilState = { ...structuredClone(state),
      rooms: [...structuredClone(state.rooms), { id: 'r3', building: 'Maison', name: 'Chambre 3', floor: '', bedType: 'double', beds: 1, bedding: '', ambiance: '', photos: [] }],
      people: [person('a', 'Anna'), person('b', 'Basile'), { ...person('c', 'Chloé'), partnerId: 'd' }, { ...person('d', 'Denis'), partnerId: 'c' }],
    };
    component.state.set(linked);
    const withChloe = { ...structuredClone(linked), stays: [...linked.stays, stay('c', 'r3')] };
    saveStay.mockResolvedValueOnce(withChloe);
    await component.moveTo('c', component.roomMap().get('r3')!);
    expect(component.pairSuggestion()).toEqual({ partnerId: 'd', partnerName: 'Denis Martin', roomId: 'r3' });

    saveStay.mockResolvedValueOnce({ ...withChloe, stays: [...withChloe.stays, stay('d', 'r3')] });
    await component.acceptPairSuggestion();
    expect(saveStay).toHaveBeenLastCalledWith('d', { roomId: 'r3' });
    expect(component.pairSuggestion()).toBeNull();

    const denisHome = { ...structuredClone(linked), stays: [...linked.stays, stay('d', null, true)] };
    component.state.set(denisHome);
    saveStay.mockResolvedValueOnce({ ...denisHome, stays: [...denisHome.stays, stay('c', 'r3')] });
    await component.moveTo('c', component.roomMap().get('r3')!);
    expect(component.pairSuggestion()).toBeNull();
  });

  it('lists arrivals and departures in time order, day by day', () => {
    const schedule = component.schedule();
    expect(schedule.map(group => group.day)).toEqual(['2027-06-12', '2027-06-13', '2027-06-14']);
    expect(schedule[1].items[0]).toMatchObject({ kind: 'arrival', room: 'Chalets · Chalet 1' });
    expect(schedule[2].items[0]).toMatchObject({ kind: 'departure' });
    expect(component.undated().map(item => item.id)).toEqual(['b']);
  });

  it('says when the stay takes place, from what is known', () => {
    const venue = state.venue;
    expect(component.stayDatesLabel(venue)).toBe('Du vendredi 23 au dimanche 25 avril 2027');
    expect(component.stayDatesLabel({ ...venue, endsOn: '2027-05-02' })).toBe('Du vendredi 23 avril au dimanche 2 mai 2027');
    expect(component.stayDatesLabel({ ...venue, endsOn: '2027-04-23' })).toBe('Le vendredi 23 avril 2027');
    expect(component.stayDatesLabel({ ...venue, endsOn: '' })).toBe('À partir du vendredi 23 avril 2027');
    expect(component.stayDatesLabel({ ...venue, startsOn: '', endsOn: '' })).toBe('');
    component.venueForm = { ...venue, endsOn: '2027-04-22' };
    expect(component.venueDatesInvalid()).toBe(true);
  });

  it('refuses a full room without calling the API', async () => {
    await component.moveTo('c', state.rooms[1]);
    expect(saveStay).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalled();
  });

  it('saves room and times together for the selected person', async () => {
    component.selectPerson('c');
    component.stayRoomId = 'r1';
    component.stayArrival = '2027-06-13T10:00';
    component.stayDeparture = '2027-06-13T09:00';
    expect(component.stayInvalid()).toBe(true);
    component.stayDeparture = '2027-06-14T10:00';
    await component.saveStay();
    expect(saveStay).toHaveBeenCalledWith('c', { roomId: 'r1', offsite: false, arrivalAt: '2027-06-13T10:00', departureAt: '2027-06-14T10:00' });
    expect(component.selectedPersonId).toBe('');
  });

  it('labels the ambiance and edits a room without sending its photos', () => {
    expect(component.ambianceLabel('passage')).toBe('De passage');
    expect(component.ambianceLabel('')).toBe('');
    component.startEditingRoom(state.rooms[0]);
    expect(component.editRoomForm).toEqual({ building: 'Maison', name: 'Chambre 1', floor: '', bedType: 'double', beds: 1, bedding: '', ambiance: 'calme' });
  });

  it('browses a room’s photos with the arrow keys and closes on Escape', () => {
    component.openPhotos(state.rooms[0]);
    expect(component.viewed()?.photo.id).toBe('p1');
    component.onKeydown(new KeyboardEvent('keydown', { key: 'ArrowLeft' }));
    expect(component.viewed()?.photo.id).toBe('p2');
    component.onKeydown(new KeyboardEvent('keydown', { key: 'ArrowRight' }));
    expect(component.viewed()).toMatchObject({ index: 0, room: { id: 'r1' } });
    component.onKeydown(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(component.viewed()).toBeNull();
  });

  it('syncs stayRoomId when moving the selected person or deleting their room', async () => {
    component.selectPerson('a');
    expect(component.stayRoomId).toBe('r1');

    const clearedState = structuredClone(state);
    clearedState.stays[0].roomId = null;
    saveStay.mockResolvedValueOnce(clearedState);
    await component.moveTo('a', null);
    expect(component.stayRoomId).toBe('');

    component.stayRoomId = 'r1';
    component.roomPendingDeletion = state.rooms[0];
    await component.confirmDeleteRoom();
    expect(deleteRoom).toHaveBeenCalledWith('r1');
    expect(component.stayRoomId).toBe('');
  });

  it('blocks concurrent room edits and photo deletions while uploading', async () => {
    component.managing.set(true);
    component.startEditingRoom(state.rooms[0]);
    component.uploading.set(true);

    component.toggleManaging();
    expect(component.managing()).toBe(true);

    await component.saveRoom(state.rooms[0]);
    expect(updateRoom).not.toHaveBeenCalled();

    await component.removePhoto(state.rooms[0], 'p1');
    expect(removePhoto).not.toHaveBeenCalled();
  });

  it('displays the oversized photo error message instead of generic unreadable error', async () => {
    vi.stubGlobal('createImageBitmap', vi.fn().mockRejectedValue(new Error('Photo trop lourde, même réduite.')));
    const input = { files: [new File(['x'], 'big.jpg', { type: 'image/jpeg' })], value: 'big.jpg' } as unknown as HTMLInputElement;
    await component.addPhotos(state.rooms[1], { target: input } as unknown as Event);
    expect(toast.error).toHaveBeenCalledWith('Photo trop lourde, même réduite.');
  });
});
