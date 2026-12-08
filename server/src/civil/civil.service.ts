import { BadRequestException, ConflictException, Injectable, NotFoundException, OnApplicationBootstrap } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, Repository } from 'typeorm';
import { BedType } from '../planner/planner-state.entity';
import { GuestEntity } from '../guests/guest.entity';
import { civilPeople, GUEST_PLACEMENT_LOCK } from '../guests/guest-people';
import { CIVIL_AMBIANCES, CivilAmbiance, CivilRoomEntity } from './civil-room.entity';
import { CivilRoomPhotoEntity } from './civil-room-photo.entity';
import { CivilStayEntity } from './civil-stay.entity';
import { CivilVenueEntity } from './civil-venue.entity';
import { CIVIL_ROOMS_SEED, CIVIL_VENUE_SEED } from './civil-seed';

export interface CivilVenue {
  name: string; address: string; notes: string; startsOn: string; endsOn: string;
  townHall: string; ceremonyTime: string; cocktailTime: string; rsvpDeadline: string;
}
/** A room where someone of a household sleeps, as their invitation shows it. */
export interface HouseholdCivilRoom { name: string; building: string; floor: string; photoId: string | null }
export interface CivilRoomPhoto { id: string; url: string }
export interface CivilRoom {
  id: string; building: string; name: string; floor: string; bedType: BedType; beds: number; bedding: string;
  ambiance: CivilAmbiance; photos: CivilRoomPhoto[];
}
export interface CivilStay { personId: string; roomId: string | null; arrivalAt: string | null; departureAt: string | null; offsite: boolean }
export interface CivilState {
  venue: CivilVenue;
  rooms: CivilRoom[];
  stays: CivilStay[];
  people: ReturnType<typeof civilPeople>;
}
type RoomInput = { building?: unknown; name?: unknown; floor?: unknown; bedType?: unknown; beds?: unknown; bedding?: unknown; ambiance?: unknown };
type StayInput = { roomId?: unknown; arrivalAt?: unknown; departureAt?: unknown; offsite?: unknown };

const capacity = (room: Pick<CivilRoom, 'beds' | 'bedType'>) => room.beds * (room.bedType === 'double' ? 2 : 1);
const byName = new Intl.Collator('fr', { numeric: true, sensitivity: 'base' });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const MAX_PHOTOS_PER_ROOM = 6;
/** Decoded size; the base64 body stays under nginx's default 1 MB limit. */
export const MAX_PHOTO_BYTES = 700 * 1024;

const toVenue = (venue?: CivilVenueEntity): CivilVenue => ({
  name: venue?.name ?? '', address: venue?.address ?? '', notes: venue?.notes ?? '',
  startsOn: venue?.startsOn ?? '', endsOn: venue?.endsOn ?? '',
  townHall: venue?.townHall ?? '', ceremonyTime: venue?.ceremonyTime ?? '',
  cocktailTime: venue?.cocktailTime ?? '', rsvpDeadline: venue?.rsvpDeadline ?? '',
});

const toRoom = (room: CivilRoomEntity, photoIds: string[]): CivilRoom => ({
  id: room.id, building: room.building, name: room.name, floor: room.floor, bedType: room.bedType, beds: room.beds,
  bedding: room.bedding, ambiance: room.ambiance ?? '', photos: photoIds.map(id => ({ id, url: `/api/civil/photos/${id}` })),
});

/** Only formats every browser shows, recognised from their first bytes. */
export const imageType = (data: Buffer): string | null => {
  if (data.length > 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return 'image/jpeg';
  if (data.length > 8 && data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (data.length > 12 && data.toString('latin1', 0, 4) === 'RIFF' && data.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  return null;
};

@Injectable()
export class CivilService implements OnApplicationBootstrap {
  constructor(
    @InjectRepository(CivilVenueEntity)
    private readonly venueRepository: Repository<CivilVenueEntity>,
  ) {}

  /** What the public civil wedding page shows: no organiser notes, rooms or guests. */
  async publicVenue(): Promise<Omit<CivilVenue, 'notes'>> {
    const { notes: _notes, ...venue } = toVenue((await this.venueRepository.find({ order: { id: 'ASC' } }))[0]);
    return venue;
  }

  /** Rooms where these people sleep, each with its first photo: what their invitation shows, nothing about anyone else. */
  async householdRooms(personIds: string[]): Promise<HouseholdCivilRoom[]> {
    const manager = this.venueRepository.manager;
    const roomIds = await this.householdRoomIds(personIds);
    if (!roomIds.size) return [];
    const rooms = (await manager.getRepository(CivilRoomEntity).find()).filter(room => roomIds.has(room.id));
    const photos = await manager.getRepository(CivilRoomPhotoEntity)
      .find({ select: { id: true, roomId: true }, order: { createdAt: 'ASC', id: 'ASC' } });
    return rooms
      .sort((a, b) => byName.compare(a.building, b.building) || byName.compare(a.name, b.name))
      .map(room => ({
        name: room.name, building: room.building, floor: room.floor,
        photoId: photos.find(photo => photo.roomId === room.id)?.id ?? null,
      }));
  }

  /** A photo of a room where one of these people sleeps; any other photo is « introuvable ». */
  async householdPhoto(personIds: string[], photoId: string): Promise<{ contentType: string; data: Buffer }> {
    const photo = UUID.test(photoId)
      ? await this.venueRepository.manager.getRepository(CivilRoomPhotoEntity)
        .findOne({ select: { roomId: true, contentType: true, data: true }, where: { id: photoId } })
      : null;
    if (!photo || !(await this.householdRoomIds(personIds)).has(photo.roomId)) throw new NotFoundException('Photo introuvable.');
    return { contentType: photo.contentType, data: photo.data };
  }

  private async householdRoomIds(personIds: string[]): Promise<Set<string>> {
    const ids = new Set(personIds);
    const stays = await this.venueRepository.manager.getRepository(CivilStayEntity).find();
    return new Set(stays.flatMap(stay => stay.roomId && ids.has(stay.personId) ? [stay.roomId] : []));
  }

  /**
   * Creates the venue and its rooms once, when the table is still empty. Rooms created
   * before the ambiance column get the seed's ambiance once, matched by building and name.
   */
  async onApplicationBootstrap(): Promise<void> {
    await this.transaction(async manager => {
      await this.inviteHouseholdsWithCivilStays(manager);
      const venues = manager.getRepository(CivilVenueEntity);
      const rooms = manager.getRepository(CivilRoomEntity);
      if (!(await venues.count())) {
        await venues.save(venues.create(CIVIL_VENUE_SEED));
        for (const room of CIVIL_ROOMS_SEED) await rooms.save(rooms.create(room));
        return;
      }
      for (const room of await rooms.find()) {
        if (typeof room.ambiance === 'string') continue;
        const seed = CIVIL_ROOMS_SEED.find(item => item.building === room.building && item.name === room.name);
        await rooms.update({ id: room.id }, { ambiance: seed?.ambiance ?? '' });
      }
    });
  }

  /**
   * The civil page used to list every guest. Households that already have someone placed
   * there are invited to the civil wedding, so the split into two lists loses nothing.
   * Un-inviting a household deletes its civil stays, so this never re-invites anyone.
   */
  private async inviteHouseholdsWithCivilStays(manager: EntityManager): Promise<void> {
    const placed = new Set((await manager.getRepository(CivilStayEntity).find({ select: { personId: true } })).map(stay => stay.personId));
    if (!placed.size) return;
    const guests = manager.getRepository(GuestEntity);
    for (const guest of await guests.find({ where: { invitedCivil: false } })) {
      const ids = [guest.id, `${guest.id}__plus_one`, ...(guest.kids ?? []).map(kid => kid.id)];
      if (ids.some(id => placed.has(id))) await guests.update({ id: guest.id }, { invitedCivil: true });
    }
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
    // One query at a time: a transaction runs on a single connection.
    const venues = await manager.getRepository(CivilVenueEntity).find({ order: { id: 'ASC' } });
    const rooms = await manager.getRepository(CivilRoomEntity).find();
    const photos = await manager.getRepository(CivilRoomPhotoEntity)
      .find({ select: { id: true, roomId: true }, order: { createdAt: 'ASC', id: 'ASC' } });
    const stays = await manager.getRepository(CivilStayEntity).find();
    const guests = await manager.getRepository(GuestEntity).find({ order: { firstName: 'ASC', lastName: 'ASC' } });
    const venue = venues[0];
    return {
      venue: toVenue(venue),
      rooms: rooms
        .map(room => toRoom(room, photos.filter(photo => photo.roomId === room.id).map(photo => photo.id)))
        .sort((a, b) => byName.compare(a.building, b.building) || byName.compare(a.name, b.name)),
      stays: stays.map(({ personId, roomId, arrivalAt, departureAt, offsite }) => ({ personId, roomId, arrivalAt, departureAt, offsite: offsite ?? false })),
      // Placement projection only: no email, notes or invitation tokens.
      people: guests.flatMap(civilPeople),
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

  private time(value: unknown, label: string): string {
    if (value === null || value === '') return '';
    if (typeof value !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) throw new BadRequestException(`${label} : heure invalide.`);
    return value;
  }

  private date(value: unknown, label: string): string {
    if (value === null || value === '') return '';
    const valid = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
      && !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
    if (!valid) throw new BadRequestException(`${label} : date invalide.`);
    return value as string;
  }

  async updateVenue(input: Partial<Record<keyof CivilVenue, unknown>>): Promise<CivilState> {
    return this.transaction(async manager => {
      const venues = manager.getRepository(CivilVenueEntity);
      const venue = (await venues.find({ order: { id: 'ASC' } }))[0]
        ?? venues.create(toVenue());
      venue.name = this.text(input?.name ?? venue.name, 'Nom du lieu', { required: true });
      venue.address = this.text(input?.address ?? venue.address, 'Adresse', { max: 500 });
      venue.notes = this.text(input?.notes ?? venue.notes, 'Informations pratiques', { max: 5000 });
      venue.startsOn = this.date(input?.startsOn ?? venue.startsOn ?? '', 'Début du séjour');
      venue.endsOn = this.date(input?.endsOn ?? venue.endsOn ?? '', 'Fin du séjour');
      venue.townHall = this.text(input?.townHall ?? venue.townHall, 'Mairie');
      venue.ceremonyTime = this.time(input?.ceremonyTime ?? venue.ceremonyTime ?? '', 'Heure de la cérémonie');
      venue.cocktailTime = this.time(input?.cocktailTime ?? venue.cocktailTime ?? '', 'Heure du cocktail');
      venue.rsvpDeadline = this.date(input?.rsvpDeadline ?? venue.rsvpDeadline ?? '', 'Date limite de réponse');
      if (venue.startsOn && venue.endsOn && venue.endsOn < venue.startsOn) {
        throw new BadRequestException('La fin du séjour doit être le jour du début ou après.');
      }
      await venues.save(venue);
      return this.read(manager);
    });
  }

  private roomValues(input: RoomInput) {
    const beds = Number(input.beds);
    if (!Number.isInteger(beds) || beds < 1 || beds > 8) throw new BadRequestException('Indiquez entre 1 et 8 lits.');
    if (input.bedType !== 'single' && input.bedType !== 'double') throw new BadRequestException('Type de lit invalide.');
    const ambiance = input.ambiance ?? '';
    if (ambiance !== '' && !CIVIL_AMBIANCES.includes(ambiance as never)) throw new BadRequestException('Ambiance invalide.');
    return {
      building: this.text(input.building, 'Bâtiment', { required: true }),
      name: this.text(input.name, 'Nom de la chambre', { required: true }),
      floor: this.text(input.floor, 'Étage'),
      bedding: this.text(input.bedding, 'Couchage'),
      bedType: input.bedType as BedType,
      beds,
      ambiance: ambiance as CivilAmbiance,
    };
  }

  private async insertRoom(manager: EntityManager, input: RoomInput): Promise<CivilRoom> {
    const rooms = manager.getRepository(CivilRoomEntity);
    return toRoom(await rooms.save(rooms.create(this.roomValues(input ?? {}))), []);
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
      // Occupants keep their arrival and departure; stays with neither room nor dates are removed.
      const stays = manager.getRepository(CivilStayEntity);
      for (const stay of await stays.find({ where: { roomId } })) {
        if (stay.arrivalAt || stay.departureAt || stay.offsite) {
          await stays.update({ personId: stay.personId }, { roomId: null });
        } else {
          await stays.delete(stay.personId);
        }
      }
      await manager.getRepository(CivilRoomPhotoEntity).delete({ roomId });
      const result = await manager.getRepository(CivilRoomEntity).delete(roomId);
      if (!result.affected) throw new NotFoundException('Chambre introuvable.');
      return this.read(manager);
    });
  }

  /** Adds a JPEG, PNG or WebP photo sent as base64 (the client shrinks it first). */
  async addPhoto(roomId: string, input: { data?: unknown }): Promise<CivilState> {
    const encoded = input?.data;
    if (typeof encoded !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) throw new BadRequestException('Photo invalide.');
    const data = Buffer.from(encoded, 'base64');
    if (data.length > MAX_PHOTO_BYTES) throw new BadRequestException('Photo trop lourde : 700 Ko au maximum.');
    const contentType = imageType(data);
    if (!contentType) throw new BadRequestException('Format non pris en charge : JPEG, PNG ou WebP.');
    return this.transaction(async manager => {
      if (!UUID.test(roomId) || !(await manager.getRepository(CivilRoomEntity).count({ where: { id: roomId } }))) {
        throw new NotFoundException('Chambre introuvable.');
      }
      const photos = manager.getRepository(CivilRoomPhotoEntity);
      if (await photos.count({ where: { roomId } }) >= MAX_PHOTOS_PER_ROOM) {
        throw new ConflictException(`${MAX_PHOTOS_PER_ROOM} photos au maximum par chambre.`);
      }
      await photos.save(photos.create({ roomId, contentType, data }));
      return this.read(manager);
    });
  }

  async removePhoto(roomId: string, photoId: string): Promise<CivilState> {
    return this.transaction(async manager => {
      const result = UUID.test(roomId) && UUID.test(photoId)
        ? await manager.getRepository(CivilRoomPhotoEntity).delete({ id: photoId, roomId })
        : { affected: 0 };
      if (!result.affected) throw new NotFoundException('Photo introuvable.');
      return this.read(manager);
    });
  }

  async photo(photoId: string): Promise<{ contentType: string; data: Buffer }> {
    const photo = UUID.test(photoId)
      ? await this.venueRepository.manager.getRepository(CivilRoomPhotoEntity)
        .findOne({ select: { contentType: true, data: true }, where: { id: photoId } })
      : null;
    if (!photo) throw new NotFoundException('Photo introuvable.');
    return { contentType: photo.contentType, data: photo.data };
  }

  /**
   * Updates only the fields present in the body. Sleeping off site and having a room exclude each other:
   * the last one sent wins. A person left with no room, no dates and not off site is removed.
   */
  async saveStay(personId: string, input: StayInput): Promise<CivilState> {
    const body = input ?? {};
    return this.transaction(async manager => {
      const person = (await manager.getRepository(GuestEntity).find()).flatMap(civilPeople).find(item => item.id === personId);
      if (!person) throw new NotFoundException('Personne introuvable.');
      const stays = manager.getRepository(CivilStayEntity);
      const stay = await stays.findOne({ where: { personId } })
        ?? stays.create({ personId, roomId: null, arrivalAt: null, departureAt: null, offsite: false });
      if ('offsite' in body) {
        if (typeof body.offsite !== 'boolean') throw new BadRequestException('« Ne dort pas sur place » invalide.');
        stay.offsite = body.offsite;
        if (body.offsite) stay.roomId = null;
      }
      if ('arrivalAt' in body) stay.arrivalAt = this.dateTime(body.arrivalAt, 'Arrivée');
      if ('departureAt' in body) stay.departureAt = this.dateTime(body.departureAt, 'Départ');
      if (stay.arrivalAt && stay.departureAt && stay.departureAt <= stay.arrivalAt) {
        throw new BadRequestException('Le départ doit être après l’arrivée.');
      }
      if ('roomId' in body) {
        const roomId = body.roomId;
        if (roomId !== null && (typeof roomId !== 'string' || !roomId)) throw new BadRequestException('Choisissez une chambre.');
        if (roomId && roomId !== stay.roomId) {
          if (!UUID.test(roomId)) throw new NotFoundException('Chambre introuvable.');
          const room = await manager.getRepository(CivilRoomEntity).findOne({ where: { id: roomId } });
          if (!room) throw new NotFoundException('Chambre introuvable.');
          if (await stays.count({ where: { roomId } }) >= capacity(room)) throw new ConflictException('Cette chambre est complète.');
        }
        if (roomId && body.offsite === true) throw new BadRequestException('Une personne qui ne dort pas sur place n’a pas de chambre.');
        stay.roomId = roomId as string | null;
        if (roomId) stay.offsite = false;
      }
      if (!stay.roomId && !stay.arrivalAt && !stay.departureAt && !stay.offsite) await stays.delete({ personId });
      else await stays.save({ personId, roomId: stay.roomId, arrivalAt: stay.arrivalAt, departureAt: stay.departureAt, offsite: stay.offsite ?? false });
      return this.read(manager);
    });
  }
}
