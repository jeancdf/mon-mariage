import { Component, computed, inject, signal } from '@angular/core';
import { CdkDrag, CdkDragDrop, CdkDropList, CdkDropListGroup } from '@angular/cdk/drag-drop';
import { FormsModule } from '@angular/forms';
import { BedType, House, HouseStatus, Room } from '../../data/types';
import { WeddingStore } from '../../data/store';
import { IconComponent } from '../../shared/icon.component';
import { GuestSidebarComponent } from '../../shared/guest-sidebar.component';
import { HousingApiService, HousingCalendar, HousingPerson } from '../../data/housing-api.service';
import { ConfirmDialogComponent } from '../../shared/confirm-dialog.component';
import { ToastService } from '../../shared/toast.service';
import { GuestPerson, plusOneGuestId } from '../../shared/wedding-utils';
import { AutofocusDirective } from '../../shared/autofocus.directive';
import { AuthService } from '../../auth/auth.service';
import { apiError } from '../../shared/api-error';
import { HOUSE_STATUS_LABELS, fmtMoney, fmtStay, houseNights, paidAmount, remainingAmount } from '../lodgings/lodging-utils';
import { LodgingSheetComponent } from './lodging-sheet.component';

interface RoomFormState {
  name: string;
  bedType: BedType;
  beds: number | string;
}

interface PairSuggestion {
  partnerId: string;
  partnerName: string;
  roomId: string;
}

/** Our own houses, always shown first on Hébergement in this order. */
const OWNED_ORDER = ['grande maison', 'poterne', 'grange', 'chenes'];
const ownedRank = (name: string): number => {
  const plain = name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const rank = OWNED_ORDER.findIndex(word => plain.includes(word));
  return rank < 0 ? OWNED_ORDER.length : rank;
};

@Component({
  selector: 'app-housing',
  standalone: true,
  imports: [FormsModule, CdkDrag, CdkDropList, CdkDropListGroup, IconComponent, GuestSidebarComponent, ConfirmDialogComponent, AutofocusDirective, LodgingSheetComponent],
  templateUrl: './housing.component.html',
  host: { class: 'split-pane-host' },
})
export class HousingComponent {
  readonly store = inject(WeddingStore);
  private readonly housingApi = inject(HousingApiService);
  private readonly toast = inject(ToastService);
  readonly auth = inject(AuthService);
  showAddHouse = false;
  houseName = '';
  addingRoomFor: string | null = null;
  roomForm: RoomFormState = { name: '', bedType: 'double', beds: 1 };
  editingRoomId: string | null = null;
  editRoomForm: RoomFormState = { name: '', bedType: 'double', beds: 1 };
  housePendingDeletion: House | null = null;
  roomPendingDeletion: Room | null = null;
  readonly dragging = signal(false);
  readonly pairSuggestion = signal<PairSuggestion | null>(null);
  readonly assigning = signal(false);
  readonly addingHouse = signal(false);
  readonly addingRoom = signal(false);
  readonly housingFilter = signal<'requested' | 'all' | 'pending'>('all');
  /** Add, edit and delete controls stay hidden until the organiser asks for them. */
  readonly managing = signal(false);
  /** The logement whose sheet is open under its header. */
  readonly openSheetId = signal<string | null>(null);
  readonly statusLabels = HOUSE_STATUS_LABELS;
  readonly fmtMoney = fmtMoney;
  readonly remainingAmount = remainingAmount;
  selectedPersonId = '';
  selectedRoomId = '';
  savingRoomId: string | null = null;
  readonly calendar = signal<HousingCalendar | null>(null);
  readonly calendarLoading = signal(true);
  readonly calendarError = signal('');
  readonly selectedNight = signal('');
  assignmentFrom = '';
  assignmentUntil = '';
  stayArrival = '';
  stayDeparture = '';
  readonly houses = computed(() => {
    const calendar = this.calendar();
    if (!calendar) return [];
    const assignments = calendar.assignments.filter(item => item.night === this.selectedNight());
    return calendar.houses.filter(house => house.status !== 'option').map(house => ({ ...house, rooms: house.rooms.map(room => ({
      ...room, guestIds: assignments.filter(item => item.roomId === room.id).map(item => item.guestId),
    })) }));
  });

  /** Logements grouped by site: our own houses first in a fixed order, then each site, then logements without one. */
  readonly houseGroups = computed(() => {
    const houses = this.houses();
    const owned = houses.filter(house => house.status === 'owned')
      .sort((a, b) => ownedRank(a.name) - ownedRank(b.name));
    const groups: { title: string; houses: typeof houses }[] = [];
    if (owned.length) groups.push({ title: owned.find(house => house.site?.trim())?.site?.trim() || 'Nos maisons', houses: owned });
    const bySite = new Map<string, typeof houses>();
    for (const house of houses.filter(house => house.status !== 'owned')) {
      const site = house.site?.trim() ?? '';
      bySite.set(site, [...(bySite.get(site) ?? []), house]);
    }
    for (const [site, siteHouses] of bySite) if (site) groups.push({ title: site, houses: siteHouses });
    if (bySite.has('')) groups.push({ title: groups.length ? 'Autres logements' : '', houses: bySite.get('')! });
    return groups;
  });

  /** Logements still being considered: listed apart, outside the night plan. */
  readonly optionHouses = computed(() => (this.calendar()?.houses ?? []).filter(house => house.status === 'option'));
  readonly lodgingStats = computed(() => {
    const houses = this.calendar()?.houses ?? [];
    const count = (status: HouseStatus) => houses.filter(house => house.status === status).length;
    const rented = houses.filter(house => house.status === 'booked' && house.price);
    return {
      summary: [[count('owned'), 'à nous', 'à nous'], [count('booked'), 'loué', 'loués'], [count('option'), 'à l’étude', 'à l’étude']]
        .filter(([n]) => n).map(([n, one, many]) => `${n} ${n === 1 ? one : many}`).join(' · ') || 'Aucun',
      rentedPrice: rented.reduce((sum, house) => sum + (house.price ?? 0), 0),
      rentedPaid: rented.reduce((sum, house) => sum + paidAmount(house), 0),
    };
  });

  readonly guests = computed(() => this.calendar()?.people ?? []);
  readonly guestMap = computed(() => new Map(this.guests().map(guest => [guest.id, guest])));
  readonly assignedGuestIds = computed(() => new Set(this.houses().flatMap(house => house.rooms.flatMap(room => room.guestIds))));
  readonly allUnassignedGuests = computed(() =>
    this.guests().filter(guest => guest.rsvp !== 'declined' && this.presentForNight(guest, this.selectedNight()) && !this.assignedGuestIds().has(guest.id)));
  readonly requestedGuests = computed(() => this.allUnassignedGuests().filter(guest => guest.needsHousing));
  readonly pendingGuests = computed(() => this.allUnassignedGuests().filter(guest => guest.rsvp === 'pending'));
  readonly unassignedGuests = computed(() => this.allUnassignedGuests().filter(guest =>
    this.housingFilter() === 'all' || (this.housingFilter() === 'pending' ? guest.rsvp === 'pending' : guest.needsHousing)));
  readonly previousNight = computed(() => {
    const nights = this.calendar()?.nights ?? [];
    return nights[nights.indexOf(this.selectedNight()) - 1];
  });
  readonly nextNight = computed(() => {
    const nights = this.calendar()?.nights ?? [];
    const index = nights.indexOf(this.selectedNight());
    return index < 0 ? undefined : nights[index + 1];
  });
  readonly roomOptions = computed(() => this.houses().flatMap(house => house.rooms.map(room => ({
    room, label: `${house.name} · ${room.name} (${room.guestIds.length}/${this.roomCapacity(room)})`,
  }))));
  readonly totals = computed(() => {
    const houses = this.houses();
    const totalBeds = houses.reduce((sum, house) => sum + house.rooms.reduce((roomSum, room) => roomSum + this.roomCapacity(room), 0), 0);
    const occupied = houses.reduce((sum, house) => sum + house.rooms.reduce((roomSum, room) => roomSum + room.guestIds.length, 0), 0);
    return { totalBeds, occupied };
  });

  constructor() { void this.reloadCalendar(); }

  async reloadCalendar(): Promise<void> {
    this.calendarLoading.set(true);
    this.calendarError.set('');
    try {
      const calendar = await this.housingApi.loadCalendar();
      this.calendar.set(calendar);
      if (!calendar.nights.includes(this.selectedNight())) this.selectNight(calendar.weddingDate);
    } catch (error) {
      this.calendarError.set(apiError(error, 'Impossible de charger le calendrier des chambres.'));
    } finally { this.calendarLoading.set(false); }
  }

  private async refreshHousing(houses: House[]): Promise<void> {
    this.store.replaceHouses(houses);
    await this.reloadCalendar();
  }

  nextDate(date: string): string {
    const value = new Date(`${date}T12:00:00Z`);
    value.setUTCDate(value.getUTCDate() + 1);
    return value.toISOString().slice(0, 10);
  }

  selectNight(night: string): void {
    this.selectedNight.set(night);
    this.assignmentFrom = night;
    this.assignmentUntil = this.nextDate(night);
    this.pairSuggestion.set(null);
    if (this.selectedPersonId) {
      this.selectedRoomId = this.calendar()?.assignments.find(
        item => item.guestId === this.selectedPersonId && item.night === night,
      )?.roomId ?? '';
    }
  }

  nightLabel(night: string): string {
    return new Date(`${night}T12:00:00Z`).toLocaleDateString('fr-FR', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' });
  }

  occupiedForNight(night: string): number {
    return this.calendar()?.assignments.filter(item => item.night === night).length ?? 0;
  }

  presentForNight(person: HousingPerson, night: string): boolean {
    return (!person.arrivalDate || person.arrivalDate <= night) && (!person.departureDate || night < person.departureDate);
  }

  selectPerson(id: string): void {
    this.selectedPersonId = id;
    const person = this.guestMap().get(id);
    this.stayArrival = person?.arrivalDate ?? this.selectedNight();
    this.stayDeparture = person?.departureDate ?? this.nextDate(this.selectedNight());
    this.assignmentFrom = this.selectedNight();
    this.assignmentUntil = this.nextDate(this.selectedNight());
    this.selectedRoomId = this.calendar()?.assignments.find(item => item.guestId === id && item.night === this.selectedNight())?.roomId ?? '';
  }

  selectedPerson(): HousingPerson | undefined {
    return this.selectedPersonId ? this.guestMap().get(this.selectedPersonId) : undefined;
  }

  closePerson(): void {
    this.selectedPersonId = '';
    this.selectedRoomId = '';
  }

  toggleSheet(houseId: string): void {
    this.openSheetId.update(id => id === houseId ? null : houseId);
  }

  /** "Saint-Rémy · 5 min en voiture · ven. 9 juil. → lun. 12 juil. · 3 nuits" */
  houseMeta(house: House): string {
    return [house.city, house.distance, houseNights(house).length ? fmtStay(house) : ''].filter(Boolean).join(' · ');
  }

  costLabel(house: House): string {
    if (house.status === 'owned') return house.price ? `${fmtMoney(house.price)} de frais` : 'Gratuit';
    return house.price ? fmtMoney(house.price) : '—';
  }

  async onSheetSaved(houses: House[]): Promise<void> {
    await this.refreshHousing(houses);
  }

  async setStatus(house: House, status: HouseStatus): Promise<void> {
    if (!this.auth.can('housing', 'edit')) return;
    try {
      await this.refreshHousing(await this.housingApi.updateHouse(house.id, { status }));
      this.toast.success(`${house.name} : ${HOUSE_STATUS_LABELS[status].toLowerCase()}.`);
    } catch (error) {
      this.toast.error(apiError(error, 'Impossible de changer le type du logement.'));
    }
  }

  toggleManaging(): void {
    this.managing.update(value => !value);
    this.showAddHouse = false;
    this.addingRoomFor = null;
    this.cancelEditingRoom();
  }

  async saveStay(): Promise<void> {
    if (!this.auth.can('housing', 'edit') || !this.selectedPersonId || this.assigning()) return;
    this.assigning.set(true);
    try {
      await this.housingApi.saveStay(this.selectedPersonId, this.stayArrival, this.stayDeparture);
      await this.reloadCalendar();
      this.toast.success('Dates de séjour enregistrées. Les chambres se réservent séparément pour chaque période.');
    } catch (error) { this.toast.error(apiError(error, 'Impossible d’enregistrer le séjour.')); }
    finally { this.assigning.set(false); }
  }

  roomForNight(guestId: string, night: string): string {
    const assignment = this.calendar()?.assignments.find(item => item.guestId === guestId && item.night === night);
    if (!assignment) {
      const person = this.guestMap().get(guestId);
      return person && !this.presentForNight(person, night) ? 'Hors séjour' : 'Sans réservation';
    }
    for (const house of this.calendar()?.houses ?? []) {
      const room = house.rooms.find(item => item.id === assignment.roomId);
      if (room) return `${house.name} · ${room.name}`;
    }
    return 'Chambre indisponible';
  }

  roomCapacity(room: Room): number {
    return room.beds * (room.bedType === 'double' ? 2 : 1);
  }

  bedLabel(room: Room): string {
    const label = room.bedType === 'double' ? 'double' : 'simple';
    return `${room.beds} lit${room.beds > 1 ? 's' : ''} ${label}${room.beds > 1 ? 's' : ''}`;
  }

  houseCapacity(house: House): number {
    return house.rooms.reduce((sum, room) => sum + this.roomCapacity(room), 0);
  }

  houseOccupied(house: House): number {
    return house.rooms.reduce((sum, room) => sum + room.guestIds.length, 0);
  }

  guestById(id: string): GuestPerson | undefined {
    return this.guestMap().get(id);
  }

  freePlaces(room: Room): number {
    return Math.max(0, this.roomCapacity(room) - room.guestIds.length);
  }

  isRoomFull(room: Room): boolean {
    return room.guestIds.length >= this.roomCapacity(room);
  }

  isHouseFull(house: House): boolean {
    const capacity = this.houseCapacity(house);
    return capacity > 0 && this.houseOccupied(house) >= capacity;
  }

  roomEnterPredicate = (room: Room) => (drag: CdkDrag<string>): boolean => {
    if (room.guestIds.includes(drag.data)) return false;
    return !this.isRoomFull(room);
  };

  onDragStarted(): void {
    this.dragging.set(true);
    this.pairSuggestion.set(null);
  }

  onDragEnded(): void {
    this.dragging.set(false);
  }

  async onDrop(event: CdkDragDrop<Room>): Promise<void> {
    if (event.previousContainer === event.container) return;
    const guestId = event.item.data as string;
    const target = event.container.data as Room | 'sidebar';
    await this.moveGuest(guestId, target === 'sidebar' ? null : target);
  }

  async unassignGuest(guestId: string): Promise<void> {
    await this.moveGuest(guestId, null);
  }

  async assignSelection(): Promise<void> {
    if (!this.selectedPersonId || !this.selectedRoomId) return;
    const room = this.roomById(this.selectedRoomId);
    if (!room) return;
    await this.moveGuest(this.selectedPersonId, room, this.assignmentFrom, this.assignmentUntil);
  }

  async removeSelection(): Promise<void> {
    if (this.selectedPersonId) await this.moveGuest(this.selectedPersonId, null, this.assignmentFrom, this.assignmentUntil);
  }

  async acceptPairSuggestion(): Promise<void> {
    const suggestion = this.pairSuggestion();
    if (!suggestion) return;
    this.pairSuggestion.set(null);
    const room = this.roomById(suggestion.roomId);
    if (!room || this.isRoomFull(room)) return;
    await this.moveGuest(suggestion.partnerId, room);
  }

  dismissPairSuggestion(): void {
    this.pairSuggestion.set(null);
  }

  private async moveGuest(guestId: string, room: Room | null, from = this.selectedNight(), until = this.nextDate(from)): Promise<void> {
    if (!this.auth.can('housing', 'edit') || this.assigning()) return;
    if (room && from === this.selectedNight() && until === this.nextDate(from) && this.isRoomFull(room) && !room.guestIds.includes(guestId)) {
      this.toast.error('Cette chambre est complète. Choisissez une autre chambre.');
      return;
    }
    this.assigning.set(true);
    try {
      const houses = await this.housingApi.assignGuest(guestId, room?.id ?? null, from, until);
      await this.refreshHousing(houses);
      if (room && until === this.nextDate(from) && from === this.selectedNight()) this.suggestPartner(guestId, room.id);
      this.toast.success(`Hébergement ${room ? 'enregistré' : 'retiré'} du ${this.nightLabel(from)} au ${this.nightLabel(until)} (départ).`);
    } catch (error) {
      this.toast.error(apiError(error, "Impossible d'enregistrer l'affectation. Vérifiez la connexion et réessayez."));
    } finally {
      this.assigning.set(false);
    }
  }

  private suggestPartner(personId: string, roomId: string): void {
    const person = this.guestMap().get(personId);
    if (!person) return;
    if (person.isKid) return;
    const partnerId = person.isPlusOne ? person.parentGuestId : person.partnerId ?? plusOneGuestId(person.id);
    const partner = this.guestMap().get(partnerId);
    if (!partner || partner.rsvp === 'declined' || !this.presentForNight(partner, this.selectedNight())) return;
    if (this.assignedGuestIds().has(partnerId)) return;
    const room = this.roomById(roomId);
    if (!room || this.isRoomFull(room)) return;
    this.pairSuggestion.set({
      partnerId,
      partnerName: `${partner.firstName} ${partner.lastName}`.trim(),
      roomId,
    });
  }

  private roomById(roomId: string): Room | undefined {
    for (const house of this.houses()) {
      const room = house.rooms.find(r => r.id === roomId);
      if (room) return room;
    }
    return undefined;
  }

  async addHouse(): Promise<void> {
    if (!this.auth.can('housing', 'edit') || this.addingHouse()) return;
    const name = this.houseName.trim();
    if (!name) return;
    this.addingHouse.set(true);
    try {
      const before = new Set(this.calendar()?.houses.map(house => house.id));
      const houses = await this.housingApi.createHouse(name);
      await this.refreshHousing(houses);
      this.houseName = '';
      this.showAddHouse = false;
      this.openSheetId.set(houses.find(house => !before.has(house.id))?.id ?? null);
    } catch {
      this.toast.error("Impossible d'ajouter le logement.");
    } finally {
      this.addingHouse.set(false);
    }
  }

  requestDeleteHouse(house: House): void {
    if (!this.auth.can('housing', 'edit')) return;
    this.housePendingDeletion = house;
  }

  cancelDeleteHouse(): void {
    this.housePendingDeletion = null;
  }

  async confirmDeleteHouse(): Promise<void> {
    const house = this.housePendingDeletion;
    if (!house) return;
    this.housePendingDeletion = null;
    await this.deleteHouse(house);
  }

  private async deleteHouse(house: House): Promise<void> {
    try {
      const houses = await this.housingApi.deleteHouse(house.id);
      await this.refreshHousing(houses);
      if (house.rooms.some(room => room.id === this.selectedRoomId)) {
        this.selectedRoomId = '';
      }
      if (this.addingRoomFor === house.id) {
        this.addingRoomFor = null;
      }
      if (house.rooms.some(room => room.id === this.editingRoomId)) {
        this.cancelEditingRoom();
      }
    } catch {
      this.toast.error('Impossible de supprimer le logement.');
    }
  }

  openAddRoom(houseId: string): void {
    this.roomForm = { name: '', bedType: 'double', beds: 1 };
    this.addingRoomFor = houseId;
  }

  async addRoom(houseId: string): Promise<void> {
    if (!this.auth.can('housing', 'edit') || this.addingRoom()) return;
    const name = this.roomForm.name.trim();
    if (!name) return;
    this.addingRoom.set(true);
    try {
      const houses = await this.housingApi.createRoom(houseId, {
        name,
        bedType: this.roomForm.bedType,
        beds: this.normalizeBeds(this.roomForm.beds),
      });
      await this.refreshHousing(houses);
      this.roomForm = { name: '', bedType: 'double', beds: 1 };
      this.addingRoomFor = null;
    } catch {
      this.toast.error("Impossible d'ajouter la chambre.");
    } finally {
      this.addingRoom.set(false);
    }
  }

  startEditingRoom(room: Room): void {
    if (!this.auth.can('housing', 'edit')) return;
    this.editingRoomId = room.id;
    this.editRoomForm = { name: room.name, bedType: room.bedType, beds: room.beds };
  }

  cancelEditingRoom(): void {
    this.editingRoomId = null;
    this.editRoomForm = { name: '', bedType: 'double', beds: 1 };
  }

  async saveRoom(room: Room): Promise<void> {
    if (!this.auth.can('housing', 'edit') || this.savingRoomId) return;
    const name = this.editRoomForm.name.trim();
    if (!name) return;
    const beds = this.normalizeBeds(this.editRoomForm.beds);
    const bedType = this.editRoomForm.bedType;
    const capacity = beds * (bedType === 'double' ? 2 : 1);
    if (capacity < room.guestIds.length) {
      const names = room.guestIds.map(id => this.guestById(id)?.firstName || 'un occupant').join(', ');
      this.toast.error(`Déplacez ${room.guestIds.length - capacity} personne(s) avant de réduire la capacité. Occupants : ${names}.`);
      return;
    }
    const nextRoom: Room = { ...room, name, bedType, beds };
    this.savingRoomId = room.id;
    try {
      const houses = await this.housingApi.updateRoom(nextRoom);
      await this.refreshHousing(houses);
      this.cancelEditingRoom();
    } catch (error) {
      this.toast.error(apiError(error, 'Impossible de modifier la chambre.'));
    } finally {
      this.savingRoomId = null;
    }
  }

  requestDeleteRoom(room: Room): void {
    if (!this.auth.can('housing', 'edit')) return;
    this.roomPendingDeletion = room;
  }

  cancelDeleteRoom(): void {
    this.roomPendingDeletion = null;
  }

  async confirmDeleteRoom(): Promise<void> {
    const room = this.roomPendingDeletion;
    if (!room) return;
    this.roomPendingDeletion = null;
    await this.deleteRoom(room.id);
  }

  private async deleteRoom(roomId: string): Promise<void> {
    try {
      const houses = await this.housingApi.deleteRoom(roomId);
      await this.refreshHousing(houses);
      if (this.selectedRoomId === roomId) {
        this.selectedRoomId = '';
      }
      if (this.editingRoomId === roomId) {
        this.cancelEditingRoom();
      }
    } catch {
      this.toast.error('Impossible de supprimer la chambre.');
    }
  }

  private normalizeBeds(value: number | string): number {
    const beds = Math.trunc(Number(value));
    if (!Number.isFinite(beds) || beds < 1) return 1;
    return Math.min(beds, 8);
  }
}
