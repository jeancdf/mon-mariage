import { Component, computed, inject, signal } from '@angular/core';
import { CdkTrapFocus } from '@angular/cdk/a11y';
import { CdkDrag, CdkDragDrop, CdkDropList, CdkDropListGroup } from '@angular/cdk/drag-drop';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { AuthService } from '../../auth/auth.service';
import { GuestApiService } from '../../data/guest-api.service';
import { WeddingStore } from '../../data/store';
import {
  CivilAmbiance, CivilApiService, CivilInvitationsSummary, CivilRoom, CivilRoomInput, CivilState, CivilStay, CivilVenue,
  MAX_ROOM_PHOTOS,
} from '../../data/civil-api.service';
import { apiError } from '../../shared/api-error';
import { AutofocusDirective } from '../../shared/autofocus.directive';
import { ConfirmDialogComponent } from '../../shared/confirm-dialog.component';
import { GuestSidebarComponent } from '../../shared/guest-sidebar.component';
import { IconComponent } from '../../shared/icon.component';
import { ToastService } from '../../shared/toast.service';
import { GuestPerson, frenchDate, frenchTime, plusOneGuestId, stayDatesLabel } from '../../shared/wedding-utils';
import { shrinkPhoto } from './shrink-photo';

interface Movement { at: string; person: GuestPerson; kind: 'arrival' | 'departure'; room: string }
interface PairSuggestion { partnerId: string; partnerName: string; roomId: string }

const emptyRoom = (building = ''): CivilRoomInput => ({ building, name: '', floor: '', bedType: 'double', beds: 1, bedding: '', ambiance: '' });
export const AMBIANCES: { value: Exclude<CivilAmbiance, ''>; label: string }[] = [
  { value: 'calme', label: 'Calme' },
  { value: 'bruyante', label: 'Bruyante' },
  { value: 'passage', label: 'De passage' },
];
const collator = new Intl.Collator('fr', { numeric: true, sensitivity: 'base' });

@Component({
  selector: 'app-civil',
  standalone: true,
  imports: [
    FormsModule, RouterLink, CdkDrag, CdkDropList, CdkDropListGroup, IconComponent, GuestSidebarComponent, ConfirmDialogComponent,
    AutofocusDirective, CdkTrapFocus,
  ],
  templateUrl: './civil.component.html',
  host: { class: 'split-pane-host', '(document:keydown)': 'onKeydown($event)' },
})
export class CivilComponent {
  private readonly api = inject(CivilApiService);
  private readonly toast = inject(ToastService);
  private readonly guestApi = inject(GuestApiService);
  private readonly store = inject(WeddingStore);
  readonly auth = inject(AuthService);

  readonly state = signal<CivilState | null>(null);
  readonly loading = signal(true);
  readonly loadError = signal('');
  readonly saving = signal(false);
  readonly dragging = signal(false);
  /** Add, edit and delete controls stay hidden until the organiser asks for them. */
  readonly managing = signal(false);
  readonly uploading = signal(false);
  /** Photo shown full size: which room and which of its photos. */
  readonly viewer = signal<{ roomId: string; index: number } | null>(null);
  /** After someone gets a room: offer it to their partner too, as on Hébergement. */
  readonly pairSuggestion = signal<PairSuggestion | null>(null);
  readonly ambiances = AMBIANCES;
  readonly maxPhotos = MAX_ROOM_PHOTOS;

  /** Side panel open over the page: the venue's details, or the e-mail invitations. */
  readonly panel = signal<'venue' | 'invitations' | null>(null);
  editingVenue = false;
  venueForm: CivilVenue = {
    name: '', address: '', notes: '', startsOn: '', endsOn: '', townHall: '', ceremonyTime: '', cocktailTime: '', rsvpDeadline: '',
  };
  addingRoom = false;
  roomForm: CivilRoomInput = emptyRoom();
  editingRoomId: string | null = null;
  editRoomForm: CivilRoomInput = emptyRoom();
  roomPendingDeletion: CivilRoom | null = null;
  /** Null until loaded, and for people who cannot edit guests. */
  readonly invitations = signal<CivilInvitationsSummary | null>(null);
  readonly sendingInvitations = signal(false);
  readonly invitationsError = signal('');
  confirmingInvitations = false;
  readonly invitationsToSend = computed(() => {
    const summary = this.invitations();
    return summary ? summary.total - summary.sent : 0;
  });

  selectedPersonId = '';
  stayRoomId = '';
  stayArrival = '';
  stayDeparture = '';
  stayOffsite = false;

  readonly people = computed(() => this.state()?.people ?? []);
  readonly personMap = computed(() => new Map(this.people().map(person => [person.id, person])));
  readonly stayMap = computed(() => new Map((this.state()?.stays ?? []).map(stay => [stay.personId, stay])));
  readonly roomMap = computed(() => new Map((this.state()?.rooms ?? []).map(room => [room.id, room])));
  readonly occupants = computed(() => {
    const byRoom = new Map<string, string[]>();
    for (const stay of this.state()?.stays ?? []) {
      if (stay.roomId) byRoom.set(stay.roomId, [...(byRoom.get(stay.roomId) ?? []), stay.personId]);
    }
    return byRoom;
  });
  readonly buildings = computed(() => {
    const groups = new Map<string, CivilRoom[]>();
    for (const room of this.state()?.rooms ?? []) groups.set(room.building, [...(groups.get(room.building) ?? []), room]);
    return [...groups].map(([name, rooms]) => ({ name, rooms }));
  });
  readonly buildingNames = computed(() => this.buildings().map(building => building.name));
  /** Waiting for a room: locals who sleep at home are not. */
  readonly withoutRoom = computed(() => this.people().filter(person => {
    const stay = this.stayMap().get(person.id);
    return !stay?.roomId && !stay?.offsite;
  }));
  readonly offsitePeople = computed(() => this.people().filter(person => this.stayMap().get(person.id)?.offsite));
  readonly totals = computed(() => {
    const rooms = this.state()?.rooms ?? [];
    return {
      capacity: rooms.reduce((sum, room) => sum + this.capacity(room), 0),
      occupied: rooms.reduce((sum, room) => sum + this.roomGuests(room).length, 0),
      expected: this.state()?.stays.length ?? 0,
    };
  });
  /** Arrivals and departures in time order, grouped by day. */
  readonly schedule = computed(() => {
    const movements: Movement[] = [];
    for (const stay of this.state()?.stays ?? []) {
      const person = this.personMap().get(stay.personId);
      if (!person) continue;
      const room = this.roomLabel(stay);
      if (stay.arrivalAt) movements.push({ at: stay.arrivalAt, person, kind: 'arrival', room });
      if (stay.departureAt) movements.push({ at: stay.departureAt, person, kind: 'departure', room });
    }
    movements.sort((a, b) => a.at.localeCompare(b.at) || collator.compare(this.fullName(a.person), this.fullName(b.person)));
    const days = new Map<string, Movement[]>();
    for (const movement of movements) {
      const day = movement.at.slice(0, 10);
      days.set(day, [...(days.get(day) ?? []), movement]);
    }
    return [...days].map(([day, items]) => ({ day, items }));
  });
  readonly viewed = computed(() => {
    const view = this.viewer();
    const room = view ? this.roomMap().get(view.roomId) : undefined;
    const photo = room?.photos[view!.index];
    return room && photo ? { room, photo, index: view!.index } : null;
  });
  readonly undated = computed(() => (this.state()?.stays ?? [])
    .filter(stay => !stay.arrivalAt || !stay.departureAt)
    .map(stay => this.personMap().get(stay.personId))
    .filter((person): person is GuestPerson => Boolean(person)));

  constructor() { void this.reload(); }

  async reload(): Promise<void> {
    this.loading.set(true);
    this.loadError.set('');
    void this.loadInvitations();
    try {
      this.state.set(await this.api.load());
    } catch (error) {
      this.loadError.set(apiError(error, 'Impossible de charger le mariage civil.'));
    } finally { this.loading.set(false); }
  }

  private async loadInvitations(): Promise<void> {
    if (!this.auth.can('guests', 'edit')) return;
    try {
      this.invitations.set(await this.api.loadInvitations());
      this.invitationsError.set('');
    } catch (error) {
      this.invitationsError.set(apiError(error, 'Impossible de charger les invitations par e-mail.'));
    }
  }

  async sendInvitations(): Promise<void> {
    this.confirmingInvitations = false;
    if (this.sendingInvitations()) return;
    const before = this.invitations()?.sent ?? 0;
    this.sendingInvitations.set(true);
    try {
      const summary = await this.api.sendInvitations();
      this.invitations.set(summary);
      const count = summary.sent - before;
      this.toast.success(`${count} invitation${count > 1 ? 's envoyées' : ' envoyée'} par e-mail.`);
    } catch (error) {
      this.toast.error(apiError(error, 'Impossible d’envoyer les invitations.'));
      await this.loadInvitations();
    } finally { this.sendingInvitations.set(false); }
    // The guest list shows the civil invitations as sent.
    this.guestApi.loadGuests().then(guests => this.store.replaceGuests(guests), () => undefined);
  }

  /** Runs one write, replaces the page state with the server's answer, and reports errors. */
  private async write(work: () => Promise<CivilState>, fallback: string, success?: string): Promise<boolean> {
    if (!this.auth.can('housing', 'edit') || this.saving()) return false;
    this.saving.set(true);
    try {
      this.state.set(await work());
      if (success) this.toast.success(success);
      return true;
    } catch (error) {
      this.toast.error(apiError(error, fallback));
      return false;
    } finally { this.saving.set(false); }
  }

  capacity(room: Pick<CivilRoom, 'beds' | 'bedType'>): number {
    return room.beds * (room.bedType === 'double' ? 2 : 1);
  }

  roomGuests(room: CivilRoom): string[] {
    return this.occupants().get(room.id) ?? [];
  }

  isRoomFull(room: CivilRoom): boolean {
    return this.roomGuests(room).length >= this.capacity(room);
  }

  freePlaces(room: CivilRoom): number {
    return Math.max(0, this.capacity(room) - this.roomGuests(room).length);
  }

  buildingOccupied(rooms: CivilRoom[]): number {
    return rooms.reduce((sum, room) => sum + this.roomGuests(room).length, 0);
  }

  buildingCapacity(rooms: CivilRoom[]): number {
    return rooms.reduce((sum, room) => sum + this.capacity(room), 0);
  }

  ambianceLabel(value: CivilAmbiance): string {
    return AMBIANCES.find(option => option.value === value)?.label ?? '';
  }

  bedLabel(room: CivilRoom): string {
    if (room.bedding) return room.bedding;
    const kind = room.bedType === 'double' ? 'double' : 'simple';
    return `${room.beds} lit${room.beds > 1 ? 's' : ''} ${kind}${room.beds > 1 ? 's' : ''}`;
  }

  fullName(person: GuestPerson): string {
    return `${person.firstName} ${person.lastName}`.trim();
  }

  personLabel(id: string): string {
    const person = this.personMap().get(id);
    if (!person) return 'Personne retirée';
    return `${this.fullName(person)}${person.isKid ? ' (enfant)' : person.isPlusOne ? ' (+1)' : ''}`;
  }

  roomLabel(stay: CivilStay | undefined): string {
    if (stay?.offsite) return 'Ne dort pas sur place';
    const room = stay?.roomId ? this.roomMap().get(stay.roomId) : undefined;
    return room ? `${room.building} · ${room.name}` : 'Sans chambre';
  }

  mapsUrl(address: string): string {
    return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(address)}`;
  }

  dayLabel(day: string): string {
    return new Date(`${day}T12:00:00Z`).toLocaleDateString('fr-FR', { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long' });
  }

  timeLabel(at: string): string {
    return `${Number(at.slice(11, 13))} h ${at.slice(14, 16)}`;
  }

  dateTimeLabel(at: string | null): string {
    return at ? `${this.dayLabel(at.slice(0, 10))} à ${this.timeLabel(at)}` : 'Non renseigné';
  }

  /** "Du vendredi 23 au dimanche 25 avril 2027", or empty while the dates are unknown. */
  stayDatesLabel(venue: CivilVenue): string {
    return stayDatesLabel(venue);
  }

  readonly frenchDate = frenchDate;

  /** "Mairie de Sens, à 15 h · cocktail à 17 h 30". */
  ceremonyLabel(venue: CivilVenue): string {
    return `${venue.townHall || 'mairie à préciser'}${venue.ceremonyTime ? `, à ${frenchTime(venue.ceremonyTime)}` : ''}`
      + (venue.cocktailTime ? ` · cocktail à ${frenchTime(venue.cocktailTime)}` : '');
  }

  venueDatesInvalid(): boolean {
    return Boolean(this.venueForm.startsOn && this.venueForm.endsOn && this.venueForm.endsOn < this.venueForm.startsOn);
  }

  openPanel(panel: 'venue' | 'invitations'): void {
    this.editingVenue = false;
    this.panel.set(panel);
  }

  closePanel(): void {
    this.editingVenue = false;
    this.panel.set(null);
  }

  // ── Venue ─────────────────────────────────────────────────────────
  startEditingVenue(): void {
    const venue = this.state()?.venue;
    if (!venue) return;
    this.venueForm = { ...venue };
    this.editingVenue = true;
  }

  async saveVenue(): Promise<void> {
    if (this.uploading() || !this.venueForm.name.trim() || this.venueDatesInvalid()) return;
    if (await this.write(() => this.api.updateVenue(this.venueForm), 'Impossible d’enregistrer le lieu.')) this.editingVenue = false;
  }

  // ── People ────────────────────────────────────────────────────────
  selectPerson(id: string): void {
    const stay = this.stayMap().get(id);
    this.selectedPersonId = id;
    this.stayRoomId = stay?.roomId ?? '';
    this.stayArrival = stay?.arrivalAt ?? '';
    this.stayDeparture = stay?.departureAt ?? '';
    this.stayOffsite = stay?.offsite ?? false;
  }

  selectedPerson(): GuestPerson | undefined {
    return this.selectedPersonId ? this.personMap().get(this.selectedPersonId) : undefined;
  }

  closePerson(): void {
    this.selectedPersonId = '';
  }

  stayInvalid(): boolean {
    return Boolean(this.stayArrival && this.stayDeparture && this.stayDeparture <= this.stayArrival);
  }

  async saveStay(): Promise<void> {
    if (this.uploading() || !this.selectedPersonId || this.stayInvalid()) return;
    const personId = this.selectedPersonId;
    const roomId = this.stayOffsite ? null : this.stayRoomId || null;
    this.pairSuggestion.set(null);
    const saved = await this.write(() => this.api.saveStay(personId, {
      roomId, offsite: this.stayOffsite,
      arrivalAt: this.stayArrival || null, departureAt: this.stayDeparture || null,
    }), 'Impossible d’enregistrer le séjour.', 'Séjour enregistré.');
    if (saved) {
      this.closePerson();
      if (roomId) this.suggestPartner(personId, roomId);
    }
  }

  async clearStay(): Promise<void> {
    if (this.uploading() || !this.selectedPersonId) return;
    const saved = await this.write(() => this.api.saveStay(this.selectedPersonId, { roomId: null, arrivalAt: null, departureAt: null, offsite: false }),
      'Impossible de retirer cette personne.', 'Chambre et horaires retirés.');
    if (saved) this.closePerson();
  }

  roomEnterPredicate = (room: CivilRoom) => (drag: CdkDrag<string>): boolean =>
    !this.roomGuests(room).includes(drag.data) && !this.isRoomFull(room);

  /** Drops on a room card; drops back on the sidebar arrive through its guestDropped output. */
  async onDrop(event: CdkDragDrop<CivilRoom>): Promise<void> {
    if (event.previousContainer === event.container) return;
    await this.moveTo(event.item.data as string, event.container.data);
  }

  async moveTo(personId: string, room: CivilRoom | null): Promise<void> {
    if (this.uploading()) return;
    if (room && this.isRoomFull(room)) {
      this.toast.error('Cette chambre est complète. Choisissez une autre chambre.');
      return;
    }
    this.pairSuggestion.set(null);
    const saved = await this.write(() => this.api.saveStay(personId, { roomId: room?.id ?? null }), 'Impossible d’enregistrer la chambre.');
    if (saved && this.selectedPersonId === personId) {
      this.stayRoomId = this.stayMap().get(personId)?.roomId ?? '';
    }
    if (saved && room) this.suggestPartner(personId, room.id);
  }

  async acceptPairSuggestion(): Promise<void> {
    const suggestion = this.pairSuggestion();
    const room = suggestion ? this.roomMap().get(suggestion.roomId) : undefined;
    this.pairSuggestion.set(null);
    if (suggestion && room) await this.moveTo(suggestion.partnerId, room);
  }

  /** The partner (+1, inviting guest or linked partner) is offered the same room, unless they have one, sleep at home or declined. */
  private suggestPartner(personId: string, roomId: string): void {
    const person = this.personMap().get(personId);
    if (!person || person.isKid) return;
    const partnerId = person.isPlusOne ? person.parentGuestId : person.partnerId ?? plusOneGuestId(person.id);
    const partner = this.personMap().get(partnerId);
    const stay = this.stayMap().get(partnerId);
    const room = this.roomMap().get(roomId);
    if (!partner || partner.rsvp === 'declined' || stay?.roomId || stay?.offsite || !room || this.isRoomFull(room)) return;
    this.pairSuggestion.set({ partnerId, partnerName: this.fullName(partner), roomId });
  }

  // ── Rooms ─────────────────────────────────────────────────────────
  toggleManaging(): void {
    if (this.uploading() || this.saving()) return;
    this.managing.update(value => !value);
    this.addingRoom = false;
    this.editingRoomId = null;
    this.editingVenue = false;
  }

  startAddingRoom(building = ''): void {
    this.roomForm = emptyRoom(building);
    this.addingRoom = true;
  }

  async addRoom(): Promise<void> {
    if (this.uploading() || !this.roomForm.building.trim() || !this.roomForm.name.trim()) return;
    const room = { ...this.roomForm, beds: this.normalizeBeds(this.roomForm.beds) };
    if (await this.write(() => this.api.createRoom(room), 'Impossible d’ajouter la chambre.')) this.addingRoom = false;
  }

  startEditingRoom(room: CivilRoom): void {
    const { id: _id, photos: _photos, ...values } = room;
    this.editingRoomId = room.id;
    this.editRoomForm = values;
  }

  async saveRoom(room: CivilRoom): Promise<void> {
    if (this.uploading() || !this.editRoomForm.building.trim() || !this.editRoomForm.name.trim()) return;
    const values = { ...this.editRoomForm, beds: this.normalizeBeds(this.editRoomForm.beds) };
    const occupied = this.roomGuests(room).length;
    if (this.capacity(values) < occupied) {
      this.toast.error(`Déplacez ${occupied - this.capacity(values)} personne(s) avant de réduire la capacité.`);
      return;
    }
    if (await this.write(() => this.api.updateRoom(room.id, values), 'Impossible de modifier la chambre.')) this.editingRoomId = null;
  }

  async confirmDeleteRoom(): Promise<void> {
    const room = this.roomPendingDeletion;
    this.roomPendingDeletion = null;
    if (!room || this.uploading()) return;
    const deleted = await this.write(() => this.api.deleteRoom(room.id), 'Impossible de supprimer la chambre.');
    if (deleted) {
      if (this.stayRoomId === room.id) this.stayRoomId = '';
      if (this.editingRoomId === room.id) this.editingRoomId = null;
      if (this.viewer()?.roomId === room.id) this.viewer.set(null);
    }
  }

  // ── Photos ────────────────────────────────────────────────────────
  openPhotos(room: CivilRoom, index = 0): void {
    this.viewer.set({ roomId: room.id, index });
  }

  stepPhoto(delta: number): void {
    const view = this.viewed();
    if (!view) return;
    const count = view.room.photos.length;
    this.viewer.set({ roomId: view.room.id, index: (view.index + delta + count) % count });
  }

  onKeydown(event: KeyboardEvent): void {
    // The confirmation dialog above the panel closes first.
    if (event.key === 'Escape' && this.panel() && !this.confirmingInvitations) this.closePanel();
    if (!this.viewer()) return;
    if (event.key === 'Escape') this.viewer.set(null);
    else if (event.key === 'ArrowLeft') this.stepPhoto(-1);
    else if (event.key === 'ArrowRight') this.stepPhoto(1);
  }

  /** Each picture is shrunk in the browser, then saved at once: the room form's OK button is not needed. */
  async addPhotos(room: CivilRoom, event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const chosen = [...(input.files ?? [])];
    input.value = '';
    if (!this.auth.can('housing', 'edit') || this.uploading() || this.saving()) return;
    const files = chosen.slice(0, MAX_ROOM_PHOTOS - room.photos.length);
    if (!files.length) return;
    this.uploading.set(true);
    let added = 0;
    try {
      for (const file of files) {
        let data: string;
        try { data = await shrinkPhoto(file); } catch (error) {
          const message = error instanceof Error && error.message.includes('Photo trop lourde')
            ? error.message
            : `« ${file.name} » n’est pas une image lisible.`;
          this.toast.error(message);
          continue;
        }
        if (!(await this.write(() => this.api.addPhoto(room.id, data), 'Impossible d’ajouter la photo.'))) break;
        added += 1;
      }
    } finally { this.uploading.set(false); }
    if (added) this.toast.success(added > 1 ? `${added} photos ajoutées.` : 'Photo ajoutée.');
    if (chosen.length > files.length) this.toast.error(`${MAX_ROOM_PHOTOS} photos au maximum par chambre.`);
  }

  async removePhoto(room: CivilRoom, photoId: string): Promise<void> {
    if (this.uploading()) return;
    await this.write(() => this.api.removePhoto(room.id, photoId), 'Impossible de retirer la photo.', 'Photo retirée.');
  }

  private normalizeBeds(value: number | string): number {
    const beds = Math.trunc(Number(value));
    return !Number.isFinite(beds) || beds < 1 ? 1 : Math.min(beds, 8);
  }
}
