import { Component, DestroyRef, computed, inject, signal } from '@angular/core';
import { CdkDrag, CdkDragDrop, CdkDropList, CdkDropListGroup } from '@angular/cdk/drag-drop';
import { FormsModule } from '@angular/forms';
import { Table } from '../../data/types';
import { SeatingApiService } from '../../data/seating-api.service';
import { WeddingStore } from '../../data/store';
import { IconComponent } from '../../shared/icon.component';
import { GuestSidebarComponent } from '../../shared/guest-sidebar.component';
import { ConfirmDialogComponent } from '../../shared/confirm-dialog.component';
import { apiError } from '../../shared/api-error';
import { ToastService } from '../../shared/toast.service';
import { GuestPerson, allGuestPeople, plusOneGuestId } from '../../shared/wedding-utils';
import { AutofocusDirective } from '../../shared/autofocus.directive';
import { AuthService } from '../../auth/auth.service';

export const FLOOR_WIDTH = 1400;
export const FLOOR_HEIGHT = 900;
const SEAT_PITCH = 38;
const SEAT_GAP = 27;
const DEFAULT_TABLE_SEATS = 10;
const ZOOM_LEVELS = [0.25, 0.35, 0.5, 0.65, 0.8, 1, 1.2, 1.4];
/** Largest zoom level at which the whole room fits beside the app and guest sidebars, so every table is visible on arrival. */
const fittingZoom = (): number => {
  if (typeof window === 'undefined') return 1;
  const sidebars = window.innerWidth > 860 ? 248 + 240 : 0;
  const available = window.innerWidth - sidebars - 80;
  return [...ZOOM_LEVELS].reverse().find(level => FLOOR_WIDTH * level <= available) ?? ZOOM_LEVELS[0];
};

interface SeatSpot {
  index: number;
  x: number;
  y: number;
}

interface TableLayout {
  width: number;
  height: number;
  extent: number;
  seats: SeatSpot[];
}

interface SeatRef {
  tableId: string;
  seat: number;
}

interface PairSuggestion {
  partnerId: string;
  partnerName: string;
  tableId: string;
  tableName: string;
  seat: number | null;
}

interface NeighborInfo {
  guestName: string;
  tableName: string;
  neighborNames: string[];
}

interface TableForm {
  name: string;
  seats: number | string;
}

@Component({
  selector: 'app-seating',
  standalone: true,
  imports: [FormsModule, CdkDrag, CdkDropList, CdkDropListGroup, IconComponent, GuestSidebarComponent, ConfirmDialogComponent, AutofocusDirective],
  templateUrl: './seating.component.html',
  host: { class: 'split-pane-host' },
})
export class SeatingComponent {
  readonly store = inject(WeddingStore);
  private readonly seatingApi = inject(SeatingApiService);
  private readonly toast = inject(ToastService);
  private readonly destroyRef = inject(DestroyRef);
  readonly auth = inject(AuthService);

  readonly floorWidth = FLOOR_WIDTH;
  readonly floorHeight = FLOOR_HEIGHT;

  addingTable = false;
  tableForm: TableForm = { name: '', seats: DEFAULT_TABLE_SEATS };
  editingTableId: string | null = null;
  editTableForm: TableForm = { name: '', seats: DEFAULT_TABLE_SEATS };
  tablePendingDeletion: Table | null = null;

  readonly zoom = signal(fittingZoom());
  readonly dragging = signal(false);
  readonly draggingTableId = signal<string | null>(null);
  readonly hoveredSeat = signal<SeatRef | null>(null);
  readonly pairSuggestion = signal<PairSuggestion | null>(null);
  readonly savingTable = signal(false);
  readonly seatingPeople = signal<GuestPerson[]>([]);
  readonly loadingPeople = signal(false);
  readonly selectedGuestId = signal<string | null>(null);

  private activeDragCleanup: (() => void) | null = null;
  private mutationQueue: Promise<void> = Promise.resolve();
  private latestMutationSeq = 0;
  private pendingMutations = 0;
  private lastConfirmedTables: Table[] = [];

  readonly guests = computed(() =>
    this.auth.can('guests') ? allGuestPeople(this.store.guests()) : this.seatingPeople(),
  );
  readonly guestMap = computed(() => new Map(this.guests().map(guest => [guest.id, guest])));
  readonly selectedGuest = computed(() => {
    const id = this.selectedGuestId();
    return id ? this.guestMap().get(id) ?? null : null;
  });
  readonly assignedIds = computed(() =>
    new Set(this.store.tables().flatMap(table => table.assignments.map(assignment => assignment.guestId))));
  readonly unplacedGuests = computed(() =>
    this.guests().filter(guest => guest.rsvp !== 'declined' && !this.assignedIds().has(guest.id)));
  readonly totals = computed(() => {
    const tables = this.store.tables();
    return {
      totalSeats: tables.reduce((sum, table) => sum + table.seats, 0),
      placed: tables.reduce((sum, table) => sum + table.assignments.length, 0),
    };
  });

  readonly layouts = computed(() => {
    const map = new Map<string, TableLayout>();
    for (const table of this.store.tables()) {
      map.set(table.id, this.computeLayout(table));
    }
    return map;
  });

  readonly seatOccupants = computed(() => {
    const map = new Map<string, GuestPerson>();
    const guests = this.guestMap();
    for (const table of this.store.tables()) {
      for (const assignment of table.assignments) {
        const guest = guests.get(assignment.guestId);
        if (guest) map.set(`${table.id}:${assignment.seat}`, guest);
      }
    }
    return map;
  });

  readonly neighborSeatKeys = computed(() => {
    const hovered = this.hoveredSeat();
    if (!hovered) return new Set<string>();
    const table = this.store.tables().find(t => t.id === hovered.tableId);
    if (!table) return new Set<string>();
    return new Set(this.adjacentSeats(table, hovered.seat).map(seat => `${table.id}:${seat}`));
  });

  readonly neighborInfo = computed<NeighborInfo | null>(() => {
    const hovered = this.hoveredSeat();
    if (!hovered) return null;
    const table = this.store.tables().find(t => t.id === hovered.tableId);
    const guest = this.seatOccupants().get(`${hovered.tableId}:${hovered.seat}`);
    if (!table || !guest) return null;
    const neighborNames = this.adjacentSeats(table, hovered.seat)
      .map(seat => this.seatOccupants().get(`${table.id}:${seat}`))
      .filter((person): person is GuestPerson => !!person)
      .map(person => `${person.firstName} ${person.lastName}`.trim());
    return {
      guestName: `${guest.firstName} ${guest.lastName}`.trim(),
      tableName: table.name,
      neighborNames,
    };
  });

  constructor() {
    this.destroyRef.onDestroy(() => this.activeDragCleanup?.());
    if (!this.auth.can('guests')) {
      void this.loadSeatingPeople();
    }
  }

  async loadSeatingPeople(): Promise<void> {
    const loadPeople = (this.seatingApi as SeatingApiService & { loadPeople?: () => Promise<GuestPerson[]> }).loadPeople;
    if (typeof loadPeople !== 'function') return;
    this.loadingPeople.set(true);
    try {
      this.seatingPeople.set(await loadPeople.call(this.seatingApi));
    } catch {
      this.toast.error('Impossible de charger les invités du plan de table.');
    } finally {
      this.loadingPeople.set(false);
    }
  }

  // ── Geometry ──────────────────────────────────────────────────────

  private computeLayout(table: Table): TableLayout {
    const topCount = Math.ceil(table.seats / 2);
    const bottomCount = table.seats - topCount;
    const width = Math.max(topCount, bottomCount) * SEAT_PITCH + 26;
    const height = 66;
    const seats: SeatSpot[] = [];
    for (let i = 0; i < topCount; i += 1) {
      seats.push({
        index: i,
        x: Math.round((i - (topCount - 1) / 2) * SEAT_PITCH),
        y: -(height / 2 + SEAT_GAP - 5),
      });
    }
    for (let j = 0; j < bottomCount; j += 1) {
      seats.push({
        index: topCount + j,
        x: Math.round((j - (bottomCount - 1) / 2) * SEAT_PITCH),
        y: height / 2 + SEAT_GAP - 5,
      });
    }
    return { width, height, extent: Math.max(width, height) / 2 + SEAT_GAP + 15, seats };
  }

  /** Seats immediately to the left/right of a seat on the same side of the rectangular table. */
  private adjacentSeats(table: Table, seat: number): number[] {
    const count = table.seats;
    if (count <= 1) return [];
    const topCount = Math.ceil(count / 2);
    const neighbors: number[] = [];
    if (seat < topCount) {
      if (seat > 0) neighbors.push(seat - 1);
      if (seat < topCount - 1) neighbors.push(seat + 1);
    } else {
      const j = seat - topCount;
      const bottomCount = count - topCount;
      if (j > 0) neighbors.push(topCount + j - 1);
      if (j < bottomCount - 1) neighbors.push(topCount + j + 1);
    }
    return neighbors;
  }

  layoutOf(table: Table): TableLayout {
    return this.layouts().get(table.id) ?? this.computeLayout(table);
  }

  boundingHalfExtents(layout: Pick<TableLayout, 'width' | 'height'>, rotation: number): { halfW: number; halfH: number } {
    const localHalfW = layout.width / 2 + 12;
    const localHalfH = layout.height / 2 + SEAT_GAP + 12;
    const rad = (rotation * Math.PI) / 180;
    const cos = Math.abs(Math.cos(rad));
    const sin = Math.abs(Math.sin(rad));
    return {
      halfW: localHalfW * cos + localHalfH * sin,
      halfH: localHalfW * sin + localHalfH * cos,
    };
  }

  occupant(table: Table, seat: number): GuestPerson | undefined {
    return this.seatOccupants().get(`${table.id}:${seat}`);
  }

  isNeighborSeat(table: Table, seat: number): boolean {
    return this.neighborSeatKeys().has(`${table.id}:${seat}`);
  }

  isHoveredSeat(table: Table, seat: number): boolean {
    const hovered = this.hoveredSeat();
    return !!hovered && hovered.tableId === table.id && hovered.seat === seat;
  }

  initials(guest: GuestPerson | undefined): string {
    return guest ? `${guest.firstName[0] ?? ''}${guest.lastName[0] ?? ''}` : '';
  }

  guestTitle(guest: GuestPerson): string {
    const suffix = guest.isKid ? ' (enfant)' : guest.isPlusOne ? ' (+1)' : '';
    return `${guest.firstName} ${guest.lastName}`.trim() + suffix;
  }

  isTableFull(table: Table): boolean {
    return table.assignments.length >= table.seats;
  }

  // ── Zoom ──────────────────────────────────────────────────────────

  zoomIn(): void {
    const idx = ZOOM_LEVELS.indexOf(this.zoom());
    this.zoom.set(ZOOM_LEVELS[Math.min(idx + 1, ZOOM_LEVELS.length - 1)] ?? 1);
  }

  zoomOut(): void {
    const idx = ZOOM_LEVELS.indexOf(this.zoom());
    this.zoom.set(ZOOM_LEVELS[Math.max(idx - 1, 0)] ?? 1);
  }

  resetZoom(): void {
    this.zoom.set(1);
  }

  // ── Table dragging (free positioning) ─────────────────────────────

  onTablePointerDown(event: PointerEvent, table: Table): void {
    if (!this.auth.can('seating', 'edit')) return;
    if (event.button !== 0) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest('.floor-seat, .floor-table-actions, button, a, input, select')) return;
    event.preventDefault();
    this.activeDragCleanup?.();

    const layout = this.layoutOf(table);
    const { halfW, halfH } = this.boundingHalfExtents(layout, table.rotation);
    const minX = Math.min(halfW, FLOOR_WIDTH / 2);
    const minY = Math.min(halfH, FLOOR_HEIGHT / 2);
    const startX = event.clientX;
    const startY = event.clientY;
    const originX = table.x;
    const originY = table.y;
    let moved = false;

    const onMove = (moveEvent: PointerEvent) => {
      const dx = (moveEvent.clientX - startX) / this.zoom();
      const dy = (moveEvent.clientY - startY) / this.zoom();
      if (!moved && Math.hypot(dx, dy) < 4) return;
      moved = true;
      this.draggingTableId.set(table.id);
      this.store.updateTableGeometry(table.id, {
        x: Math.round(Math.min(Math.max(originX + dx, minX), FLOOR_WIDTH - minX)),
        y: Math.round(Math.min(Math.max(originY + dy, minY), FLOOR_HEIGHT - minY)),
      });
    };

    const removeListeners = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      this.draggingTableId.set(null);
      this.activeDragCleanup = null;
    };

    const onCancel = () => {
      removeListeners();
      if (moved) {
        this.store.updateTableGeometry(table.id, { x: originX, y: originY });
      }
    };

    const onUp = async () => {
      removeListeners();
      if (!moved) return;
      const current = this.store.tables().find(t => t.id === table.id);
      if (!current) return;
      const nextX = current.x;
      const nextY = current.y;
      if (nextX === originX && nextY === originY) return;
      this.store.updateTableGeometry(table.id, { x: originX, y: originY });
      await this.runOptimisticMutation(
        () => this.store.updateTableGeometry(table.id, { x: nextX, y: nextY }),
        () => this.seatingApi.updateTable(table.id, { x: nextX, y: nextY }),
        "Impossible d'enregistrer la position de la table.",
      );
    };

    this.activeDragCleanup = onCancel;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
  }

  async rotateTable(table: Table): Promise<void> {
    if (!this.auth.can('seating', 'edit')) return;
    const current = this.store.tables().find(t => t.id === table.id) ?? table;
    const rotation = (current.rotation + 45) % 360;
    await this.runOptimisticMutation(
      () => this.store.updateTableGeometry(current.id, { rotation }),
      () => this.seatingApi.updateTable(current.id, { rotation }),
      "Impossible d'enregistrer la rotation.",
    );
  }

  private runOptimisticMutation(
    applyOptimistic: () => void,
    persist: () => Promise<Table[]>,
    errorMessage: string,
    onLatestSuccess?: () => void,
  ): Promise<void> {
    if (this.pendingMutations === 0) {
      this.lastConfirmedTables = this.store.tables();
    }
    this.pendingMutations += 1;
    const seq = ++this.latestMutationSeq;
    applyOptimistic();

    const task = this.mutationQueue.then(async () => {
      try {
        const tables = await persist();
        this.lastConfirmedTables = tables;
        if (seq === this.latestMutationSeq) {
          this.store.replaceTables(tables);
          onLatestSuccess?.();
        }
      } catch {
        this.toast.error(errorMessage);
        if (seq === this.latestMutationSeq) {
          this.store.tables.set(this.lastConfirmedTables);
        }
      } finally {
        this.pendingMutations -= 1;
      }
    });
    this.mutationQueue = task.catch(() => undefined);
    return task;
  }

  // ── Guest placement ───────────────────────────────────────────────

  tableEnterPredicate = (table: Table) => (_drag: CdkDrag<string>): boolean =>
    !this.isTableFull(table);

  seatEnterPredicate = (table: Table, seat: number) => (drag: CdkDrag<string>): boolean => {
    const occupant = table.assignments.find(assignment => assignment.seat === seat);
    if (!occupant || occupant.guestId === drag.data) return true;

    const alreadySeated = this.store.tables().some(candidate =>
      candidate.assignments.some(assignment => assignment.guestId === drag.data));
    return alreadySeated || !this.isTableFull(table);
  };

  onDragStarted(): void {
    this.dragging.set(true);
    this.hoveredSeat.set(null);
    this.pairSuggestion.set(null);
    this.selectedGuestId.set(null);
  }

  onDragEnded(): void {
    this.dragging.set(false);
  }

  selectGuestToPlace(guestId: string): void {
    if (!this.auth.can('seating', 'edit')) return;
    this.pairSuggestion.set(null);
    this.selectedGuestId.update(current => (current === guestId ? null : guestId));
  }

  clearSelectedGuest(): void {
    this.selectedGuestId.set(null);
  }

  onSeatClick(table: Table, seat: number): void {
    const guestId = this.selectedGuestId();
    if (!guestId || !this.auth.can('seating', 'edit')) return;
    const occupant = table.assignments.find(assignment => assignment.seat === seat);
    if (occupant && occupant.guestId === guestId) return;
    if (occupant && this.isTableFull(table) && !table.assignments.some(assignment => assignment.guestId === guestId)) {
      return;
    }
    this.selectedGuestId.set(null);
    void this.placeGuest(guestId, table.id, seat);
  }

  onTableClick(table: Table): void {
    const guestId = this.selectedGuestId();
    if (!guestId || !this.auth.can('seating', 'edit')) return;
    if (this.isTableFull(table)) return;
    this.selectedGuestId.set(null);
    void this.placeGuest(guestId, table.id, null);
  }

  async onTableDrop(event: CdkDragDrop<Table>, table: Table): Promise<void> {
    const guestId = event.item.data as string;
    const currentTable = this.store.tables().find(candidate =>
      candidate.assignments.some(assignment => assignment.guestId === guestId));
    if (currentTable?.id === table.id) return;
    await this.placeGuest(guestId, table.id, null);
  }

  async onSeatDrop(event: CdkDragDrop<Table>, table: Table, seat: number): Promise<void> {
    const guestId = event.item.data as string;
    const current = this.store.tables()
      .flatMap(candidate => candidate.assignments.map(assignment => ({ tableId: candidate.id, ...assignment })))
      .find(assignment => assignment.guestId === guestId);
    if (current?.tableId === table.id && current.seat === seat) return;
    await this.placeGuest(guestId, table.id, seat);
  }

  async removeGuest(guestId: string): Promise<void> {
    await this.placeGuest(guestId, null, null);
  }

  private async placeGuest(guestId: string, tableId: string | null, seat: number | null): Promise<void> {
    if (!this.auth.can('seating', 'edit')) return;
    this.hoveredSeat.set(null);
    this.selectedGuestId.set(null);
    await this.runOptimisticMutation(
      () => this.store.assignGuestTable(guestId, tableId, seat),
      () => this.seatingApi.assignGuest(guestId, tableId, seat),
      "Impossible d'enregistrer le placement. Vérifiez la connexion et réessayez.",
      () => { if (tableId) this.suggestPartner(guestId, tableId); },
    );
  }

  async acceptPairSuggestion(): Promise<void> {
    const suggestion = this.pairSuggestion();
    if (!suggestion) return;
    this.pairSuggestion.set(null);
    const table = this.store.tables().find(t => t.id === suggestion.tableId);
    if (!table || this.isTableFull(table)) return;
    await this.placeGuest(suggestion.partnerId, table.id, suggestion.seat);
  }

  dismissPairSuggestion(): void {
    this.pairSuggestion.set(null);
  }

  /** Offer to seat the partner (+1, inviting guest or linked partner) next to the freshly placed person. */
  private suggestPartner(personId: string, tableId: string): void {
    const person = this.guestMap().get(personId);
    if (!person || person.isKid) return;
    const partnerId = person.isPlusOne ? person.parentGuestId : person.partnerId ?? plusOneGuestId(person.id);
    const partner = this.guestMap().get(partnerId);
    if (!partner || partner.rsvp === 'declined') return;
    if (this.assignedIds().has(partnerId)) return;
    const table = this.store.tables().find(t => t.id === tableId);
    if (!table || this.isTableFull(table)) return;
    const personSeat = table.assignments.find(assignment => assignment.guestId === personId)?.seat;
    const taken = new Set(table.assignments.map(assignment => assignment.seat));
    const freeNeighbor = personSeat === undefined
      ? undefined
      : this.adjacentSeats(table, personSeat).find(seat => !taken.has(seat));
    this.pairSuggestion.set({
      partnerId,
      partnerName: `${partner.firstName} ${partner.lastName}`.trim(),
      tableId,
      tableName: table.name,
      seat: freeNeighbor ?? null,
    });
  }

  // ── Table CRUD ────────────────────────────────────────────────────

  async addTable(): Promise<void> {
    if (!this.auth.can('seating', 'edit') || this.savingTable()) return;
    const name = this.tableForm.name.trim();
    if (!name) return;
    const seats = this.normalizeSeats(this.tableForm.seats);
    const position = this.findFreeSpot(seats);
    this.savingTable.set(true);
    try {
      const tables = await this.seatingApi.createTable({
        name,
        seats,
        shape: 'rect',
        x: position.x,
        y: position.y,
      });
      this.lastConfirmedTables = tables;
      this.store.replaceTables(tables);
      this.tableForm = { name: '', seats: DEFAULT_TABLE_SEATS };
      this.addingTable = false;
    } catch {
      this.toast.error('Impossible de créer la table.');
    } finally {
      this.savingTable.set(false);
    }
  }

  findFreeSpot(seats = DEFAULT_TABLE_SEATS): { x: number; y: number } {
    const tables = this.store.tables();
    const layout = this.computeLayout({ id: '', name: '', seats, shape: 'rect', x: 0, y: 0, rotation: 0, assignments: [] });
    const { halfW, halfH } = this.boundingHalfExtents(layout, 0);
    const minX = Math.min(halfW, FLOOR_WIDTH / 2);
    const maxX = FLOOR_WIDTH - minX;
    const minY = Math.min(halfH, FLOOR_HEIGHT / 2);
    const maxY = FLOOR_HEIGHT - minY;
    const clampSpot = (rawX: number, rawY: number) => ({
      x: Math.round(Math.min(Math.max(rawX, minX), maxX)),
      y: Math.round(Math.min(Math.max(rawY, minY), maxY)),
    });
    const gap = 20;

    for (let row = 0; row < 3; row += 1) {
      for (let col = 0; col < 4; col += 1) {
        const { x, y } = clampSpot(190 + col * 330, 170 + row * 270);
        const free = tables.every(table => {
          const other = this.boundingHalfExtents(this.layoutOf(table), table.rotation);
          return Math.abs(table.x - x) >= halfW + other.halfW + gap
            || Math.abs(table.y - y) >= halfH + other.halfH + gap;
        });
        if (free) return { x, y };
      }
    }
    return clampSpot(FLOOR_WIDTH / 2, FLOOR_HEIGHT / 2);
  }

  startEditing(table: Table): void {
    if (!this.auth.can('seating', 'edit')) return;
    this.editingTableId = table.id;
    this.editTableForm = { name: table.name, seats: table.seats };
    this.addingTable = false;
  }

  cancelEditing(): void {
    this.editingTableId = null;
    this.editTableForm = { name: '', seats: DEFAULT_TABLE_SEATS };
  }

  async saveTable(): Promise<void> {
    if (!this.auth.can('seating', 'edit') || this.savingTable()) return;
    const id = this.editingTableId;
    if (!id) return;
    const name = this.editTableForm.name.trim();
    if (!name) return;
    const seats = this.normalizeSeats(this.editTableForm.seats);
    this.savingTable.set(true);
    try {
      const tables = await this.seatingApi.updateTable(id, {
        name,
        seats,
        shape: 'rect',
      });
      this.lastConfirmedTables = tables;
      this.store.replaceTables(tables);
      this.cancelEditing();
    } catch (error: unknown) {
      this.toast.error(apiError(error, 'Impossible de modifier la table.'));
    } finally {
      this.savingTable.set(false);
    }
  }

  requestDeleteTable(table: Table): void {
    if (!this.auth.can('seating', 'edit')) return;
    this.tablePendingDeletion = table;
  }

  cancelDeleteTable(): void {
    this.tablePendingDeletion = null;
  }

  async confirmDeleteTable(): Promise<void> {
    const table = this.tablePendingDeletion;
    if (!table) return;
    this.tablePendingDeletion = null;
    try {
      const tables = await this.seatingApi.deleteTable(table.id);
      this.lastConfirmedTables = tables;
      this.store.replaceTables(tables);
      if (this.editingTableId === table.id) {
        this.cancelEditing();
      }
    } catch {
      this.toast.error('Impossible de supprimer la table.');
    }
  }

  private normalizeSeats(value: number | string | null | undefined): number {
    if (value === null || value === undefined || value === '') return DEFAULT_TABLE_SEATS;
    const seats = Math.trunc(Number(value));
    if (!Number.isFinite(seats)) return DEFAULT_TABLE_SEATS;
    return Math.min(Math.max(seats, 2), 40);
  }
}
