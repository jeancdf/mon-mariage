import { provideHttpClient } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { CdkDrag, CdkDragDrop, CdkDropList } from '@angular/cdk/drag-drop';
import { SeatingApiService } from '../../data/seating-api.service';
import { Table } from '../../data/types';
import { WeddingStore } from '../../data/store';
import { FLOOR_HEIGHT, FLOOR_WIDTH, SeatingComponent } from './seating.component';
import { AuthService } from '../../auth/auth.service';
import { GuestPerson } from '../../shared/wedding-utils';

const table = (assignments: Table['assignments'], id = 'table-1', seats = 10): Table => ({
  id,
  name: id === 'table-1' ? 'Table 1' : 'Table 2',
  seats,
  shape: 'rect',
  x: 100,
  y: 100,
  rotation: 0,
  assignments,
});

describe('SeatingComponent', () => {
  let assignGuest: ReturnType<typeof vi.fn>;
  let updateTable: ReturnType<typeof vi.fn>;
  let createTable: ReturnType<typeof vi.fn>;
  let loadPeople: ReturnType<typeof vi.fn>;
  let can: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    assignGuest = vi.fn(async (guestId: string, _tableId: string, seat: number | null) => [
      table([{ guestId, seat: seat ?? 0 }]),
    ]);
    updateTable = vi.fn(async (id: string, patch: Partial<Table>) => [{ ...table([]), id, ...patch }]);
    createTable = vi.fn(async (input: Partial<Table>) => [{ ...table([]), ...input }]);
    loadPeople = vi.fn(async (): Promise<GuestPerson[]> => []);
    can = vi.fn(() => true);
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        { provide: SeatingApiService, useValue: { assignGuest, updateTable, createTable, loadPeople } },
        { provide: AuthService, useValue: { can } },
      ],
    });
  });

  it('refuses the central drop zone when the table is full', () => {
    const component = TestBed.runInInjectionContext(() => new SeatingComponent());
    const currentTable = table(
      [
        { guestId: 'guest-1', seat: 0 },
        { guestId: 'guest-2', seat: 1 },
      ],
      'table-1',
      2,
    );
    const drag = { data: 'guest-1' } as CdkDrag<string>;

    expect(component.tableEnterPredicate(currentTable)(drag)).toBe(false);
  });

  it('allows a seated guest to target an occupied seat at another full table', () => {
    const component = TestBed.runInInjectionContext(() => new SeatingComponent());
    const source = table([{ guestId: 'guest-1', seat: 0 }]);
    const target = table(
      [
        { guestId: 'guest-2', seat: 0 },
        { guestId: 'guest-3', seat: 1 },
      ],
      'table-2',
      2,
    );
    component.store.tables.set([source, target]);

    expect(component.seatEnterPredicate(target, 0)({ data: 'guest-1' } as CdkDrag<string>)).toBe(
      true,
    );
    expect(component.seatEnterPredicate(target, 0)({ data: 'unplaced' } as CdkDrag<string>)).toBe(
      false,
    );
  });

  it('places a guest on the explicit seat target without using drop coordinates', async () => {
    const component = TestBed.runInInjectionContext(() => new SeatingComponent());
    const source = table([{ guestId: 'guest-1', seat: 0 }]);
    const target = table([], 'table-2');
    component.store.tables.set([source, target]);
    const container = { data: target } as CdkDropList<Table>;
    const event = {
      item: { data: 'guest-1' },
      container,
      previousContainer: { data: source },
    } as unknown as CdkDragDrop<Table>;

    await component.onSeatDrop(event, target, 4);

    expect(assignGuest).toHaveBeenCalledWith('guest-1', 'table-2', 4);
  });

  it('uses the first free seat for a drop at the centre of another table', async () => {
    const component = TestBed.runInInjectionContext(() => new SeatingComponent());
    const source = table([{ guestId: 'guest-1', seat: 0 }]);
    const target = table([], 'table-2');
    component.store.tables.set([source, target]);
    const event = { item: { data: 'guest-1' } } as unknown as CdkDragDrop<Table>;

    await component.onTableDrop(event, target);

    expect(assignGuest).toHaveBeenCalledWith('guest-1', 'table-2', null);
  });

  it('loads seating people via SeatingApiService when user lacks guests permission (C6)', async () => {
    const people: GuestPerson[] = [
      { id: 'p1', firstName: 'Léa', lastName: 'Dupont', category: 'amis', rsvp: 'confirmed', parentGuestId: 'p1', isPlusOne: false, isKid: false },
    ];
    loadPeople.mockResolvedValueOnce(people);
    can.mockImplementation((section: string) => section === 'seating');

    const component = TestBed.runInInjectionContext(() => new SeatingComponent());
    await Promise.resolve();
    await Promise.resolve();

    expect(loadPeople).toHaveBeenCalledTimes(1);
    expect(component.guests()).toEqual(people);
  });

  it('cleans up pointer listeners on pointercancel and component destroy (M42)', () => {
    const fixture = TestBed.createComponent(SeatingComponent);
    const component = fixture.componentInstance;
    const t = table([], 'table-1');
    component.store.tables.set([t]);

    const removeSpy = vi.spyOn(window, 'removeEventListener');
    const div = document.createElement('div');
    component.onTablePointerDown({ button: 0, clientX: 0, clientY: 0, target: div, preventDefault: vi.fn() } as unknown as PointerEvent, t);

    window.dispatchEvent(new PointerEvent('pointermove', { clientX: 40, clientY: 40 }));
    expect(component.draggingTableId()).toBe('table-1');

    window.dispatchEvent(new Event('pointercancel'));
    expect(component.draggingTableId()).toBeNull();
    expect(component.store.tables()[0].x).toBe(100);
    expect(removeSpy).toHaveBeenCalledWith('pointercancel', expect.any(Function));

    component.onTablePointerDown({ button: 0, clientX: 0, clientY: 0, target: div, preventDefault: vi.fn() } as unknown as PointerEvent, t);
    window.dispatchEvent(new PointerEvent('pointermove', { clientX: 30, clientY: 30 }));
    fixture.destroy();
    expect(component.draggingTableId()).toBeNull();
  });

  it('ignores pointerdown on action buttons and supports tap-to-place guest selection (M43)', async () => {
    const component = TestBed.runInInjectionContext(() => new SeatingComponent());
    const t = table([], 'table-1');
    component.store.tables.set([t]);

    const actionsBtn = document.createElement('button');
    const actionsDiv = document.createElement('div');
    actionsDiv.className = 'floor-table-actions';
    actionsDiv.appendChild(actionsBtn);
    component.onTablePointerDown({ button: 0, clientX: 0, clientY: 0, target: actionsBtn, preventDefault: vi.fn() } as unknown as PointerEvent, t);
    window.dispatchEvent(new PointerEvent('pointermove', { clientX: 50, clientY: 50 }));
    expect(component.draggingTableId()).toBeNull();

    component.selectGuestToPlace('guest-1');
    expect(component.selectedGuestId()).toBe('guest-1');
    component.onSeatClick(t, 2);
    await Promise.resolve();
    expect(component.selectedGuestId()).toBeNull();
    expect(assignGuest).toHaveBeenCalledWith('guest-1', 'table-1', 2);
  });

  it('computes directional bounding extents so 40-seat tables are placed on-canvas and drag freely vertically (M44)', () => {
    const component = TestBed.runInInjectionContext(() => new SeatingComponent());
    const large = table([], 'big', 40);
    component.store.tables.set([large]);

    const layout = component.layoutOf(large);
    const { halfW, halfH } = component.boundingHalfExtents(layout, 0);
    expect(halfW).toBeGreaterThan(390);
    expect(halfH).toBeLessThan(80);

    const spot = component.findFreeSpot(40);
    expect(spot.x - halfW).toBeGreaterThanOrEqual(0);
    expect(spot.x + halfW).toBeLessThanOrEqual(FLOOR_WIDTH);
    expect(spot.y - halfH).toBeGreaterThanOrEqual(0);
    expect(spot.y + halfH).toBeLessThanOrEqual(FLOOR_HEIGHT);

    component.zoom.set(1);
    const div = document.createElement('div');
    component.onTablePointerDown({ button: 0, clientX: 500, clientY: 450, target: div, preventDefault: vi.fn() } as unknown as PointerEvent, { ...large, x: 500, y: 450 });
    window.dispatchEvent(new PointerEvent('pointermove', { clientX: 500, clientY: 150 }));
    expect(component.store.tables()[0].y).toBe(150);
    window.dispatchEvent(new Event('pointercancel'));
  });

  it('serializes optimistic mutations so an earlier failure never reverts a newer succeeded rotation (M45)', async () => {
    const component = TestBed.runInInjectionContext(() => new SeatingComponent());
    const initial = table([]);
    component.store.tables.set([initial]);

    let rejectFirst!: (err: unknown) => void;
    let resolveSecond!: (val: Table[]) => void;
    updateTable
      .mockImplementationOnce(() => new Promise((_, reject) => { rejectFirst = reject; }))
      .mockImplementationOnce(() => new Promise(resolve => { resolveSecond = resolve; }));

    const first = component.rotateTable(initial);
    const second = component.rotateTable(component.store.tables()[0]);
    expect(component.store.tables()[0].rotation).toBe(90);

    await Promise.resolve();
    rejectFirst(new Error('Network error'));
    await first;
    expect(component.store.tables()[0].rotation).toBe(90);

    await Promise.resolve();
    resolveSecond([{ ...initial, rotation: 90 }]);
    await second;
    expect(component.store.tables()[0].rotation).toBe(90);
  });

  it('prevents duplicate table submissions and defaults blank seats to 10 (M54, Mineur #24)', async () => {
    const component = TestBed.runInInjectionContext(() => new SeatingComponent());
    let resolveCreate!: (val: Table[]) => void;
    createTable.mockImplementationOnce(() => new Promise(resolve => { resolveCreate = resolve; }));

    component.tableForm = { name: 'Honneur', seats: '' };
    const first = component.addTable();
    expect(component.savingTable()).toBe(true);
    await component.addTable();
    expect(createTable).toHaveBeenCalledTimes(1);
    expect(createTable).toHaveBeenCalledWith(expect.objectContaining({ name: 'Honneur', seats: 10 }));

    resolveCreate([table([])]);
    await first;
    expect(component.savingTable()).toBe(false);
  });
});

describe('WeddingStore table seating', () => {
  it('moves a guest to an empty seat on the same table', () => {
    const store = new WeddingStore();
    store.tables.set([table([{ guestId: 'guest-1', seat: 0 }])]);

    store.assignGuestTable('guest-1', 'table-1', 4);

    expect(store.tables()[0].assignments).toEqual([{ guestId: 'guest-1', seat: 4 }]);
  });

  it('swaps guests between occupied seats on the same table', () => {
    const store = new WeddingStore();
    store.tables.set([
      table([
        { guestId: 'guest-1', seat: 0 },
        { guestId: 'guest-2', seat: 1 },
      ]),
    ]);

    store.assignGuestTable('guest-1', 'table-1', 1);

    expect(store.tables()[0].assignments).toEqual(
      expect.arrayContaining([
        { guestId: 'guest-1', seat: 1 },
        { guestId: 'guest-2', seat: 0 },
      ]),
    );
  });

  it('swaps guests between two full tables', () => {
    const store = new WeddingStore();
    store.tables.set([
      table([{ guestId: 'guest-1', seat: 0 }], 'table-1', 1),
      table([{ guestId: 'guest-2', seat: 0 }], 'table-2', 1),
    ]);

    store.assignGuestTable('guest-1', 'table-2', 0);

    expect(store.tables()[0].assignments).toEqual([{ guestId: 'guest-2', seat: 0 }]);
    expect(store.tables()[1].assignments).toEqual([{ guestId: 'guest-1', seat: 0 }]);
  });

  it('keeps the plan unchanged when an unplaced guest targets an occupied seat at a full table', () => {
    const store = new WeddingStore();
    const fullTable = table([{ guestId: 'guest-1', seat: 0 }], 'table-1', 1);
    store.tables.set([fullTable]);

    store.assignGuestTable('unplaced', 'table-1', 0);

    expect(store.tables()).toEqual([fullTable]);
  });
});
