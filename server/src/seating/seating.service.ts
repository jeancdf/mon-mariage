import { BadRequestException, ConflictException, HttpException, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, Repository } from 'typeorm';
import { SeatingTableEntity } from './seating-table.entity';
import { TableGuestEntity } from './table-guest.entity';
import { FLOOR_HEIGHT, FLOOR_WIDTH, Table, TableShape } from './seating.types';
import { guestPeople, GUEST_PLACEMENT_LOCK } from '../guests/guest-people';
import { GuestEntity } from '../guests/guest.entity';

export interface SeatingPerson {
  id: string;
  guestId: string;
  parentGuestId: string;
  firstName: string;
  lastName: string;
  fullName: string;
  category: GuestEntity['category'];
  rsvp: GuestEntity['rsvp'];
  dietary: string;
  isPlusOne: boolean;
  isKid: boolean;
  age: number | string | null;
  needsHousing: boolean;
}

type PlacementOutcome =
  | { status: 'unassigned' }
  | { status: 'full' }
  | {
    status: 'placed';
    tableId: string;
    seat: number;
    previous: { tableId: string; seat: number | null } | null;
    swapped: { guestId: string; tableId: string; seat: number | null } | null;
  };

export type PlacementResult = { guestId: string } & Extract<PlacementOutcome, { status: 'placed' }>;

class BulkDryRunRollback extends Error {}

@Injectable()
export class SeatingService {
  constructor(
    @InjectRepository(SeatingTableEntity)
    private readonly tablesRepository: Repository<SeatingTableEntity>,
    @InjectRepository(TableGuestEntity)
    private readonly assignmentsRepository: Repository<TableGuestEntity>,
    @Optional()
    @InjectRepository(GuestEntity)
    private readonly guestsRepository?: Repository<GuestEntity>,
  ) {}

  private async withPlacementLock<T>(
    work: (
      tablesRepo: Repository<SeatingTableEntity>,
      assignmentsRepo: Repository<TableGuestEntity>,
    ) => Promise<T>,
  ): Promise<T> {
    const manager = this.tablesRepository.manager ?? this.assignmentsRepository.manager;
    if (manager?.transaction) {
      return manager.transaction(async txManager => {
        if (txManager.query) {
          await txManager.query('SELECT pg_advisory_xact_lock($1)', [GUEST_PLACEMENT_LOCK]);
        }
        return work(
          txManager.getRepository(SeatingTableEntity),
          txManager.getRepository(TableGuestEntity),
        );
      });
    }
    return work(this.tablesRepository, this.assignmentsRepository);
  }

  async findPeople(): Promise<SeatingPerson[]> {
    const repo = this.guestsRepository ?? this.tablesRepository.manager?.getRepository(GuestEntity);
    if (!repo) return [];
    const guests = await repo.find({ order: { firstName: 'ASC', lastName: 'ASC' } });
    return guests.flatMap(guest => {
      const kidsById = new Map((guest.kids ?? []).map(kid => [kid.id, kid]));
      return guestPeople(guest).map(person => {
        const kid = person.isKid ? kidsById.get(person.id) : undefined;
        return {
          id: person.id,
          guestId: guest.id,
          parentGuestId: person.parentGuestId,
          firstName: person.firstName,
          lastName: person.lastName,
          fullName: `${person.firstName} ${person.lastName}`.trim(),
          category: person.category,
          rsvp: person.rsvp,
          dietary: guest.dietary ?? '',
          isPlusOne: person.isPlusOne,
          isKid: person.isKid,
          age: kid?.age ?? null,
          needsHousing: person.needsHousing,
        };
      });
    });
  }

  async findAll(): Promise<Table[]> {
    const tables = await this.tablesRepository.find({
      relations: { assignments: true },
      order: { name: 'ASC' },
    });
    await this.normalize(tables);
    return tables.map(table => this.mapTable(table));
  }

  async createTable(input: { name: string; seats: number; shape?: TableShape; x?: number; y?: number }): Promise<Table[]> {
    const name = typeof input?.name === 'string' ? input.name.trim() : '';
    if (!name) throw new BadRequestException('Le nom de la table est obligatoire.');
    await this.withPlacementLock(async tablesRepo => {
      await tablesRepo.save(tablesRepo.create({
        name,
        seats: this.normalizeSeats(input.seats),
        shape: 'rect',
        x: this.clamp(Number(input.x), 0, FLOOR_WIDTH),
        y: this.clamp(Number(input.y), 0, FLOOR_HEIGHT),
        rotation: 0,
      }));
    });
    return this.findAll();
  }

  async updateTable(id: string, input: Partial<Table>): Promise<Table[]> {
    if (!input || typeof input !== 'object') throw new BadRequestException('Données invalides.');
    let validatedName: string | undefined;
    if (input.name !== undefined) {
      if (typeof input.name !== 'string' || !input.name.trim()) {
        throw new BadRequestException('Le nom de la table est obligatoire.');
      }
      validatedName = input.name.trim();
    }
    let validatedRotation: number | undefined;
    if (input.rotation !== undefined) {
      const rawRotation: unknown = input.rotation;
      if (
        typeof rawRotation === 'boolean'
        || rawRotation === null
        || (typeof rawRotation === 'string' && !rawRotation.trim())
        || !Number.isFinite(Number(rawRotation))
      ) {
        throw new BadRequestException('Rotation invalide.');
      }
      const rot = Number(rawRotation);
      validatedRotation = ((Math.round(rot) % 360) + 360) % 360;
    }

    await this.withPlacementLock(async (tablesRepo, assignmentsRepo) => {
      const table = await tablesRepo.findOne({
        where: { id },
        relations: { assignments: true },
      });
      if (!table) throw new NotFoundException('Table not found');
      if (validatedName !== undefined) table.name = validatedName;
      if (input.seats !== undefined) {
        const seats = this.normalizeSeats(input.seats);
        const seated = (table.assignments ?? []).length;
        if (seats < seated) {
          throw new ConflictException(`${seated} invités sont assis à cette table. Déplacez-en ${seated - seats} avant de réduire le nombre de places.`);
        }
        table.seats = seats;
      }
      table.shape = 'rect';
      if (input.x !== undefined) table.x = this.clamp(Number(input.x), 0, FLOOR_WIDTH);
      if (input.y !== undefined) table.y = this.clamp(Number(input.y), 0, FLOOR_HEIGHT);
      if (validatedRotation !== undefined) table.rotation = validatedRotation;
      const { assignments: _assignments, ...tableScalars } = table;
      await tablesRepo.save(tableScalars);
      await this.relocateOverflow(table, assignmentsRepo);
    });
    return this.findAll();
  }

  async deleteTable(id: string): Promise<Table[]> {
    await this.withPlacementLock(async tablesRepo => {
      const result = await tablesRepo.delete(id);
      if (!result.affected) throw new NotFoundException('Table not found');
    });
    return this.findAll();
  }

  async assignGuest(guestId: string, tableId: string | null, seat?: number | null): Promise<Table[]> {
    await this.assignmentsRepository.manager.transaction(async manager => {
      await manager.query('SELECT pg_advisory_xact_lock($1)', [GUEST_PLACEMENT_LOCK]);
      const outcome = await this.placeGuest(manager, guestId, tableId, seat);
      if (outcome.status === 'full') throw new ConflictException('Cette table est complète.');
    });
    return this.findAll();
  }

  /** Places many people in ONE transaction (one lock): any failing item rolls the whole batch back. */
  async bulkAssignGuests(
    items: { guestId: string; tableId: string; seat?: number | null }[],
    dryRun = false,
  ): Promise<{ results: PlacementResult[]; tables: Table[] | null }> {
    let results: PlacementResult[] = [];
    try {
      await this.assignmentsRepository.manager.transaction(async manager => {
        await manager.query('SELECT pg_advisory_xact_lock($1)', [GUEST_PLACEMENT_LOCK]);
        const people = (await manager.getRepository(GuestEntity).find()).flatMap(guestPeople);
        const done: PlacementResult[] = [];
        for (const [index, item] of items.entries()) {
          try {
            const outcome = await this.placeGuest(manager, item.guestId, item.tableId, item.seat, people);
            if (outcome.status !== 'placed') throw new ConflictException('La table est complète.');
            done.push({ guestId: item.guestId, ...outcome });
          } catch (error) {
            if (!(error instanceof HttpException)) throw error;
            throw new HttpException(`Affectation ${index + 1} (${item.guestId}) : ${error.message}`, error.getStatus());
          }
        }
        results = done;
        if (dryRun) throw new BulkDryRunRollback();
      });
    } catch (error) {
      if (!(error instanceof BulkDryRunRollback)) throw error;
      return { results, tables: null };
    }
    return { results, tables: await this.findAll() };
  }

  /** Shared placement logic; must run inside a transaction that already holds GUEST_PLACEMENT_LOCK. */
  private async placeGuest(
    manager: EntityManager,
    guestId: string,
    tableId: string | null,
    seat?: number | null,
    knownPeople?: ReturnType<typeof guestPeople>,
  ): Promise<PlacementOutcome> {
    const assignmentsRepository = manager.getRepository(TableGuestEntity);
    const tablesRepository = manager.getRepository(SeatingTableEntity);
    const previous = await assignmentsRepository.findOne({ where: { guestId } });
    const previousPlace = previous ? { tableId: previous.tableId, seat: previous.seat } : null;
    if (!tableId) {
      await assignmentsRepository.delete({ guestId });
      return { status: 'unassigned' };
    }
    const people = knownPeople ?? (await manager.getRepository(GuestEntity).find()).flatMap(guestPeople);
    const person = people.find(item => item.id === guestId);
    if (!person) throw new NotFoundException('Personne introuvable.');
    if (person.rsvp === 'declined') throw new ConflictException('Cette personne a décliné l’invitation.');

    const table = await tablesRepository.findOne({
      where: { id: tableId },
      relations: { assignments: true },
    });
    if (!table) throw new NotFoundException('Table not found');
    const others = (table.assignments ?? []).filter(assignment => assignment.guestId !== guestId);
    const taken = new Set(others.map(assignment => assignment.seat)
      .filter((value): value is number => value !== null));

    const targetSeat = Number.isInteger(seat) && Number(seat) >= 0 && Number(seat) < table.seats
      ? Number(seat)
      : this.firstFreeSeat(table.seats, taken);

    if (targetSeat === null) return { status: 'full' };

    let swapped: { guestId: string; tableId: string; seat: number | null } | null = null;
    const occupant = others.find(assignment => assignment.seat === targetSeat);
    if (occupant) {
      if (previous) {
        occupant.tableId = previous.tableId;
        occupant.seat = previous.seat;
      } else {
        const fallback = this.firstFreeSeat(table.seats, taken);
        if (fallback === null) return { status: 'full' };
        occupant.seat = fallback;
      }
      await assignmentsRepository.save(occupant);
      swapped = { guestId: occupant.guestId, tableId: occupant.tableId, seat: occupant.seat };
    }

    const assignment = previous ?? assignmentsRepository.create({ guestId });
    assignment.tableId = tableId;
    assignment.seat = targetSeat;
    await assignmentsRepository.save(assignment);
    return { status: 'placed', tableId, seat: targetSeat, previous: previousPlace, swapped };
  }

  /** Reseat assignments left out of range after a seat-count reduction; fail if any no longer fit. */
  private async relocateOverflow(
    table: SeatingTableEntity,
    assignmentsRepo: Repository<TableGuestEntity> = this.assignmentsRepository,
  ): Promise<void> {
    const assignments = await assignmentsRepo.find({ where: { tableId: table.id } });
    const taken = new Set(
      assignments
        .filter(assignment => assignment.seat !== null && assignment.seat >= 0 && assignment.seat < table.seats)
        .map(assignment => assignment.seat as number),
    );
    for (const assignment of assignments) {
      if (assignment.seat !== null && assignment.seat >= 0 && assignment.seat < table.seats) continue;
      const free = this.firstFreeSeat(table.seats, taken);
      if (free === null) {
        throw new ConflictException('Cette table est complète.');
      }
      assignment.seat = free;
      taken.add(free);
      await assignmentsRepo.save(assignment);
    }
  }

  /** Legacy rows have no position/seat: lay tables out on a grid and give guests the first free seats. */
  private async normalize(tables: SeatingTableEntity[]): Promise<void> {
    const dirtyTables: SeatingTableEntity[] = [];
    const dirtyAssignments: TableGuestEntity[] = [];
    tables.forEach((table, index) => {
      let tableIsDirty = false;
      if (table.x === null || table.y === null) {
        table.x = 190 + (index % 4) * 330;
        table.y = 170 + Math.floor(index / 4) * 270;
        tableIsDirty = true;
      }
      if (table.shape !== 'rect') {
        table.shape = 'rect';
        tableIsDirty = true;
      }
      if (tableIsDirty) dirtyTables.push(table);
      const used = new Set<number>();
      const sorted = [...(table.assignments ?? [])].sort((a, b) =>
        (a.seat ?? Number.MAX_SAFE_INTEGER) - (b.seat ?? Number.MAX_SAFE_INTEGER) || a.guestId.localeCompare(b.guestId));
      for (const assignment of sorted) {
        let seatNumber = assignment.seat;
        if (seatNumber === null || seatNumber < 0 || seatNumber >= table.seats || used.has(seatNumber)) {
          seatNumber = this.firstFreeSeat(table.seats, used);
          if (seatNumber === null) continue;
          assignment.seat = seatNumber;
          dirtyAssignments.push(assignment);
        }
        used.add(seatNumber);
      }
    });
    if (dirtyTables.length || dirtyAssignments.length) {
      await this.withPlacementLock(async (lockedTablesRepo, lockedAssignmentsRepo) => {
        if (dirtyTables.length) {
          await lockedTablesRepo.save(dirtyTables.map(({ assignments: _assignments, ...rest }) => rest));
        }
        if (dirtyAssignments.length) await lockedAssignmentsRepo.save(dirtyAssignments);
      });
    }
  }

  private firstFreeSeat(seats: number, taken: Set<number>): number | null {
    for (let seatNumber = 0; seatNumber < seats; seatNumber += 1) {
      if (!taken.has(seatNumber)) return seatNumber;
    }
    return null;
  }

  private normalizeSeats(value: unknown): number {
    const seats = Math.trunc(Number(value)) || 10;
    return Math.min(Math.max(seats, 2), 40);
  }

  private clamp(value: number, min: number, max: number): number {
    if (!Number.isFinite(value)) return (min + max) / 2;
    return Math.min(Math.max(value, min), max);
  }

  private mapTable(table: SeatingTableEntity): Table {
    return {
      id: table.id,
      name: table.name,
      seats: table.seats,
      shape: 'rect',
      x: table.x ?? FLOOR_WIDTH / 2,
      y: table.y ?? FLOOR_HEIGHT / 2,
      rotation: table.rotation ?? 0,
      assignments: (table.assignments ?? [])
        .filter(assignment => assignment.seat !== null)
        .sort((a, b) => (a.seat as number) - (b.seat as number))
        .map(assignment => ({ guestId: assignment.guestId, seat: assignment.seat as number })),
    };
  }
}
