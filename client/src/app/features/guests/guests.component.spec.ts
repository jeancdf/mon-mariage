import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { GuestsComponent, defaultWeddingView } from './guests.component';
import { GuestApiService } from '../../data/guest-api.service';
import { HousingApiService } from '../../data/housing-api.service';
import { SeatingApiService } from '../../data/seating-api.service';
import { CivilApiService } from '../../data/civil-api.service';
import { AuthService } from '../../auth/auth.service';
import { ToastService } from '../../shared/toast.service';
import { emptyGuest } from '../../shared/wedding-utils';
import { Guest } from '../../data/types';
import * as XLSX from 'xlsx';

describe('Guest import rendering', () => {
  let guestApi: {
    updateGuest: ReturnType<typeof vi.fn>;
    deleteGuest: ReturnType<typeof vi.fn>;
    issueInviteLink: ReturnType<typeof vi.fn>;
    regenerateInviteLink: ReturnType<typeof vi.fn>;
    formCouple: ReturnType<typeof vi.fn>;
    splitCouple: ReturnType<typeof vi.fn>;
  };
  let toast: { success: ReturnType<typeof vi.fn>; error: ReturnType<typeof vi.fn> };
  let civilApi: { load: ReturnType<typeof vi.fn>; saveStay: ReturnType<typeof vi.fn> };

  beforeEach(() => {
    // These tests look at the religious list, the default view after the civil weekend.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2027, 6, 1));
    guestApi = {
      updateGuest: vi.fn(),
      deleteGuest: vi.fn().mockResolvedValue(undefined),
      issueInviteLink: vi.fn().mockResolvedValue({ token: 'tok', path: '/invitation/tok' }),
      regenerateInviteLink: vi.fn().mockResolvedValue({ token: 'tok2', path: '/invitation/tok2' }),
      formCouple: vi.fn(),
      splitCouple: vi.fn(),
    };
    toast = { success: vi.fn(), error: vi.fn() };
    civilApi = { load: vi.fn().mockResolvedValue({ stays: [] }), saveStay: vi.fn() };
    TestBed.configureTestingModule({ providers: [
      provideRouter([]),
      { provide: GuestApiService, useValue: guestApi },
      { provide: HousingApiService, useValue: { loadHousing: vi.fn().mockResolvedValue([]) } },
      { provide: SeatingApiService, useValue: { loadTables: vi.fn().mockResolvedValue([]) } },
      { provide: CivilApiService, useValue: civilApi },
      { provide: AuthService, useValue: { can: () => true } },
      { provide: ToastService, useValue: toast },
    ] });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('renders the preview after asynchronous file parsing without another user action', async () => {
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([['Prénom', 'Nom'], ['Camille', 'Martin']]), 'Invités');
    const file = { arrayBuffer: async () => XLSX.write(workbook, { type: 'array', bookType: 'xlsx' }) };
    const fixture = TestBed.createComponent(GuestsComponent);
    fixture.detectChanges();
    await fixture.componentInstance.onImportGuests({ target: { files: [file], value: 'invites.xlsx' } } as unknown as Event);
    await fixture.whenStable();
    expect(fixture.nativeElement.textContent).toContain('Vérifier l’import');
    expect(fixture.nativeElement.textContent).toContain('1 foyers à ajouter');
    expect(fixture.componentInstance.isImporting).toBe(false);
  });

  it('renders parsing errors and restores the import button', async () => {
    const file = { arrayBuffer: async () => { throw new Error('Feuille invalide'); } };
    const fixture = TestBed.createComponent(GuestsComponent);
    fixture.detectChanges();
    await fixture.componentInstance.onImportGuests({ target: { files: [file], value: 'invites.xlsx' } } as unknown as Event);
    await fixture.whenStable();
    expect(fixture.nativeElement.querySelector('[role=alert]').textContent).toContain('Feuille invalide');
    expect(fixture.componentInstance.isImporting).toBe(false);
  });

  it('pairs two single guests in couples mode by clicking one then the other, and splits them back', async () => {
    const single = (id: string, firstName: string, patch: Partial<Guest> = {}): Guest =>
      ({ ...emptyGuest(), id, firstName, lastName: 'Martin', ...patch });
    const paul = single('paul', 'Paul');
    const anna = single('anna', 'Anna');
    const taken = single('taken', 'Léo', { lastName: 'Roy', hasPlusOne: true, plusOneName: 'Zoé Roy' });
    const fixture = TestBed.createComponent(GuestsComponent);
    const component = fixture.componentInstance;
    component.store.replaceGuests([paul, anna, taken]);
    expect(component.isSingle(taken)).toBe(false);
    component.toggleCoupleMode();
    fixture.detectChanges();
    expect(component.coupleSuggestions().map(([a, b]) => [a.id, b.id])).toEqual([['paul', 'anna']]);

    const pickButton = (name: string) => [...fixture.nativeElement.querySelectorAll('tbody')]
      .find(tbody => (tbody as HTMLElement).textContent!.includes(name))!.querySelector('.couple-pick') as HTMLButtonElement;
    pickButton('Paul').click();
    fixture.detectChanges();
    expect(component.coupleFirst()?.id).toBe('paul');
    expect(pickButton('Anna').textContent).toContain('Avec Paul');

    guestApi.formCouple.mockResolvedValue([{ ...paul, hasPlusOne: true, plusOneName: 'Anna Martin' }, taken]);
    pickButton('Anna').click();
    await fixture.whenStable();
    expect(guestApi.formCouple).toHaveBeenCalledWith('paul', 'anna');
    expect(component.store.guests().map(guest => guest.id)).toEqual(['paul', 'taken']);
    expect(component.coupleFirst()).toBeNull();
    expect(toast.success).toHaveBeenCalledWith('Paul et Anna forment un couple.');

    guestApi.splitCouple.mockResolvedValue([{ ...taken, hasPlusOne: false, plusOneName: '' }, single('zoe', 'Zoé', { lastName: 'Roy' })]);
    await component.splitCouple(taken);
    expect(guestApi.splitCouple).toHaveBeenCalledWith('taken');
    expect(component.store.guests().map(guest => guest.id)).toEqual(['taken', 'zoe']);
    expect(toast.success).toHaveBeenLastCalledWith('Zoé Roy a de nouveau sa propre ligne.');
  });

  it('links two witnesses on their own lines with a heart that jumps to the other, and unlinks them', async () => {
    const witness = (id: string, firstName: string, category: Guest['category'], patch: Partial<Guest> = {}): Guest =>
      ({ ...emptyGuest(), id, firstName, lastName: 'X', category, organizationRole: 'witness', ...patch });
    const claire = witness('claire', 'Claire', 'temoins-elle');
    const victor = witness('victor', 'Victor', 'temoins-moi');
    const fixture = TestBed.createComponent(GuestsComponent);
    const component = fixture.componentInstance;
    component.store.replaceGuests([claire, victor]);
    component.toggleCoupleMode();
    component.pickForCouple(claire);
    guestApi.formCouple.mockResolvedValue([{ ...claire, partnerId: 'victor' }, { ...victor, partnerId: 'claire' }]);
    component.pickForCouple(victor);
    await fixture.whenStable();
    expect(toast.success).toHaveBeenCalledWith('Claire et Victor sont en couple. Chacun garde sa ligne et sa place.');
    expect(component.store.guests().map(guest => [guest.id, guest.category])).toEqual([['claire', 'temoins-elle'], ['victor', 'temoins-moi']]);
    expect(component.isSingle(component.store.guests()[0])).toBe(false);

    // Each row says who the other is; the heart shows the other even when a filter hides them.
    component.toggleCoupleMode();
    component.categoryFilter.set('temoins-elle');
    fixture.componentRef.changeDetectorRef.markForCheck();
    fixture.detectChanges();
    const link = fixture.nativeElement.querySelector('.partner-link') as HTMLButtonElement;
    expect(link.textContent).toContain('en couple avec Victor X · Témoin Jean');
    link.click();
    expect(component.categoryFilter()).toBe('all');
    expect(component.flashedId()).toBe('victor');

    component.toggleCoupleMode();
    fixture.componentRef.changeDetectorRef.markForCheck();
    fixture.detectChanges();
    const unlink = [...fixture.nativeElement.querySelectorAll('button')].find(button => button.textContent.trim() === 'Délier') as HTMLButtonElement;
    expect(unlink).toBeTruthy();
    guestApi.splitCouple.mockResolvedValue([claire, victor]);
    unlink.click();
    await fixture.whenStable();
    expect(guestApi.splitCouple).toHaveBeenCalledWith('claire');
    expect(toast.success).toHaveBeenLastCalledWith('Claire et Victor ne sont plus reliés.');
    expect(component.store.guests().every(guest => !guest.partnerId)).toBe(true);
  });

  it('resets the RSVP select value when updateRsvp fails', async () => {
    const guest = { ...emptyGuest(), id: 'g-rsvp', firstName: 'Alice', lastName: 'Test', rsvp: 'pending' as const };
    guestApi.updateGuest.mockRejectedValueOnce(new Error('Server error'));
    const fixture = TestBed.createComponent(GuestsComponent);
    fixture.componentInstance.store.replaceGuests([guest]);
    fixture.detectChanges();

    const selectEl = document.createElement('select');
    for (const value of ['unsent', 'pending', 'confirmed', 'declined']) {
      const option = document.createElement('option');
      option.value = value;
      selectEl.appendChild(option);
    }
    selectEl.value = 'confirmed';

    await fixture.componentInstance.updateRsvp(guest, 'confirmed', selectEl);
    expect(selectEl.value).toBe('unsent');
    expect(toast.error).toHaveBeenCalled();
  });

  it('updates store and shows fallback link instead of claiming regeneration failed when clipboard fails', async () => {
    const guest = { ...emptyGuest(), id: 'g-inv', firstName: 'Luc', lastName: 'Martin', hasInviteLink: true };
    const writeText = vi.fn().mockRejectedValue(new Error('Clipboard blocked'));
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });

    const fixture = TestBed.createComponent(GuestsComponent);
    fixture.componentInstance.store.replaceGuests([guest]);
    fixture.componentInstance.requestRegenerateInvite(guest);
    await fixture.componentInstance.confirmRegenerateInvite();

    expect(guestApi.regenerateInviteLink).toHaveBeenCalledWith('g-inv');
    expect(fixture.componentInstance.lastInviteLink()?.url).toContain('/invitation/tok2');
    expect(toast.error).not.toHaveBeenCalledWith('Impossible de régénérer le lien.');
  });

  it('guards concurrent invite link clicks for the same guest and allows different guests', async () => {
    let resolveFirst!: (val: { token: string; path: string }) => void;
    guestApi.issueInviteLink.mockImplementationOnce(() => new Promise(resolve => { resolveFirst = resolve; }));
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: vi.fn().mockResolvedValue(undefined) }, configurable: true });

    const g1 = { ...emptyGuest(), id: 'g-1', firstName: 'Un', lastName: 'Test' };
    const g2 = { ...emptyGuest(), id: 'g-2', firstName: 'Deux', lastName: 'Test' };
    const component = TestBed.runInInjectionContext(() => new GuestsComponent());

    const p1 = component.copyInviteLink(g1);
    expect(component.isInviteBusy('g-1')).toBe(true);
    await component.copyInviteLink(g1);
    expect(guestApi.issueInviteLink).toHaveBeenCalledTimes(1);

    const p2 = component.copyInviteLink(g2);
    expect(guestApi.issueInviteLink).toHaveBeenCalledTimes(2);

    resolveFirst({ token: 't1', path: '/invitation/t1' });
    await Promise.all([p1, p2]);
    expect(component.isInviteBusy('g-1')).toBe(false);
    expect(component.isInviteBusy('g-2')).toBe(false);
  });

  it('resets a stale import preview when deleting a targeted guest', async () => {
    const guest = { ...emptyGuest(), id: 'g-kid', firstName: 'Marie', lastName: 'Test' };
    const fixture = TestBed.createComponent(GuestsComponent);
    fixture.componentInstance.store.replaceGuests([guest]);
    fixture.componentInstance.importPreview = [{ guest: { firstName: 'Marie', lastName: 'Test' }, targetId: 'g-kid' }];
    fixture.detectChanges();

    fixture.componentInstance.requestDeleteGuest(guest);
    await fixture.componentInstance.confirmDeleteGuest();
    expect(fixture.componentInstance.importPreview?.[0].targetId).toBe('new');
  });

  it('counts each list in tiles that filter the table, beds included, with no children column and no link button', async () => {
    const couple = { ...emptyGuest(), id: 'm', firstName: 'Jean', lastName: 'C', category: 'maries' as const, rsvp: 'confirmed' as const };
    const bed = { ...emptyGuest(), id: 'b', firstName: 'Léa', lastName: 'B', rsvp: 'confirmed' as const, needsHousing: true, hasPlusOne: true, plusOneName: 'Tom B', plusOneRsvp: 'confirmed' as const };
    const away = { ...emptyGuest(), id: 'a', firstName: 'Paul', lastName: 'A', rsvp: 'declined' as const, needsHousing: true };
    const fixture = TestBed.createComponent(GuestsComponent);
    const page = fixture.componentInstance;
    page.store.replaceGuests([couple, bed, away]);
    fixture.detectChanges();
    const tile = (key: string) => page.statTiles().find(item => item.key === key)!;

    expect(page.listTabs().find(tab => tab.active)?.people).toBe(4);
    expect([tile('confirmed').value, tile('pending').value, tile('declined').value, tile('bed').value]).toEqual([3, 0, 1, 2]);
    page.toggleTile(tile('bed'));
    expect(page.filteredGuests().map(guest => guest.id).sort()).toEqual(['a', 'b']);
    page.toggleTile(tile('bed'));
    expect(page.filteredGuests().length).toBe(3);

    fixture.detectChanges();
    const headers = [...fixture.nativeElement.querySelectorAll('thead th')].map(th => (th as HTMLElement).textContent!.trim());
    expect(headers).not.toContain('Enfants');
    expect(page.categoryOptions.map(option => option.value)).not.toContain('enfants');
    expect(fixture.nativeElement.querySelector('.guests-table app-icon[name="link"]')).toBeNull();
  });

  it('copies the invitation link from the guest detail, never for the couple', async () => {
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: vi.fn().mockResolvedValue(undefined) }, configurable: true });
    const guest = { ...emptyGuest(), id: 'd', firstName: 'Léa', lastName: 'D' };
    const couple = { ...emptyGuest(), id: 'm', firstName: 'Jean', lastName: 'C', category: 'maries' as const };
    const fixture = TestBed.createComponent(GuestsComponent);
    const page = fixture.componentInstance;
    page.store.replaceGuests([guest, couple]);
    page.editingGuest = guest;
    fixture.detectChanges();
    const copy = () => [...fixture.nativeElement.querySelectorAll('app-guest-modal button')]
      .find(button => (button as HTMLElement).textContent!.includes('Copier le lien')) as HTMLButtonElement | undefined;
    copy()!.click();
    await fixture.whenStable();
    expect(guestApi.issueInviteLink).toHaveBeenCalledWith('d');
    expect(toast.success).toHaveBeenCalledWith('Lien d’invitation copié.');

    page.closeModal();
    fixture.componentRef.changeDetectorRef.markForCheck();
    fixture.detectChanges();
    page.editingGuest = couple;
    fixture.componentRef.changeDetectorRef.markForCheck();
    fixture.detectChanges();
    await fixture.whenStable();
    expect(fixture.nativeElement.querySelector('app-guest-modal input')?.value).toBe('Jean');
    expect(copy()).toBeUndefined();
  });

  it('shows on the civil list who sleeps on site and who goes home, and filters on it', async () => {
    const guest = { ...emptyGuest(), id: 'c', firstName: 'Ana', lastName: 'C', invitedCivil: true, civilRsvp: 'confirmed' as const };
    const local = { ...emptyGuest(), id: 'l', firstName: 'Max', lastName: 'L', invitedCivil: true, civilRsvp: 'confirmed' as const };
    civilApi.load.mockResolvedValue({ stays: [{ personId: 'l', roomId: null, arrivalAt: null, departureAt: null, offsite: true }] });
    const fixture = TestBed.createComponent(GuestsComponent);
    const page = fixture.componentInstance;
    page.store.replaceGuests([guest, local]);
    page.showWedding('civil');
    await fixture.whenStable();
    const tile = (key: string) => page.statTiles().find(item => item.key === key)!;

    expect(tile('onSite')).toMatchObject({ value: 1, note: 'dont 1 sans chambre' });
    expect(tile('offsite').value).toBe(1);
    page.toggleTile(tile('offsite'));
    expect(page.filteredGuests().map(item => item.id)).toEqual(['l']);
    page.showWedding('religieux');
    expect(page.bedFilter()).toBe('all');
  });

  it('shows one list per wedding and invites a household to the other one', async () => {
    const both = { ...emptyGuest(), id: 'both', firstName: 'Léa', invitedCivil: true, civilRsvp: 'confirmed' as const, rsvp: 'pending' as const };
    const civilOnly = { ...emptyGuest(), id: 'civil', firstName: 'Jeanne', invitedCivil: true, invitedReligious: false };
    const religiousOnly = { ...emptyGuest(), id: 'relig', firstName: 'Hugo' };
    const fixture = TestBed.createComponent(GuestsComponent);
    const page = fixture.componentInstance;
    page.store.replaceGuests([both, civilOnly, religiousOnly]);
    fixture.detectChanges();
    const names = () => page.filteredGuests().map(guest => guest.firstName);

    expect(names().sort()).toEqual(['Hugo', 'Léa']);
    page.showWedding('civil');
    expect(names().sort()).toEqual(['Jeanne', 'Léa']);
    page.rsvpFilter.set('confirmed');
    expect(names()).toEqual(['Léa']);
    page.rsvpFilter.set('all');
    page.showWedding('tous');
    expect(names().sort()).toEqual(['Hugo', 'Jeanne', 'Léa']);
    expect(page.listTabs().map(tab => tab.people)).toEqual([2, 2, 3]);

    guestApi.updateGuest.mockResolvedValue({ ...religiousOnly, invitedCivil: true });
    await page.invite(religiousOnly, 'civil');
    expect(guestApi.updateGuest).toHaveBeenCalledWith({ id: 'relig', invitedCivil: true });
    expect(page.store.guests().find(guest => guest.id === 'relig')?.invitedCivil).toBe(true);
  });

  it('shows the +1 as a second row of the household, with its own editable answer and no e-mail', async () => {
    const guest = { ...emptyGuest(), id: 'p', firstName: 'Paul', lastName: 'Roy', email: 'paul@roy.fr', category: 'amis-elle' as const,
      rsvp: 'confirmed' as const, hasPlusOne: true, plusOneName: 'Nina Roy', plusOneRsvp: 'declined' as const, plusOneCategory: 'amis-moi' as const };
    const fixture = TestBed.createComponent(GuestsComponent);
    fixture.componentInstance.store.replaceGuests([guest]);
    fixture.detectChanges();
    await fixture.whenStable();

    const household = fixture.nativeElement.querySelector('tbody.household-pair') as HTMLTableSectionElement;
    expect(household.rows.length).toBe(2);
    expect(fixture.nativeElement.querySelector('tbody').textContent).not.toContain('paul@roy.fr');
    expect(household.rows[0].cells[0].textContent).not.toContain('Nina');
    expect(household.rows[1].cells[0].textContent).toContain('Nina Roy');
    expect(household.rows[1].cells[0].textContent).toContain('+1 de Paul');
    // The +1 keeps their own label, changed from their row and found by its filter.
    const plusOneCategory = household.rows[1].cells[1].querySelector('select') as HTMLSelectElement;
    expect(plusOneCategory.value).toBe('amis-moi');
    expect([...plusOneCategory.options].map(option => option.textContent!.trim())).not.toContain('Famille Alice · Parent');
    fixture.componentInstance.categoryFilter.set('amis-moi');
    expect(fixture.componentInstance.filteredGuests().map(item => item.id)).toEqual(['p']);
    guestApi.updateGuest.mockResolvedValue({ ...guest, plusOneCategory: 'temoins-moi' });
    await fixture.componentInstance.updatePlusOneCategory(guest, 'temoins-moi');
    expect(guestApi.updateGuest).toHaveBeenLastCalledWith({ id: 'p', plusOneCategory: 'temoins-moi' });
    expect(fixture.componentInstance.store.guests()[0].plusOneCategory).toBe('temoins-moi');
    expect(household.rows[1].querySelector<HTMLSelectElement>('td.guest-col-wedding select')?.value).toBe('declined');

    guestApi.updateGuest.mockResolvedValue({ ...guest, plusOneRsvp: 'confirmed' });
    await fixture.componentInstance.updateRsvp(guest, 'confirmed', undefined, 'religieux', true);
    expect(guestApi.updateGuest).toHaveBeenCalledWith({ id: 'p', plusOneRsvp: 'confirmed', invitationSent: true });
  });

  it('switches the household’s bed request from the table in one click', async () => {
    const guest = { ...emptyGuest(), id: 'h', firstName: 'Marc', lastName: 'Lenoir' };
    const fixture = TestBed.createComponent(GuestsComponent);
    fixture.componentInstance.store.replaceGuests([guest]);
    fixture.detectChanges();
    const toggle = () => fixture.nativeElement.querySelector('.housing-toggle') as HTMLButtonElement;
    expect(toggle().getAttribute('aria-pressed')).toBe('false');

    guestApi.updateGuest.mockResolvedValue({ ...guest, needsHousing: true });
    toggle().click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(guestApi.updateGuest).toHaveBeenCalledWith({ id: 'h', needsHousing: true });
    expect(toggle().getAttribute('aria-pressed')).toBe('true');
    expect(toggle().textContent).toContain('Oui');
  });

  it('switches who sleeps on site at the civil wedding, the +1 included, and frees the room of someone going home', async () => {
    const guest = { ...emptyGuest(), id: 'c', firstName: 'Jean', lastName: 'Coudry', invitedCivil: true, hasPlusOne: true, plusOneName: 'Séverine Coudry' };
    civilApi.load.mockResolvedValue({ stays: [{ personId: 'c', roomId: 'r1', arrivalAt: null, departureAt: null, offsite: false }] });
    const fixture = TestBed.createComponent(GuestsComponent);
    fixture.componentInstance.store.replaceGuests([guest]);
    fixture.componentInstance.showWedding('civil');
    await fixture.whenStable();
    fixture.detectChanges();
    const toggles = () => [...fixture.nativeElement.querySelectorAll('.housing-toggle')] as HTMLButtonElement[];
    expect(toggles().map(button => button.getAttribute('aria-pressed'))).toEqual(['true', 'true']);

    civilApi.saveStay.mockResolvedValue({ stays: [
      { personId: 'c', roomId: 'r1', arrivalAt: null, departureAt: null, offsite: false },
      { personId: 'c__plus_one', roomId: null, arrivalAt: null, departureAt: null, offsite: true },
    ] });
    toggles()[1].click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(civilApi.saveStay).toHaveBeenCalledWith('c__plus_one', { offsite: true });
    expect(toggles().map(button => button.getAttribute('aria-pressed'))).toEqual(['true', 'false']);
    expect(toast.success).not.toHaveBeenCalled();

    civilApi.saveStay.mockResolvedValue({ stays: [{ personId: 'c', roomId: null, arrivalAt: null, departureAt: null, offsite: true }] });
    await fixture.componentInstance.toggleCivilSleep('c', 'Jean Coudry');
    expect(toast.success).toHaveBeenCalledWith('Jean Coudry ne dort pas sur place ; sa chambre au civil est libérée.');
  });

  it('shows one status column for the list shown and only civil columns on the civil list', () => {
    const fixture = TestBed.createComponent(GuestsComponent);
    fixture.componentInstance.store.replaceGuests([{ ...emptyGuest(), id: 'c', firstName: 'Jeanne', invitedCivil: true }]);
    fixture.detectChanges();
    const headers = () => [...fixture.nativeElement.querySelectorAll('thead th')].map(th => (th as HTMLElement).textContent!.trim());

    expect(headers().filter(header => header.startsWith('Statut')).length).toBe(1);
    expect(headers()).toContain('Événements');
    fixture.componentInstance.showWedding('civil');
    fixture.detectChanges();
    expect(headers().filter(header => header.startsWith('Statut')).length).toBe(1);
    for (const hidden of ['Événements', 'Transport', 'Arrivée']) expect(headers()).not.toContain(hidden);
    fixture.componentInstance.showWedding('tous');
    fixture.detectChanges();
    expect(headers().filter(header => header.startsWith('Statut'))).toEqual(['Statut civil', 'Statut religieux']);
  });

  it('sorts by side by default (Famille A, Témoin A, Famille J, Témoin J, Ami A, Ami J) and A → Z on demand', () => {
    const person = (id: string, lastName: string, category: Guest['category']) => ({ ...emptyGuest(), id, firstName: id, lastName, category });
    const fixture = TestBed.createComponent(GuestsComponent);
    const page = fixture.componentInstance;
    page.store.replaceGuests([
      person('amiJ', 'Abel', 'amis-moi'), person('amiA', 'Zola', 'amis-elle'), person('temJ', 'Brun', 'temoins-moi'),
      person('famJ', 'Cohen', 'famille-moi'), person('temA', 'Dupuis', 'temoins-elle'), person('famA2', 'Morel', 'famille-elle'),
      person('famA1', 'Arnaud', 'famille-elle'),
    ]);
    expect(page.filteredGuests().map(guest => guest.id)).toEqual(['famA1', 'famA2', 'temA', 'famJ', 'temJ', 'amiA', 'amiJ']);
    page.sortByName();
    expect(page.filteredGuests().map(guest => guest.lastName)).toEqual(['Abel', 'Arnaud', 'Brun', 'Cohen', 'Dupuis', 'Morel', 'Zola']);
  });

  it('opens on the civil list until April 25, 2027, then on the religious one', () => {
    expect(defaultWeddingView(new Date(2026, 11, 4))).toBe('civil');
    expect(defaultWeddingView(new Date(2027, 3, 25, 23, 59))).toBe('civil');
    expect(defaultWeddingView(new Date(2027, 3, 26))).toBe('religieux');
  });

  it('reads « Non envoyée » until the invitation is sent, then shows the answer', async () => {
    const guest = { ...emptyGuest(), id: 's', firstName: 'Sam', rsvp: 'pending' as const };
    const fixture = TestBed.createComponent(GuestsComponent);
    const page = fixture.componentInstance;
    page.store.replaceGuests([guest]);
    expect(page.statusOf(guest, 'religieux')).toBe('unsent');
    expect(page.statusOf({ ...guest, invitationSent: true }, 'religieux')).toBe('pending');
    expect(page.statusOf({ ...guest, rsvp: 'confirmed' }, 'religieux')).toBe('confirmed');
    const emailed = { ...guest, invitedCivil: true, civilRsvp: 'pending' as const, civilInvitationSentAt: '2026-12-08T10:00:00.000Z' };
    expect(page.statusOf(emailed, 'civil')).toBe('pending');
    expect(page.statusOf(emailed, 'religieux')).toBe('unsent'); // The civil e-mail says nothing about July.

    guestApi.updateGuest.mockResolvedValue({ ...guest, invitationSent: true });
    await page.updateRsvp(guest, 'pending');
    expect(guestApi.updateGuest).toHaveBeenCalledWith({ id: 's', rsvp: 'pending', invitationSent: true });
    guestApi.updateGuest.mockResolvedValue({ ...guest, invitationSent: false });
    await page.updateRsvp({ ...guest, invitationSent: true }, 'unsent');
    expect(guestApi.updateGuest).toHaveBeenLastCalledWith({ id: 's', rsvp: 'pending', invitationSent: false });
  });

  it('names Alice and Jean in the categories, and only their initial once the table gets narrow', () => {
    let onChange: ((event: { matches: boolean }) => void) | undefined;
    const query = { matches: false, removeEventListener: vi.fn(),
      addEventListener: (_type: string, listener: (event: { matches: boolean }) => void) => { onChange = listener; } };
    vi.stubGlobal('matchMedia', vi.fn(() => query));
    const fixture = TestBed.createComponent(GuestsComponent);
    const page = fixture.componentInstance;
    const parent = { ...emptyGuest(), id: 'h', firstName: 'Hélène', category: 'famille-elle' as const, organizationRole: 'parent' as const };
    expect(page.categoryLabel(parent)).toBe('Famille Alice · Parent');
    onChange!({ matches: true });
    expect(page.categoryLabel(parent)).toBe('Famille A · Parent');
    expect(page.categoryChoices()[1].label).toBe('Famille A · Frère / sœur');
    expect(page.categoryName('temoins-moi')).toBe('Témoin J');
    fixture.destroy();
    expect(query.removeEventListener).toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it('changes the category from the table, with parents and siblings kept in their family', async () => {
    const guest = { ...emptyGuest(), id: 'c', firstName: 'Claire', category: 'amis' as const, organizationRole: 'friend_cousin' as const };
    const fixture = TestBed.createComponent(GuestsComponent);
    const page = fixture.componentInstance;
    page.store.replaceGuests([guest]);
    fixture.detectChanges();
    const labels = [...fixture.nativeElement.querySelectorAll('select.category-select option')].map(option => (option as HTMLOptionElement).textContent!.trim());
    expect(labels.slice(0, 4)).toEqual(['Famille Alice · Parent', 'Famille Alice · Frère / sœur', 'Famille Alice', 'Témoin Alice']);
    expect(labels).not.toContain('Les mariés');

    guestApi.updateGuest.mockResolvedValue({ ...guest, category: 'famille-elle', organizationRole: 'parent' });
    await page.updateCategory(guest, 'famille-elle|parent');
    expect(guestApi.updateGuest).toHaveBeenCalledWith({ id: 'c', category: 'famille-elle', organizationRole: 'parent' });
    const parent = page.store.guests()[0];
    expect(page.categoryLabel(parent)).toBe('Famille Alice · Parent');

    guestApi.updateGuest.mockResolvedValue({ ...parent, category: 'amis-elle', organizationRole: 'other' });
    await page.updateCategory(parent, 'amis-elle');
    expect(guestApi.updateGuest).toHaveBeenLastCalledWith({ id: 'c', category: 'amis-elle', organizationRole: 'other' });
  });

  it('lists the couple first, then parents and siblings first inside each family', () => {
    const person = (id: string, category: Guest['category'], organizationRole: Guest['organizationRole'] = 'other') =>
      ({ ...emptyGuest(), id, firstName: id, lastName: 'A', category, organizationRole });
    const fixture = TestBed.createComponent(GuestsComponent);
    const page = fixture.componentInstance;
    page.store.replaceGuests([
      person('cousin', 'famille-elle'), person('frere', 'famille-elle', 'sibling'), person('mere', 'famille-elle', 'parent'),
      person('pereJ', 'famille-moi', 'parent'), person('alice', 'maries'), person('oncleJ', 'famille-moi'),
    ]);
    expect(page.filteredGuests().map(guest => guest.id)).toEqual(['alice', 'mere', 'frere', 'cousin', 'pereJ', 'oncleJ']);
  });

  it('keeps the couple in the list: no delete button and no category dropdown', () => {
    const fixture = TestBed.createComponent(GuestsComponent);
    fixture.componentInstance.store.replaceGuests([{ ...emptyGuest(), id: 'j', firstName: 'Jean', category: 'maries' }]);
    fixture.detectChanges();
    const row = fixture.nativeElement.querySelector('tbody tr') as HTMLTableRowElement;
    expect(row.querySelector('select.category-select')).toBeNull();
    expect(row.cells[1].textContent).toContain('Les mariés');
    expect(row.querySelector('[aria-label="Supprimer"]')).toBeNull();
  });
});
