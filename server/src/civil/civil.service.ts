import { BadRequestException, ConflictException, Injectable, NotFoundException, OnApplicationBootstrap } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, Repository } from 'typeorm';
import { BedType } from '../planner/planner-state.entity';
import { GuestEntity } from '../guests/guest.entity';
import { guestPeople, GUEST_PLACEMENT_LOCK } from '../guests/guest-people';
import { CivilRoomEntity } from './civil-room.entity';
import { CivilStayEntity } from './civil-stay.entity';
import { CivilVenueEntity } from './civil-venue.entity';
import { CIVIL_ROOMS_SEED, CIVIL_VENUE_SEED } from './civil-seed';

export interface CivilVenue { name: string; address: string; notes: string }
export interface CivilRoom { id: string; building: string; name: string; floor: string; bedType: BedType; beds: number; bedding: string }
export interface CivilStay { personId: string; roomId: string | null; arrivalAt: string | null; departureAt: string | null }
export interface CivilState {
  venue: CivilVenue;
  rooms: CivilRoom[];
  stays: CivilStay[];
  people: ReturnType<typeof guestPeople>;
}
type RoomInput = { building?: unknown; name?: unknown; floor?: unknown; bedType?: unknown; beds?: unknown; bedding?: unknown };
type StayInput = { roomId?: unknown; arrivalAt?: unknown; departureAt?: unknown };

const capacity = (room: Pick<CivilRoom, 'beds' | 'bedType'>) => room.beds * (room.bedType === 'double' ? 2 : 1);
const byName = new Intl.Collator('fr', { numeric: true, sensitivity: 'base' });

@Injectable()
export class CivilService implements OnApplicationBootstrap {
  constructor(
    @InjectRepository(CivilVenueEntity)
    private readonly venueRepository: Repository<CivilVenueEntity>,
  ) {}

  /** Creates the venue and its rooms once, when the table is still empty. */
  async onApplicationBootstrap(): Promise<void> {
    await this.transaction(async manager => {
      const venues = manager.getRepository(CivilVenueEntity);
      if (await venues.count()) return;
      await venues.save(venues.create(CIVIL_VENUE_SEED));
      const rooms = manager.getRepository(CivilRoomEntity);
      for (const room of CIVIL_ROOMS_SEED) await rooms.save(rooms.create(room));
    });
  }

  private transaction<T>(work: (manager: EntityManager) => Promise<T>): Promise<T> {
    return this.venueRepository.manager.transaction(async manager => {
      await manager.query('SELECT pg_advisory_xact_lock($1)', [GUEST_PLACEMENT_LOCK]);
      return work(manager);
    });
  }

  state(): Promise<CivilState> {
    return this.transaction(manager => this.read(manager));
  }

  private async read(manager: EntityManager): Promise<CivilState> {
    const [venues, rooms, stays, guests] = await Promise.all([
      manager.getRepository(CivilVenueEntity).find({ order: { id: 'ASC' } }),
      manager.getRepository(CivilRoomEntity).find(),
      manager.getRepository(CivilStayEntity).find(),
      manager.getRepository(GuestEntity).find({ order: { firstName: 'ASC', lastName: 'ASC' } }),
    ]);
    const venue = venues[0];
    return {
      venue: { name: venue?.name ?? '', address: venue?.address ?? '', notes: venue?.notes ?? '' },
      rooms: rooms
        .map(({ id, building, name, floor, bedType, beds, bedding }) => ({ id, building, name, floor, bedType, beds, bedding }))
        .sort((a, b) => byName.compare(a.building, b.building) || byName.compare(a.name, b.name)),
      stays: stays.map(({ personId, roomId, arrivalAt, departureAt }) => ({ personId, roomId, arrivalAt, departureAt })),
      // Placement projection only: no email, notes or invitation tokens.
      people: guests.flatMap(guestPeople),
    };
  }

  private text(value: unknown, label: string, { required = false, max = 200 } = {}): string {
    if (value === undefined || value === null) value = '';
    if (typeof value !== 'string') throw new BadRequestException(`${label} invalide.`);
    const trimmed = value.trim();
    if (required && !trimmed) throw new BadRequestException(`${label} : champ obligatoire.`);
    if (trimmed.length > max) throw new BadRequestException(`${label} : ${max} caractères au maximum.`);
    return trimmed;
  }

  private dateTime(value: unknown, label: string): string | null {
    if (value === null || value === '') return null;
    const valid = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)
      && !Number.isNaN(Date.parse(`${value}:00Z`)) && new Date(`${value}:00Z`).toISOString().slice(0, 16) === value;
    if (!valid) throw new BadRequestException(`${label} : date et heure invalides.`);
    return value as string;
  }

  async updateVenue(input: Partial<Record<keyof CivilVenue, unknown>>): Promise<CivilState> {
    return this.transaction(async manager => {
      const venues = manager.getRepository(CivilVenueEntity);
      const venue = (await venues.find({ order: { id: 'ASC' } }))[0] ?? venues.create({ name: '', address: '', notes: '' });
      venue.name = this.text(input?.name ?? venue.name, 'Nom du lieu', { required: true });
      venue.address = this.text(input?.address ?? venue.address, 'Adresse', { max: 500 });
      venue.notes = this.text(input?.notes ?? venue.notes, 'Informations pratiques', { max: 5000 });
      await venues.save(venue);
      return this.read(manager);
    });
  }

  private roomValues(input: RoomInput) {
    const beds = Number(input.beds);
    if (!Number.isInteger(beds) || beds < 1 || beds > 8) throw new BadRequestException('Indiquez entre 1 et 8 lits.');
    if (input.bedType !== 'single' && input.bedType !== 'double') throw new BadRequestException('Type de lit invalide.');
    return {
      building: this.text(input.building, 'Bâtiment', { required: true }),
      name: this.text(input.name, 'Nom de la chambre', { required: true }),
      floor: this.text(input.floor, 'Étage'),
      bedding: this.text(input.bedding, 'Couchage'),
      bedType: input.bedType as BedType,
      beds,
    };
  }

  private insertRoom(manager: EntityManager, input: RoomInput): Promise<CivilRoom> {
    const rooms = manager.getRepository(CivilRoomEntity);
    return rooms.save(rooms.create(this.roomValues(input ?? {})));
  }

  createRoomRecord(input: RoomInput): Promise<CivilRoom> {
    return this.transaction(manager => this.insertRoom(manager, input));
  }

  createRoom(input: RoomInput): Promise<CivilState> {
    return this.transaction(async manager => {
      await this.insertRoom(manager, input);
      return this.read(manager);
    });
  }

  async updateRoom(roomId: string, input: RoomInput): Promise<CivilState> {
    return this.transaction(async manager => {
      const rooms = manager.getRepository(CivilRoomEntity);
      const room = await rooms.findOne({ where: { id: roomId } });
      if (!room) throw new NotFoundException('Chambre introuvable.');
      const values = this.roomValues({ ...room, ...input });
      const occupants = await manager.getRepository(CivilStayEntity).count({ where: { roomId } });
      if (occupants > capacity(values)) {
        throw new ConflictException(`Cette chambre compte ${occupants} occupants. Déplacez-en ${occupants - capacity(values)} avant de réduire la capacité.`);
      }
      await rooms.save({ ...room, ...values });
      return this.read(manager);
    });
  }

  async deleteRoom(roomId: string): Promise<CivilState> {
    return this.transaction(async manager => {
      // Occupants keep their arrival and departure; they simply have no room any more.
      await manager.getRepository(CivilStayEntity).update({ roomId }, { roomId: null });
      const result = await manager.getRepository(CivilRoomEntity).delete(roomId);
      if (!result.affected) throw new NotFoundException('Chambre introuvable.');
      return this.read(manager);
    });
  }

  /** Updates only the fields present in the body. A person left with no room and no dates is removed. */
  async saveStay(personId: string, input: StayInput): Promise<CivilState> {
    const body = input ?? {};
    return this.transaction(async manager => {
      const person = (await manager.getRepository(GuestEntity).find()).flatMap(guestPeople).find(item => item.id === personId);
      if (!person) throw new NotFoundException('Personne introuvable.');
      const stays = manager.getRepository(CivilStayEntity);
      const stay = await stays.findOne({ where: { personId } })
        ?? stays.create({ personId, roomId: null, arrivalAt: null, departureAt: null });
      if ('arrivalAt' in body) stay.arrivalAt = this.dateTime(body.arrivalAt, 'Arrivée');
      if ('departureAt' in body) stay.departureAt = this.dateTime(body.departureAt, 'Départ');
      if (stay.arrivalAt && stay.departureAt && stay.departureAt <= stay.arrivalAt) {
        throw new BadRequestException('Le départ doit être après l’arrivée.');
      }
      if ('roomId' in body) {
        const roomId = body.roomId;
        if (roomId !== null && (typeof roomId !== 'string' || !roomId)) throw new BadRequestException('Choisissez une chambre.');
        if (roomId && roomId !== stay.roomId) {
          const room = await manager.getRepository(CivilRoomEntity).findOne({ where: { id: roomId } });
          if (!room) throw new NotFoundException('Chambre introuvable.');
          if (await stays.count({ where: { roomId } }) >= capacity(room)) throw new ConflictException('Cette chambre est complète.');
        }
        stay.roomId = roomId as string | null;
      }
      if (!stay.roomId && !stay.arrivalAt && !stay.departureAt) await stays.delete({ personId });
      else await stays.save({ personId, roomId: stay.roomId, arrivalAt: stay.arrivalAt, departureAt: stay.departureAt });
      return this.read(manager);
    });
  }
}
