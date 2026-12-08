import { ChangeDetectorRef, Component, DestroyRef, ElementRef, Injector, afterNextRender, computed, inject, signal, viewChild } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute } from '@angular/router';
import { Guest, GuestCategory, OrganizationRole, Rsvp } from '../../data/types';
import { WeddingStore } from '../../data/store';
import { CATS, EVENT_LABELS, RSVP_LABELS, gid } from '../../data/seed';
import { BadgeComponent } from '../../shared/badge.component';
import { IconComponent } from '../../shared/icon.component';
import { CATEGORY_OPTIONS, RSVP_OPTIONS, civilPeople, guestPeople, plusOneGuestId } from '../../shared/wedding-utils';
import { GuestModalComponent } from './guest-modal.component';
import { exportGuestRows, importPayload, ImportPreviewRow, parseGuestWorkbook, previewGuestImport } from './guest-import';
import { apiError } from '../../shared/api-error';
import { GuestApiService } from '../../data/guest-api.service';
import { ConfirmDialogComponent } from '../../shared/confirm-dialog.component';
import { ToastService } from '../../shared/toast.service';
import { AuthService } from '../../auth/auth.service';
import { HousingApiService } from '../../data/housing-api.service';
import { SeatingApiService } from '../../data/seating-api.service';
import { CivilApiService, CivilStay } from '../../data/civil-api.service';

type GuestSortKey = 'name' | 'category' | 'rsvp' | 'civilRsvp';
type SortDir = 'asc' | 'desc';
/** The religious wedding (July) and the civil wedding (April) each have their own list. */
export type Wedding = 'religieux' | 'civil';
type WeddingView = Wedding | 'tous';
/** Last day of the civil wedding weekend: until then the list opens on the civil wedding, then on the religious one. */
const CIVIL_WEDDING_LAST_DAY = '2027-04-25';
export const defaultWeddingView = (now = new Date()): Wedding => {
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  return today > CIVIL_WEDDING_LAST_DAY ? 'religieux' : 'civil';
};
/** Invitation not sent yet, then the person's answer once it is. */
export type GuestStatus = 'unsent' | Rsvp;
/** Bed filters from the stat tiles: religious « besoin d'un couchage », civil « dort sur place » / « rentre chez soi ». */
type BedFilter = 'all' | 'needsBed' | 'onSite' | 'offsite';
interface StatTile {
  key: string; label: string; value: number; note?: string; tone?: Rsvp | 'bed';
  /** Clicking the tile filters the list; tiles without a filter only inform. */
  rsvp?: Rsvp; bed?: BedFilter;
}

/** Parents and siblings stay in Famille A / J but come first in it. */
type FamilyRole = 'parent' | 'sibling';
const FAMILY_ROLE_LABELS: Record<FamilyRole, string> = { parent: 'Parent', sibling: 'Frère / sœur' };
const familyRole = (guest: Guest): FamilyRole | null =>
  guest.category.startsWith('famille') && (guest.organizationRole === 'parent' || guest.organizationRole === 'sibling')
    ? guest.organizationRole : null;
const FAMILY_ROLE_RANK = { parent: 0, sibling: 1 } as const;

/** There are no children at this wedding, so « Enfants » is never offered. */
const GUEST_CATEGORIES = CATEGORY_OPTIONS.filter(option => option.value !== 'enfants');
/** Category dropdown: each family is offered as Parent, Frère / sœur, then the rest of the family. */
const categoryChoices = (name: 'label' | 'short') => GUEST_CATEGORIES.filter(option => option.value !== 'maries').flatMap(option => option.value.startsWith('famille')
  ? [
    ...(['parent', 'sibling'] as const).map(role => ({ value: `${option.value}|${role}`, label: `${option[name]} · ${FAMILY_ROLE_LABELS[role]}` })),
    { value: option.value as string, label: option[name] },
  ]
  : [{ value: option.value as string, label: option[name] }]);
const CATEGORY_CHOICES = { long: categoryChoices('label'), short: categoryChoices('short') };
/** A +1 has no family role of their own: only the plain categories. */
const PLUS_ONE_CHOICES = {
  long: CATEGORY_CHOICES.long.filter(choice => !choice.value.includes('|')),
  short: CATEGORY_CHOICES.short.filter(choice => !choice.value.includes('|')),
};
/** Narrower than this, the table has no room for first names: « Famille A » instead of « Famille Alice ». */
const COMPACT_LABELS_QUERY = '(max-width: 1279px)';

export const invitedTo = (guest: Guest, wedding: Wedding): boolean =>
  wedding === 'civil' ? Boolean(guest.invitedCivil) : guest.invitedReligious !== false;
export const weddingPeople = (guest: Guest, wedding: Wedding) =>
  wedding === 'civil' ? civilPeople(guest) : guestPeople(guest);

interface ExcelWriter {
  utils: {
    json_to_sheet: (rows: Record<string, string>[]) => unknown;
    book_new: () => unknown;
    book_append_sheet: (workbook: unknown, sheet: unknown, name: string) => void;
  };
  writeFile: (workbook: unknown, filename: string) => void;
}

/** Marked by hand for both weddings; the civil e-mail from the Mariage civil page also counts for the civil one. */
const invitationSentFor = (guest: Guest, wedding: Wedding): boolean =>
  Boolean(guest.invitationSent || (wedding === 'civil' && guest.civilInvitationSentAt));

@Component({
  selector: 'app-guests',
  standalone: true,
  imports: [FormsModule, BadgeComponent, IconComponent, GuestModalComponent, ConfirmDialogComponent],
  templateUrl: './guests.component.html',
})
export class GuestsComponent {
  readonly store = inject(WeddingStore);
  private readonly guestApi = inject(GuestApiService);
  private readonly housingApi = inject(HousingApiService);
  private readonly seatingApi = inject(SeatingApiService);
  private readonly civilApi = inject(CivilApiService);
  private readonly toast = inject(ToastService);
  private readonly route = inject(ActivatedRoute);
  private readonly changeDetector = inject(ChangeDetectorRef, { optional: true });
  private readonly injector = inject(Injector);
  readonly auth = inject(AuthService);
  readonly importInput = viewChild<ElementRef<HTMLInputElement>>('importInput');
  readonly categoryOptions = GUEST_CATEGORIES;
  private readonly compactQuery = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia(COMPACT_LABELS_QUERY) : null;
  /** Short category names (« Famille A ») while the table is narrow, first names (« Famille Alice ») otherwise. */
  readonly compactLabels = signal(this.compactQuery?.matches ?? false);
  readonly categoryChoices = computed(() => this.compactLabels() ? CATEGORY_CHOICES.short : CATEGORY_CHOICES.long);
  readonly plusOneChoices = computed(() => this.compactLabels() ? PLUS_ONE_CHOICES.short : PLUS_ONE_CHOICES.long);
  readonly rsvpOptions = RSVP_OPTIONS;
  readonly statusOptions: { value: GuestStatus; label: string }[] = [{ value: 'unsent', label: 'Non envoyée' }, ...RSVP_OPTIONS];
  readonly cats = CATS;
  readonly rsvpLabels = RSVP_LABELS;
  readonly eventLabels = EVENT_LABELS;
  readonly invitedTo = invitedTo;
  readonly plusOneId = plusOneGuestId;
  readonly weddings = [
    { key: 'civil' as const, name: 'mariage civil', short: 'Civil', sortKey: 'civilRsvp' as const },
    { key: 'religieux' as const, name: 'mariage religieux', short: 'Religieux', sortKey: 'rsvp' as const },
  ];
  rsvpOf(guest: Guest, wedding: Wedding): Rsvp {
    return wedding === 'civil' ? guest.civilRsvp ?? 'pending' : guest.rsvp;
  }
  plusOneRsvp(guest: Guest, wedding: Wedding): Rsvp {
    return weddingPeople(guest, wedding).find(person => person.isPlusOne)?.rsvp ?? 'pending';
  }
  /** An answer always shows; a pending answer reads « Non envoyée » until the invitation is sent. */
  statusOf(guest: Guest, wedding: Wedding, plusOne = false): GuestStatus {
    const rsvp = plusOne ? this.plusOneRsvp(guest, wedding) : this.rsvpOf(guest, wedding);
    return rsvp === 'pending' && !invitationSentFor(guest, wedding) ? 'unsent' : rsvp;
  }
  readonly wedding = signal<WeddingView>(defaultWeddingView());
  /** The civil list only shows what matters for the civil wedding. */
  readonly civilOnly = computed(() => this.wedding() === 'civil');
  /** One status column for the list shown; both on « Tous les contacts ». */
  readonly shownWeddings = computed(() => {
    const view = this.wedding();
    return view === 'tous' ? this.weddings : this.weddings.filter(w => w.key === view);
  });
  readonly search = signal('');
  readonly categoryFilter = signal<GuestCategory | 'all'>('all');
  readonly rsvpFilter = signal<Rsvp | 'all'>('all');
  readonly bedFilter = signal<BedFilter>('all');
  readonly sortBy = signal<GuestSortKey>('category');
  readonly sortDir = signal<SortDir>('asc');
  editingGuest: Guest | null = null;
  isAdding = false;
  importError = '';
  importMessage = '';
  isImporting = false;
  isExporting = false;
  isSaving = false;
  rsvpBusyId: string | null = null;
  importPreview: ImportPreviewRow[] | null = null;
  skippedImportRows = 0;
  guestPendingDeletion: Guest | null = null;
  /** Couples mode: click a single guest, then their partner, to make them a couple. */
  readonly coupleMode = signal(false);
  /** The first guest clicked in couples mode. */
  readonly coupleFirstId = signal<string | null>(null);
  /** The row the heart of a linked couple just jumped to, briefly highlighted. */
  readonly flashedId = signal<string | null>(null);
  coupleSaving = false;
  guestPendingInvite: Guest | null = null;
  readonly inviteBusyIds = signal<Set<string>>(new Set());
  readonly lastInviteLink = signal<{ guestName: string; url: string } | null>(null);

  /** The three lists, each with its number of people. */
  readonly listTabs = computed(() => {
    const guests = this.store.guests();
    const view = this.wedding();
    const people = (wedding: Wedding) => guests.flatMap(guest => weddingPeople(guest, wedding)).length;
    return [
      { key: 'civil' as const, label: 'Civil', people: people('civil') },
      { key: 'religieux' as const, label: 'Religieux', people: people('religieux') },
      { key: 'tous' as const, label: 'Tous', people: this.store.countGuestList(guests) },
    ].map(tab => ({ ...tab, active: tab.key === view }));
  });

  /** Figures for the list shown; on a wedding list each tile also filters the table. */
  readonly statTiles = computed((): StatTile[] => {
    const guests = this.store.guests();
    const view = this.wedding();
    if (view === 'tous') {
      const count = (keep: (guest: Guest) => boolean) => this.store.countGuestList(guests.filter(keep));
      const civil = (guest: Guest) => invitedTo(guest, 'civil');
      const religious = (guest: Guest) => invitedTo(guest, 'religieux');
      return [
        { key: 'both', label: 'Aux deux mariages', value: count(guest => civil(guest) && religious(guest)) },
        { key: 'civil', label: 'Civil seulement', value: count(guest => civil(guest) && !religious(guest)) },
        { key: 'religious', label: 'Religieux seulement', value: count(guest => religious(guest) && !civil(guest)) },
      ];
    }
    const people = guests.flatMap(guest => weddingPeople(guest, view).map(person => ({ person, guest })));
    const count = (rsvp: Rsvp) => people.filter(({ person }) => person.rsvp === rsvp).length;
    const unsent = people.filter(({ person, guest }) => person.rsvp === 'pending' && !invitationSentFor(guest, view)).length;
    const coming = people.filter(({ person }) => person.rsvp !== 'declined');
    const tiles: StatTile[] = [
      { key: 'confirmed', label: 'Confirmés', value: count('confirmed'), tone: 'confirmed', rsvp: 'confirmed' },
      { key: 'pending', label: 'En attente', value: count('pending'), tone: 'pending', rsvp: 'pending',
        note: unsent ? `dont ${unsent} pas encore invité${unsent > 1 ? 's' : ''}` : undefined },
      { key: 'declined', label: 'Déclinés', value: count('declined'), tone: 'declined', rsvp: 'declined' },
    ];
    if (view === 'religieux') {
      tiles.push({ key: 'bed', label: 'Besoin d’un couchage', value: coming.filter(({ guest }) => guest.needsHousing).length,
        tone: 'bed', bed: 'needsBed' });
    } else if (this.auth.can('housing')) {
      const stays = this.civilStays();
      const onSite = coming.filter(({ person }) => !stays.get(person.id)?.offsite);
      const noRoom = onSite.filter(({ person }) => !stays.get(person.id)?.roomId).length;
      tiles.push(
        { key: 'onSite', label: 'Dorment sur place', value: onSite.length, tone: 'bed', bed: 'onSite',
          note: noRoom ? `dont ${noRoom} sans chambre` : 'tous ont une chambre' },
        { key: 'offsite', label: 'Rentrent chez eux', value: coming.length - onSite.length, bed: 'offsite' },
      );
    }
    return tiles;
  });

  tileActive(tile: StatTile): boolean {
    return (tile.rsvp !== undefined && this.rsvpFilter() === tile.rsvp) || (tile.bed !== undefined && this.bedFilter() === tile.bed);
  }

  /** A second click on the active tile shows the whole list again. */
  toggleTile(tile: StatTile): void {
    const active = this.tileActive(tile);
    this.rsvpFilter.set(!active && tile.rsvp ? tile.rsvp : 'all');
    this.bedFilter.set(!active && tile.bed ? tile.bed : 'all');
  }

  clearFilters(): void {
    this.search.set('');
    this.categoryFilter.set('all');
    this.rsvpFilter.set('all');
    this.bedFilter.set('all');
  }

  private matchesBed(guest: Guest, filter: BedFilter): boolean {
    if (filter === 'all') return true;
    if (filter === 'needsBed') return Boolean(guest.needsHousing);
    const stays = this.civilStays();
    return civilPeople(guest).some(person => person.rsvp !== 'declined' && !stays.get(person.id)?.offsite === (filter === 'onSite'));
  }

  readonly filteredGuests = computed(() => {
    const query = this.search().trim().toLowerCase();
    const cat = this.categoryFilter();
    const rsvp = this.rsvpFilter();
    const bed = this.bedFilter();
    const view = this.wedding();
    const sortBy = this.sortBy();
    const direction = this.sortDir() === 'asc' ? 1 : -1;
    const shown: Wedding[] = view === 'tous' ? ['civil', 'religieux'] : [view];
    return this.store.guests().filter(guest => {
      if (view !== 'tous' && !invitedTo(guest, view)) return false;
      if (cat !== 'all' && guest.category !== cat && guest.plusOneCategory !== cat) return false;
      if (rsvp !== 'all' && !shown.some(wedding => weddingPeople(guest, wedding).some(person => person.rsvp === rsvp))) return false;
      if (!this.matchesBed(guest, bed)) return false;
      const searchableName = `${guest.firstName} ${guest.lastName} ${guest.plusOneName} ${guest.kids.map(kid => kid.name).join(' ')} ${guest.dietary} ${guest.notes}`.toLowerCase();
      return !query || searchableName.includes(query);
    }).sort((a, b) => this.sortValue(a, sortBy).localeCompare(this.sortValue(b, sortBy), 'fr') * direction);
  });

  readonly filtersActive = computed(() =>
    Boolean(this.search().trim()) || this.categoryFilter() !== 'all' || this.rsvpFilter() !== 'all' || this.bedFilter() !== 'all',
  );

  /** The tiles differ from one list to the other, so their filters are reset. */
  showWedding(view: WeddingView): void {
    this.wedding.set(view);
    this.rsvpFilter.set('all');
    this.bedFilter.set('all');
  }

  constructor() {
    const onWidth = (event: MediaQueryListEvent) => this.compactLabels.set(event.matches);
    this.compactQuery?.addEventListener('change', onWidth);
    inject(DestroyRef).onDestroy(() => this.compactQuery?.removeEventListener('change', onWidth));
    // The command palette links here with ?recherche=<name>, also while this page is already open.
    this.route.queryParamMap.pipe(takeUntilDestroyed()).subscribe(params => {
      const recherche = params.get('recherche');
      if (recherche) this.search.set(recherche);
    });
    void this.loadCivilStays();
  }

  /** Civil stays by person id: who sleeps at home (offsite) and who already has a room. */
  readonly civilStays = signal(new Map<string, CivilStay>());

  private async loadCivilStays(): Promise<void> {
    if (!this.auth.can('housing')) return;
    try {
      this.setCivilStays((await this.civilApi.load()).stays);
    } catch {
      // The toggle then reads « Oui » for everyone; the civil page shows the real state.
    }
  }

  private setCivilStays(stays: CivilStay[]): void {
    this.civilStays.set(new Map(stays.map(stay => [stay.personId, stay])));
  }

  sleepsOnSiteCivil(personId: string): boolean {
    return !this.civilStays().get(personId)?.offsite;
  }

  /** Same switch as « Ne dort pas sur place » on the civil page; marking someone as sleeping at home frees their room. */
  async toggleCivilSleep(personId: string, name: string): Promise<void> {
    if (!this.auth.can('housing', 'edit') || this.rsvpBusyId) return;
    const stay = this.civilStays().get(personId);
    const offsite = !stay?.offsite;
    this.rsvpBusyId = personId;
    try {
      this.setCivilStays((await this.civilApi.saveStay(personId, { offsite })).stays);
      if (offsite && stay?.roomId) this.toast.success(`${name} ne dort pas sur place ; sa chambre au civil est libérée.`);
    } catch (error) {
      this.toast.error(apiError(error, 'Impossible de modifier le couchage au civil.'));
    } finally {
      this.rsvpBusyId = null;
      this.changeDetector?.markForCheck();
    }
  }

  openAdd(): void {
    if (!this.auth.can('guests', 'edit')) return;
    this.isAdding = true;
    this.editingGuest = null;
  }

  closeModal(): void {
    if (this.isSaving) return;
    this.isAdding = false;
    this.editingGuest = null;
  }

  setSort(key: GuestSortKey): void {
    if (this.sortBy() === key) {
      this.sortDir.set(this.sortDir() === 'asc' ? 'desc' : 'asc');
      return;
    }
    this.sortBy.set(key);
    this.sortDir.set('asc');
  }

  sortBySide(): void {
    this.sortBy.set('category');
    this.sortDir.set('asc');
  }

  sortByName(): void {
    this.sortBy.set('name');
    this.sortDir.set('asc');
  }

  sortLabel(key: GuestSortKey): string {
    if (this.sortBy() !== key) return '';
    return this.sortDir() === 'asc' ? '↑' : '↓';
  }

  arrivalLabel(guest: Guest): string {
    if (!guest.arrivalDate) return '-';
    return new Intl.DateTimeFormat('fr-FR', { weekday: 'short', day: 'numeric', month: 'short' })
      .format(new Date(`${guest.arrivalDate}T12:00:00`));
  }

  async saveGuest(guest: Guest): Promise<void> {
    if (!this.auth.can('guests', 'edit') || this.isSaving) return;
    this.isSaving = true;
    try {
      if (this.editingGuest) {
        const original = this.editingGuest;
        const patch = Object.fromEntries(Object.entries(guest).filter(([key, value]) =>
          JSON.stringify(value) !== JSON.stringify(original[key as keyof Guest])));
        const savedGuest = await this.guestApi.updateGuest({ ...patch, id: guest.id });
        this.store.updateGuest(savedGuest);
      } else {
        const savedGuest = await this.guestApi.createGuest({ ...guest, id: guest.id || gid() });
        this.store.addGuest(savedGuest);
      }
      this.isAdding = false;
      this.editingGuest = null;
      this.toast.success('Foyer enregistré. Les personnes ayant décliné sont retirées des chambres et des tables.');
    } catch (error) {
      this.toast.error(apiError(error, "Impossible d'enregistrer l'invité."));
    } finally {
      this.isSaving = false;
    }
  }

  /** A guest alone, without +1 or children: may join someone as their +1. */
  isSingle(guest: Guest): boolean {
    return guest.category !== 'maries' && !guest.hasPlusOne && !guest.partnerId && !guest.kids.length;
  }

  private readonly guestById = computed(() => new Map(this.store.guests().map(guest => [guest.id, guest])));

  /** The other half of a linked couple (two witnesses or family members, each on their own line). */
  partnerOf(guest: Guest): Guest | null {
    return guest.partnerId ? this.guestById().get(guest.partnerId) ?? null : null;
  }

  /** The heart of a linked couple scrolls to the other one, clearing the filters or showing every list if needed. */
  goToPartner(guest: Guest): void {
    const partnerId = guest.partnerId;
    if (!partnerId) return;
    const shown = () => this.filteredGuests().some(item => item.id === partnerId);
    if (!shown()) this.clearFilters();
    if (!shown()) this.showWedding('tous');
    this.flashedId.set(partnerId);
    afterNextRender(() => document.getElementById(`guest-${partnerId}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' }), { injector: this.injector });
    setTimeout(() => { if (this.flashedId() === partnerId) this.flashedId.set(null); }, 2400);
  }

  readonly coupleFirst = computed(() => this.store.guests().find(guest => guest.id === this.coupleFirstId()) ?? null);

  /** Two single guests sharing a last name, alone with it in the list: most likely a couple entered as two lines. */
  readonly coupleSuggestions = computed(() => {
    const key = (guest: Guest) => guest.lastName.trim().toLocaleLowerCase('fr').normalize('NFD').replace(/\p{M}/gu, '');
    const byName = new Map<string, Guest[]>();
    for (const guest of this.store.guests()) {
      if (key(guest)) byName.set(key(guest), [...(byName.get(key(guest)) ?? []), guest]);
    }
    return [...byName.values()]
      .filter(group => group.length === 2 && group.every(guest => this.isSingle(guest)))
      // The one with an e-mail or an invitation link keeps their entry.
      .map(group => [...group].sort((a, b) => Number(Boolean(b.email || b.hasInviteLink)) - Number(Boolean(a.email || a.hasInviteLink))) as [Guest, Guest])
      .slice(0, 8);
  });

  toggleCoupleMode(): void {
    if (!this.auth.can('guests', 'edit')) return;
    this.coupleMode.update(on => !on);
    this.coupleFirstId.set(null);
  }

  /** First click picks the guest, second click on another single guest makes them a couple; clicking the picked one again unpicks it. */
  pickForCouple(guest: Guest): void {
    if (!this.coupleMode() || this.coupleSaving || !this.isSingle(guest)) return;
    const first = this.coupleFirst();
    if (!first) this.coupleFirstId.set(guest.id);
    else if (first.id === guest.id) this.coupleFirstId.set(null);
    else void this.formCouple(first, guest);
  }

  /** Clicking a row in couples mode picks it, except on its own controls (answers, category, buttons). */
  onCoupleRowClick(guest: Guest, event: MouseEvent): void {
    if ((event.target as HTMLElement).closest('button, select, input, a')) return;
    this.pickForCouple(guest);
  }

  async formCouple(guest: Guest, partner: Guest): Promise<void> {
    if (this.coupleSaving) return;
    this.coupleSaving = true;
    try {
      const guests = await this.guestApi.formCouple(guest.id, partner.id);
      this.store.replaceGuests(guests);
      this.coupleFirstId.set(null);
      const linked = guests.some(item => item.id === guest.id && item.partnerId === partner.id);
      if (!linked) await this.reloadPlacements();
      this.toast.success(linked
        ? `${guest.firstName} et ${partner.firstName} sont en couple. Chacun garde sa ligne et sa place.`
        : `${guest.firstName} et ${partner.firstName} forment un couple.`);
    } catch (error) {
      this.toast.error(apiError(error, 'Impossible de former le couple.'));
    } finally {
      this.coupleSaving = false;
      this.changeDetector?.markForCheck();
    }
  }

  async splitCouple(guest: Guest): Promise<void> {
    const partner = this.partnerOf(guest);
    if (!this.auth.can('guests', 'edit') || this.coupleSaving || (!guest.hasPlusOne && !partner)) return;
    this.coupleSaving = true;
    try {
      this.store.replaceGuests(await this.guestApi.splitCouple(guest.id));
      if (partner) {
        this.toast.success(`${guest.firstName} et ${partner.firstName} ne sont plus reliés.`);
      } else {
        await this.reloadPlacements();
        this.toast.success(`${guest.plusOneName || 'L’accompagnant'} a de nouveau sa propre ligne.`);
      }
    } catch (error) {
      this.toast.error(apiError(error, 'Impossible de séparer le couple.'));
    } finally {
      this.coupleSaving = false;
      this.changeDetector?.markForCheck();
    }
  }

  /** Rooms, tables and civil stays moved to another person id: reload them. */
  private async reloadPlacements(): Promise<void> {
    await Promise.all([
      this.auth.can('housing') ? this.housingApi.loadHousing().then(houses => this.store.replaceHouses(houses)) : null,
      this.auth.can('seating') ? this.seatingApi.loadTables().then(tables => this.store.replaceTables(tables)) : null,
      this.loadCivilStays(),
    ]);
  }

  requestDeleteGuest(guest: Guest): void {
    if (!this.auth.can('guests', 'edit')) return;
    this.guestPendingDeletion = guest;
  }

  cancelDeleteGuest(): void {
    this.guestPendingDeletion = null;
  }

  async confirmDeleteGuest(): Promise<void> {
    const guest = this.guestPendingDeletion;
    if (!guest) return;
    this.guestPendingDeletion = null;
    await this.deleteGuest(guest.id);
  }

  private async deleteGuest(id: string): Promise<void> {
    try {
      await this.guestApi.deleteGuest(id);
      const partner = this.store.guests().find(guest => guest.partnerId === id);
      this.store.deleteGuest(id);
      if (partner) this.store.updateGuest({ ...partner, partnerId: null });
      if (this.importPreview) {
        this.importPreview = this.importPreview.map(row =>
          row.targetId === id ? { ...row, targetId: 'new' } : row,
        );
      }
    } catch {
      this.toast.error("Impossible de supprimer l'invité.");
    }
  }

  openImportPicker(): void {
    this.importInput()?.nativeElement.click();
  }

  async exportGuests(): Promise<void> {
    this.isExporting = true;
    try {
      const XLSX = (await import('xlsx')) as ExcelWriter;
      const rows = exportGuestRows(this.store.guests());
      const workbook = XLSX.utils.book_new();
      const sheet = XLSX.utils.json_to_sheet(rows);
      XLSX.utils.book_append_sheet(workbook, sheet, 'Invités');
      XLSX.writeFile(workbook, 'invites.xlsx');
    } catch {
      this.toast.error("Impossible d'exporter les invités.");
    } finally {
      this.isExporting = false;
      this.changeDetector?.markForCheck();
    }
  }

  /** « Non envoyée » clears the sent mark (answer back to pending); any other choice also marks the invitation sent. */
  async updateRsvp(guest: Guest, status: GuestStatus, selectEl?: HTMLSelectElement, wedding: Wedding = 'religieux', plusOne = false): Promise<void> {
    const current = this.statusOf(guest, wedding, plusOne);
    const field = plusOne
      ? (wedding === 'civil' ? 'civilPlusOneRsvp' : 'plusOneRsvp')
      : (wedding === 'civil' ? 'civilRsvp' : 'rsvp');
    if (!this.auth.can('guests', 'edit') || this.rsvpBusyId) {
      if (selectEl) selectEl.value = current;
      return;
    }
    if (current === status) return;
    const rsvp: Rsvp = status === 'unsent' ? 'pending' : status;
    this.rsvpBusyId = guest.id;
    try {
      const savedGuest = await this.guestApi.updateGuest({ id: guest.id, [field]: rsvp, invitationSent: status !== 'unsent' });
      this.store.updateGuest(savedGuest);
      if (rsvp === 'declined' && wedding === 'religieux') this.toast.success('Réponse enregistrée ; chambre et siège libérés pour cette personne.');
    } catch (error) {
      if (selectEl) selectEl.value = current;
      this.toast.error(apiError(error, "Impossible de modifier le RSVP."));
    } finally {
      this.rsvpBusyId = null;
      this.changeDetector?.markForCheck();
    }
  }

  /** Dropdown value: the category, plus the role for parents and siblings inside a family ("famille-elle|parent"). */
  categoryValue(guest: Guest): string {
    const role = familyRole(guest);
    return role ? `${guest.category}|${role}` : guest.category;
  }

  categoryName(category: GuestCategory): string {
    return this.compactLabels() ? this.cats[category].short : this.cats[category].label;
  }

  categoryLabel(guest: Guest): string {
    const role = familyRole(guest);
    return this.categoryName(guest.category) + (role ? ` · ${FAMILY_ROLE_LABELS[role]}` : '');
  }

  /** The +1 keeps their own category, changed from their own row. */
  async updatePlusOneCategory(guest: Guest, category: GuestCategory, selectEl?: HTMLSelectElement): Promise<void> {
    const current = guest.plusOneCategory ?? guest.category;
    if (!this.auth.can('guests', 'edit') || this.rsvpBusyId) {
      if (selectEl) selectEl.value = current;
      return;
    }
    if (category === current) return;
    this.rsvpBusyId = guest.id;
    try {
      this.store.updateGuest(await this.guestApi.updateGuest({ id: guest.id, plusOneCategory: category }));
    } catch (error) {
      if (selectEl) selectEl.value = current;
      this.toast.error(apiError(error, 'Impossible de modifier la catégorie.'));
    } finally {
      this.rsvpBusyId = null;
      this.changeDetector?.markForCheck();
    }
  }

  /** Changes the guest's own category; a +1 keeps theirs. */
  async updateCategory(guest: Guest, value: string, selectEl?: HTMLSelectElement): Promise<void> {
    const current = this.categoryValue(guest);
    if (!this.auth.can('guests', 'edit') || this.rsvpBusyId) {
      if (selectEl) selectEl.value = current;
      return;
    }
    if (value === current) return;
    const [category, role] = value.split('|') as [GuestCategory, FamilyRole | undefined];
    const wasFamilyRole = guest.organizationRole === 'parent' || guest.organizationRole === 'sibling';
    const organizationRole: OrganizationRole = role ?? (wasFamilyRole ? 'other' : guest.organizationRole);
    this.rsvpBusyId = guest.id;
    try {
      this.store.updateGuest(await this.guestApi.updateGuest({ id: guest.id, category, organizationRole }));
    } catch (error) {
      if (selectEl) selectEl.value = current;
      this.toast.error(apiError(error, 'Impossible de modifier la catégorie.'));
    } finally {
      this.rsvpBusyId = null;
      this.changeDetector?.markForCheck();
    }
  }

  /** Adds the household to the other wedding's list; its answers there start as pending. */
  async invite(guest: Guest, wedding: Wedding): Promise<void> {
    if (!this.auth.can('guests', 'edit') || this.rsvpBusyId) return;
    this.rsvpBusyId = guest.id;
    try {
      const savedGuest = await this.guestApi.updateGuest(wedding === 'civil'
        ? { id: guest.id, invitedCivil: true }
        : { id: guest.id, invitedReligious: true });
      this.store.updateGuest(savedGuest);
      this.toast.success(`Foyer ${guest.firstName} ${guest.lastName} ajouté au mariage ${wedding}.`.replace(/\s+/g, ' '));
    } catch (error) {
      this.toast.error(apiError(error, 'Impossible de modifier l’invitation.'));
    } finally {
      this.rsvpBusyId = null;
      this.changeDetector?.markForCheck();
    }
  }

  /** The household asks (or no longer asks) for a bed; Hébergement lists it under « Couchage demandé ». */
  async toggleHousing(guest: Guest): Promise<void> {
    if (!this.auth.can('guests', 'edit') || this.rsvpBusyId) return;
    this.rsvpBusyId = guest.id;
    try {
      this.store.updateGuest(await this.guestApi.updateGuest({ id: guest.id, needsHousing: !guest.needsHousing }));
    } catch (error) {
      this.toast.error(apiError(error, 'Impossible de modifier le besoin de couchage.'));
    } finally {
      this.rsvpBusyId = null;
      this.changeDetector?.markForCheck();
    }
  }

  async onImportGuests(event: Event): Promise<void> {
    if (!this.auth.can('guests', 'edit') || this.isImporting) return;
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    this.importError = '';
    this.importMessage = '';
    this.importPreview = null;
    this.skippedImportRows = 0;

    if (!file) return;

    this.isImporting = true;

    try {
      const importResult = await parseGuestWorkbook(file);
      if (!importResult.guests.length) {
        this.importError = 'Aucun invité valide trouvé dans le fichier.';
        return;
      }

      this.importPreview = previewGuestImport(importResult.guests, this.store.guests());
      this.skippedImportRows = importResult.skippedRows;
    } catch (error) {
      this.importError = error instanceof Error ? error.message : 'Import impossible. Vérifiez le fichier.';
    } finally {
      this.isImporting = false;
      this.changeDetector?.markForCheck();
    }
  }

  importCount(kind: 'new' | 'update'): number {
    return (this.importPreview ?? []).filter(row => kind === 'new' ? row.targetId === 'new' : !['new', 'unresolved', 'skip'].includes(row.targetId)).length;
  }

  importDetails(row: ImportPreviewRow): string[] {
    const g = row.guest;
    return [
      g.email !== undefined ? `E-mail : ${g.email || 'aucun'}` : '',
      g.rsvp ? `RSVP principal : ${this.rsvpLabels[g.rsvp]}` : '',
      g.category ? `Catégorie : ${this.cats[g.category].label}` : '',
      g.organizationRole ? `Rôle : ${g.organizationRole}` : '',
      g.hasPlusOne !== undefined ? `Accompagnateur : ${g.hasPlusOne ? g.plusOneName || 'sans nom' : 'aucun'}` : '',
      g.plusOneRsvp ? `RSVP accompagnateur : ${this.rsvpLabels[g.plusOneRsvp]}` : '',
      g.kids !== undefined ? `Enfants : ${g.kids.map(kid => `${kid.name} (${kid.age === '' ? 'âge non renseigné' : kid.age + ' ans'}${kid.rsvp ? ', ' + this.rsvpLabels[kid.rsvp] : ''})`).join(', ') || 'aucun'}` : '',
      g.needsHousing !== undefined ? `Couchage demandé : ${g.needsHousing ? 'oui' : 'non'}` : '',
      g.dietary !== undefined ? `Alimentation : ${g.dietary || 'non renseignée'}` : '',
      g.events !== undefined ? `Événements : ${g.events.map(key => this.eventLabels[key]).join(', ') || 'aucun'}` : '',
      g.transport !== undefined ? `Transport : ${g.transport || 'non renseigné'}` : '',
      g.notes !== undefined ? `Notes : ${g.notes || 'aucune'}` : '',
    ].filter(Boolean);
  }

  importReady(): boolean {
    const rows = (this.importPreview ?? []).filter(row => row.targetId !== 'skip');
    const targets = rows.filter(row => row.targetId !== 'new').map(row => row.targetId);
    return rows.length > 0 && !targets.includes('unresolved') && new Set(targets).size === targets.length;
  }

  async confirmImport(): Promise<void> {
    if (!this.auth.can('guests', 'edit') || this.isImporting || !this.importReady()) return;
    this.isImporting = true;
    this.importError = '';
    try {
      const rows = this.importPreview!.filter(row => row.targetId !== 'skip');
      const savedGuests = await this.guestApi.mergeGuests(rows.map(row => importPayload(row, this.store.guests())));
      this.store.replaceGuests(savedGuests);
      this.importMessage = `${rows.length} foyers importés. Les autres foyers et les liens d’invitation existants sont conservés.`;
      this.importPreview = null;
    } catch (error) {
      this.importError = apiError(error, error instanceof Error ? error.message : 'Import impossible. Aucune modification enregistrée.');
    } finally {
      this.isImporting = false;
      this.changeDetector?.markForCheck();
    }
  }


  isInviteBusy(guestId: string): boolean {
    return this.inviteBusyIds().has(guestId);
  }

  private setInviteBusy(guestId: string, busy: boolean): void {
    this.inviteBusyIds.update(current => {
      const next = new Set(current);
      if (busy) next.add(guestId);
      else next.delete(guestId);
      return next;
    });
  }

  private async copyUrlOrShowFallback(guest: Guest, path: string, successMessage: string, fallbackErrorMessage: string): Promise<void> {
    const url = `${window.location.origin}${path}`;
    try {
      await navigator.clipboard.writeText(url);
      this.lastInviteLink.set(null);
      this.toast.success(successMessage);
    } catch {
      this.lastInviteLink.set({ guestName: `${guest.firstName} ${guest.lastName}`.trim(), url });
      this.toast.error(fallbackErrorMessage);
    }
  }

  /** civil: the link to the civil wedding invitation instead of the RSVP page. */
  async copyInviteLink(guest: Guest, civil = false): Promise<void> {
    if (!this.auth.can('guests', 'edit') || this.isInviteBusy(guest.id)) return;
    this.setInviteBusy(guest.id, true);
    try {
      let path: string;
      try {
        const link = await this.guestApi.issueInviteLink(guest.id);
        this.store.updateGuest({ ...guest, hasInviteLink: true });
        path = link.path;
      } catch {
        this.toast.error('Impossible de créer le lien d’invitation.');
        return;
      }
      await this.copyUrlOrShowFallback(
        guest,
        civil ? `${path}/civil` : path,
        civil ? 'Lien de l’invitation au civil copié.' : 'Lien d’invitation copié.',
        'Lien généré, mais copie automatique impossible. Copiez-le ci-dessous.',
      );
    } finally {
      this.setInviteBusy(guest.id, false);
    }
  }

  requestRegenerateInvite(guest: Guest): void {
    if (!this.auth.can('guests', 'edit') || this.isInviteBusy(guest.id)) return;
    this.guestPendingInvite = guest;
  }

  cancelRegenerateInvite(): void {
    this.guestPendingInvite = null;
  }

  async confirmRegenerateInvite(): Promise<void> {
    const guest = this.guestPendingInvite;
    if (!guest || this.isInviteBusy(guest.id)) return;
    this.guestPendingInvite = null;
    this.setInviteBusy(guest.id, true);
    try {
      let path: string;
      try {
        const link = await this.guestApi.regenerateInviteLink(guest.id);
        this.store.updateGuest({ ...guest, hasInviteLink: true });
        path = link.path;
      } catch {
        this.toast.error('Impossible de régénérer le lien.');
        return;
      }
      await this.copyUrlOrShowFallback(
        guest,
        path,
        'Nouveau lien copié. L’ancien ne fonctionne plus.',
        'Nouveau lien généré (l’ancien ne fonctionne plus), mais copie automatique impossible. Copiez-le ci-dessous.',
      );
    } finally {
      this.setInviteBusy(guest.id, false);
    }
  }

  private sortValue(guest: Guest, key: GuestSortKey): string {
    const name = `${guest.lastName} ${guest.firstName}`.trim();
    // Side order of CATS (Famille A, Témoin A, Famille J, …), parents then siblings first in a family, then by name.
    if (key === 'category') {
      const role = familyRole(guest);
      return `${String(Object.keys(this.cats).indexOf(guest.category)).padStart(2, '0')}${role ? FAMILY_ROLE_RANK[role] : 2} ${name}`;
    }
    const statusLabel = (wedding: Wedding) => {
      const status = this.statusOf(guest, wedding);
      return status === 'unsent' ? 'Non envoyée' : this.rsvpLabels[status];
    };
    if (key === 'rsvp') return invitedTo(guest, 'religieux') ? statusLabel('religieux') : '~';
    if (key === 'civilRsvp') return invitedTo(guest, 'civil') ? statusLabel('civil') : '~';
    return name;
  }
}
