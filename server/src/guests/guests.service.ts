import { BadRequestException, ConflictException, Injectable, NotFoundException, OnApplicationBootstrap } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { randomBytes, randomUUID } from 'crypto';
import { EntityManager, In, Repository } from 'typeorm';
import { RoomGuestEntity } from '../housing/room-guest.entity';
import { TableGuestEntity } from '../seating/table-guest.entity';
import { EventKey, GuestCategory, GuestEntity, Kid, Rsvp } from './guest.entity';
import { AccountsService, normalizeEmail } from '../auth/accounts.service';
import { PresenceEntity } from '../final-weeks/entities/presence.entity';
import { guestPeople, GUEST_PLACEMENT_LOCK } from './guest-people';
import { HousingStayEntity } from '../housing/housing-stay.entity';
import { HouseEntity } from '../housing/house.entity';
import { RoomEntity } from '../housing/room.entity';
import { SeatingTableEntity } from '../seating/seating-table.entity';
import { AccountEntity } from '../auth/entities/account.entity';
import { CivilStayEntity } from '../civil/civil-stay.entity';

type GuestInput = Partial<Omit<GuestEntity, 'kids'>> & { kids?: Partial<Kid>[] };

export interface PublicRsvpPersonInput {
  id: string;
  rsvp: Rsvp;
  /** Only for households invited to the civil wedding. */
  civilRsvp?: Rsvp;
}

export interface PublicRsvpInput {
  people: PublicRsvpPersonInput[];
  events?: EventKey[];
  dietary?: string;
  transport?: string;
  needsHousing?: boolean;
  arrivalDate?: string;
}

const normalizeArrivalDate = (value: unknown): string => {
  const text = String(value ?? '').trim();
  if (!text) return '';
  const date = new Date(`${text}T12:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text) || Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== text) {
    throw new BadRequestException('Date d’arrivée invalide.');
  }
  return text;
};

export interface GuestPlacements {
  rooms: { personId: string; night: string | null; room: string; house: string }[];
  tables: { personId: string; table: string; seat: number | null }[];
  stays: { personId: string; arrivalDate: string; departureDate: string }[];
  civilStays: string[];
  presences: string[];
  account: { status: string } | null;
}

export interface ImportBatchResult {
  created: GuestEntity[];
  updated: GuestEntity[];
}

/** Carries the computed result out of a transaction that must not be committed (dry run). */
class ImportRollback extends Error {
  constructor(readonly result: ImportBatchResult) {
    super('import dry run');
  }
}

const RSVP_VALUES: Rsvp[] = ['confirmed', 'pending', 'declined'];
const EVENT_VALUES: EventKey[] = ['rehearsal', 'ceremony', 'dinner'];

const isRsvp = (value: unknown): value is Rsvp =>
  typeof value === 'string' && RSVP_VALUES.includes(value as Rsvp);

/** Jean and Alice are always in the guest list, in the reserved « Les mariés » category. */
export const COUPLE = [
  { firstName: 'Jean', lastName: 'Cazals de Fabel' },
  { firstName: 'Alice', lastName: 'Derennes' },
] as const;
const personKey = (person: { firstName: string; lastName: string }) =>
  `${person.firstName} ${person.lastName}`.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();

const GUEST_CATEGORIES: GuestCategory[] = ['maries', 'famille-moi', 'famille-elle', 'amis', 'amis-moi', 'amis-elle', 'temoins', 'temoins-moi', 'temoins-elle', 'enfants'];

/** Who keeps the entry when two guests become a couple: witness, then family, then a known side, then the rest. */
const coupleRank = (guest: GuestEntity): number =>
  guest.organizationRole === 'witness' || guest.category.startsWith('temoins') ? 0
    : guest.organizationRole === 'parent' || guest.organizationRole === 'sibling' || guest.category.startsWith('famille') ? 1
      : guest.category === 'amis-moi' || guest.category === 'amis-elle' ? 2 : 3;

@Injectable()
export class GuestsService implements OnApplicationBootstrap {
  private transactionManager?: EntityManager;
  constructor(
    @InjectRepository(GuestEntity)
    private readonly guestsRepository: Repository<GuestEntity>,
    @InjectRepository(RoomGuestEntity)
    private readonly roomAssignmentsRepository: Repository<RoomGuestEntity>,
    @InjectRepository(TableGuestEntity)
    private readonly tableAssignmentsRepository: Repository<TableGuestEntity>,
    private readonly accountsService: AccountsService,
  ) {}

  private transaction<T>(work: (service: GuestsService) => Promise<T>): Promise<T> {
    return this.guestsRepository.manager.transaction(async manager => {
      await manager.query('SELECT pg_advisory_xact_lock($1)', [GUEST_PLACEMENT_LOCK]);
      const service = new GuestsService(manager.getRepository(GuestEntity),
        manager.getRepository(RoomGuestEntity), manager.getRepository(TableGuestEntity),
        this.accountsService.withManager(manager));
      service.transactionManager = manager;
      return work(service);
    });
  }

  async onApplicationBootstrap(): Promise<void> {
    await this.ensureCouple();
  }

  /** Creates Jean and Alice if missing; a guest already saved under their name is moved to « Les mariés ». */
  async ensureCouple(): Promise<void> {
    if (!this.transactionManager) return this.transaction(service => service.ensureCouple());
    const guests = await this.guestsRepository.find();
    for (const person of COUPLE) {
      const existing = guests.find(guest => personKey(guest) === personKey(person));
      if (existing) {
        if (existing.category !== 'maries') await this.guestsRepository.save({ ...existing, category: 'maries' });
        continue;
      }
      const guest = this.guestsRepository.create({
        ...this.normalizeGuest({ ...person, rsvp: 'confirmed', invitedReligious: true, invitedCivil: true, civilRsvp: 'confirmed',
          invitationSent: true, events: ['rehearsal', 'ceremony', 'dinner'] }),
        category: 'maries',
      });
      guest.id = randomUUID();
      await this.guestsRepository.save(guest);
    }
  }

  async findAll(): Promise<GuestEntity[]> {
    if (!this.transactionManager) return this.transaction(service => service.findAll());
    const guests = await this.guestsRepository.find({
      order: { firstName: 'ASC', lastName: 'ASC' },
    });
    return Promise.all(guests.map(guest => this.ensureKidIds(guest)));
  }

  async findByInviteToken(token: string): Promise<GuestEntity> {
    if (!this.transactionManager) return this.transaction(service => service.findByInviteToken(token));
    const normalized = String(token ?? '').trim();
    if (normalized.length < 16) {
      throw new NotFoundException('Invitation introuvable.');
    }
    const guest = await this.guestsRepository.findOne({ where: { inviteToken: normalized } });
    if (!guest) {
      throw new NotFoundException('Invitation introuvable.');
    }
    return this.ensureKidIds(guest);
  }

  async create(rawGuest: GuestInput): Promise<GuestEntity> {
    if (!this.transactionManager) return this.transaction(service => service.create(rawGuest));
    const normalized = this.normalizeGuest(rawGuest);
    await this.accountsService.assertGuestAccountEmail(normalized.email, undefined, normalized.organizationRole);
    const guest = this.guestsRepository.create(normalized);
    guest.id = randomUUID();
    await this.assertPersonIds(guest);
    const savedGuest = await this.guestsRepository.save(guest);
    await this.accountsService.syncGuestAccount(savedGuest);
    return savedGuest;
  }

  async update(id: string, rawGuest: Partial<GuestInput>): Promise<GuestEntity> {
    if (!this.transactionManager) return this.transaction(service => service.update(id, rawGuest));
    const existing = await this.guestsRepository.findOne({ where: { id } });
    if (!existing) {
      throw new NotFoundException('Guest not found');
    }

    await this.accountsService.assertGuestAccountEmail(
      rawGuest.email ?? existing.email,
      id,
      rawGuest.organizationRole ?? existing.organizationRole,
    );

    const { inviteToken: _ignoredToken, inviteTokenCreatedAt: _ignoredAt, ...safePatch } = rawGuest;
    const previousIds = this.guestPersonIds(existing);
    const merged = this.guestsRepository.create({ id: existing.id, ...this.normalizeGuest({
      ...existing,
      ...safePatch,
    }, existing) });
    merged.inviteToken = existing.inviteToken;
    merged.inviteTokenCreatedAt = existing.inviteTokenCreatedAt;
    if (merged.partnerId && merged.hasPlusOne) {
      throw new ConflictException(`${existing.firstName} est en couple avec une autre ligne : déliez-les d’abord dans « Former des couples ».`);
    }
    await this.assertPersonIds(merged);
    const savedGuest = await this.guestsRepository.save(merged);
    await this.accountsService.syncGuestAccount(savedGuest);
    const validPersonIds = new Set(this.guestPersonIds(savedGuest));
    const removedPersonIds = previousIds.filter(personId => !validPersonIds.has(personId));
    if (removedPersonIds.length) {
      await this.deleteAssignmentsForGuestIds(removedPersonIds);
      await this.transactionManager!.getRepository(PresenceEntity).delete({ guestPersonId: In(removedPersonIds) });
      await this.transactionManager!.getRepository(HousingStayEntity).delete({ guestId: In(removedPersonIds) });
      await this.transactionManager!.getRepository(CivilStayEntity).delete({ personId: In(removedPersonIds) });
    }
    await this.removeDeclinedAssignments(savedGuest);
    if (!savedGuest.invitedCivil) {
      await this.transactionManager!.getRepository(CivilStayEntity).delete({ personId: In(this.guestPersonIds(savedGuest)) });
    }
    return savedGuest;
  }

  async delete(id: string): Promise<void> {
    if (!this.transactionManager) return this.transaction(service => service.delete(id));
    const existing = await this.guestsRepository.findOne({ where: { id } });
    if (!existing) {
      throw new NotFoundException('Guest not found');
    }
    if (existing.category === 'maries') throw new BadRequestException('Les mariés restent dans la liste des invités.');

    const result = await this.guestsRepository.delete(id);
    if (!result.affected) {
      throw new NotFoundException('Guest not found');
    }
    if (existing.partnerId) await this.guestsRepository.update({ id: existing.partnerId }, { partnerId: null });
    await this.deleteAssignmentsForGuestIds(this.guestPersonIds(existing));
    await this.transactionManager!.getRepository(PresenceEntity).delete({ guestPersonId: In(this.guestPersonIds(existing)) });
    await this.transactionManager!.getRepository(HousingStayEntity).delete({ guestId: In(this.guestPersonIds(existing)) });
    await this.transactionManager!.getRepository(CivilStayEntity).delete({ personId: In(this.guestPersonIds(existing)) });
    await this.accountsService.reconcileGuestAccounts(await this.guestsRepository.find());
  }

  /**
   * Makes two single guests one couple. Two witnesses or family members stay exactly where they are: each
   * keeps their entry, category, role, link and access, and the two entries only point at each other.
   * Otherwise one keeps their entry and the other becomes their +1, keeping their own category: the witness
   * (then family, then a known side, then the first given) keeps the entry, so the +1 never had an access to
   * lose. Their answers, rooms, tables, stays and presences follow them under the +1 id. Neither may already
   * be in a couple, and the +1 may not have children.
   */
  async formCouple(id: string, partnerId: unknown): Promise<GuestEntity[]> {
    if (!this.transactionManager) return this.transaction(service => service.formCouple(id, partnerId));
    if (typeof partnerId !== 'string' || !partnerId || partnerId === id) throw new BadRequestException('Choisissez une autre personne.');
    const [first, second] = await Promise.all([
      this.guestsRepository.findOne({ where: { id } }), this.guestsRepository.findOne({ where: { id: partnerId } }),
    ]);
    if (!first || !second) throw new NotFoundException('Guest not found');
    if (first.category === 'maries' || second.category === 'maries') throw new BadRequestException('Les mariés ne forment pas un couple d’invités.');
    if (first.hasPlusOne || second.hasPlusOne) throw new ConflictException('Une de ces deux personnes a déjà un +1.');
    if (first.partnerId || second.partnerId) throw new ConflictException('Une de ces deux personnes est déjà en couple.');
    if (coupleRank(first) <= 1 && coupleRank(second) <= 1) {
      await this.guestsRepository.update({ id: first.id }, { partnerId: second.id });
      await this.guestsRepository.update({ id: second.id }, { partnerId: first.id });
      return this.findAll();
    }
    const [guest, partner] = coupleRank(second) < coupleRank(first) ? [second, first] : [first, second];
    if (partner.kids?.some(kid => kid.name.trim())) throw new ConflictException('La personne ajoutée en +1 ne doit pas avoir d’enfants.');

    const manager = this.transactionManager!;
    const plusOneId = this.plusOneGuestId(guest.id);
    await this.roomAssignmentsRepository.update({ guestId: partner.id }, { guestId: plusOneId });
    await this.tableAssignmentsRepository.update({ guestId: partner.id }, { guestId: plusOneId });
    await manager.getRepository(HousingStayEntity).update({ guestId: partner.id }, { guestId: plusOneId });
    await manager.getRepository(PresenceEntity).update({ guestPersonId: partner.id }, { guestPersonId: plusOneId });
    await manager.getRepository(CivilStayEntity).update({ personId: partner.id }, { personId: plusOneId });
    await this.guestsRepository.delete(partner.id);

    const join = (a: string, b: string) => [a, b].map(text => text.trim()).filter(Boolean).join(' · ');
    await this.update(guest.id, {
      hasPlusOne: true,
      plusOneName: `${partner.firstName} ${partner.lastName}`.trim(),
      plusOneCategory: partner.category,
      plusOneRsvp: partner.rsvp,
      civilPlusOneRsvp: partner.civilRsvp,
      // The household goes where either of them was invited, and counts as sent if either invitation was.
      invitedReligious: guest.invitedReligious !== false || partner.invitedReligious !== false,
      invitedCivil: Boolean(guest.invitedCivil || partner.invitedCivil),
      invitationSent: Boolean(guest.invitationSent || partner.invitationSent),
      needsHousing: guest.needsHousing || partner.needsHousing,
      events: [...new Set([...(guest.events ?? []), ...(partner.events ?? [])])],
      transport: guest.transport || partner.transport,
      arrivalDate: guest.arrivalDate || partner.arrivalDate,
      dietary: join(guest.dietary, partner.dietary),
      notes: join(guest.notes, partner.notes),
    });
    await this.accountsService.reconcileGuestAccounts(await this.guestsRepository.find());
    return this.findAll();
  }

  /**
   * Undoes a couple. Two linked entries are simply unlinked. Otherwise the +1 gets their own entry back
   * (name split on the first space, their own category, the household's invitations, their own answers),
   * and their rooms, tables, stays and presences follow.
   */
  async splitCouple(id: string): Promise<GuestEntity[]> {
    if (!this.transactionManager) return this.transaction(service => service.splitCouple(id));
    const guest = await this.guestsRepository.findOne({ where: { id } });
    if (!guest) throw new NotFoundException('Guest not found');
    if (guest.category === 'maries') throw new BadRequestException('Les mariés ne forment pas un couple d’invités.');
    if (guest.partnerId) {
      await this.guestsRepository.update({ partnerId: guest.id }, { partnerId: null });
      await this.guestsRepository.update({ id: guest.id }, { partnerId: null });
      return this.findAll();
    }
    if (!guest.hasPlusOne) throw new ConflictException('Cette personne n’a pas de +1.');

    const [firstName, ...lastName] = (guest.plusOneName.trim() || `Accompagnant de ${guest.firstName}`).split(/\s+/);
    const partner = await this.create({
      firstName,
      lastName: lastName.join(' ') || guest.lastName,
      // Couples formed before the +1 kept their own category take the household's, as they did then.
      category: guest.plusOneCategory ?? guest.category,
      organizationRole: !guest.plusOneCategory && guest.organizationRole === 'parent' ? 'parent' : 'other',
      rsvp: guest.plusOneRsvp,
      civilRsvp: guest.civilPlusOneRsvp,
      invitedReligious: guest.invitedReligious,
      invitedCivil: guest.invitedCivil,
      invitationSent: guest.invitationSent,
      needsHousing: guest.needsHousing,
      events: guest.events,
      transport: guest.transport,
      arrivalDate: guest.arrivalDate,
    });

    const manager = this.transactionManager!;
    const plusOneId = this.plusOneGuestId(guest.id);
    await this.roomAssignmentsRepository.update({ guestId: plusOneId }, { guestId: partner.id });
    await this.tableAssignmentsRepository.update({ guestId: plusOneId }, { guestId: partner.id });
    await manager.getRepository(HousingStayEntity).update({ guestId: plusOneId }, { guestId: partner.id });
    await manager.getRepository(PresenceEntity).update({ guestPersonId: plusOneId }, { guestPersonId: partner.id });
    await manager.getRepository(CivilStayEntity).update({ personId: plusOneId }, { personId: partner.id });
    await this.update(guest.id, { hasPlusOne: false, plusOneName: '' });
    await this.accountsService.reconcileGuestAccounts(await this.guestsRepository.find());
    return this.findAll();
  }

  async importGuests(rawGuests: GuestInput[]): Promise<GuestEntity[]> {
    if (!Array.isArray(rawGuests) || !rawGuests.length || rawGuests.length > 2000) {
      throw new BadRequestException('Importez entre 1 et 2 000 foyers.');
    }
    if (!this.transactionManager) return this.transaction(service => service.importGuests(rawGuests));
    const seen = new Set<string>();
    for (const row of rawGuests) {
      if (!row || typeof row !== 'object') throw new BadRequestException('Ligne d’import invalide.');
      if (row.id) {
        if (seen.has(row.id)) throw new BadRequestException('Un foyer est sélectionné plusieurs fois dans l’import.');
        seen.add(row.id);
        await this.update(row.id, row);
      } else {
        await this.create(row);
      }
    }
    return this.findAll();
  }

  /**
   * Same merge semantics as importGuests (rows with an id update that household and keep its
   * invitation token and placements; rows without id create one; nothing is ever deleted), but
   * reports what was created/updated and can run as a dry run that rolls everything back.
   */
  async importBatch(rawGuests: GuestInput[], dryRun = false): Promise<ImportBatchResult> {
    if (!Array.isArray(rawGuests) || !rawGuests.length || rawGuests.length > 2000) {
      throw new BadRequestException('Importez entre 1 et 2 000 foyers.');
    }
    if (!this.transactionManager) {
      try {
        return await this.transaction(service => service.importBatch(rawGuests, dryRun));
      } catch (error) {
        if (error instanceof ImportRollback) return error.result;
        throw error;
      }
    }
    const seen = new Set<string>();
    const result: ImportBatchResult = { created: [], updated: [] };
    for (const row of rawGuests) {
      if (!row || typeof row !== 'object') throw new BadRequestException('Ligne d’import invalide.');
      if (row.id) {
        if (seen.has(row.id)) throw new BadRequestException('Un foyer est sélectionné plusieurs fois dans l’import.');
        seen.add(row.id);
        result.updated.push(await this.update(row.id, row));
      } else {
        result.created.push(await this.create(row));
      }
    }
    if (dryRun) throw new ImportRollback(result);
    return result;
  }

  /** Read-only: everything that placing, staying or having an account attaches to these people. */
  async placementsFor(personIds: string[], accountGuestId?: string): Promise<GuestPlacements> {
    const manager = this.guestsRepository.manager;
    const [assignments, rooms, houses, tableAssignments, tables, stays, civilStays, presences, account] = await Promise.all([
      manager.getRepository(RoomGuestEntity).find({ where: { guestId: In(personIds) } }),
      manager.getRepository(RoomEntity).find(),
      manager.getRepository(HouseEntity).find(),
      manager.getRepository(TableGuestEntity).find({ where: { guestId: In(personIds) } }),
      manager.getRepository(SeatingTableEntity).find(),
      manager.getRepository(HousingStayEntity).find({ where: { guestId: In(personIds) } }),
      manager.getRepository(CivilStayEntity).find({ select: { personId: true }, where: { personId: In(personIds) } }),
      manager.getRepository(PresenceEntity).find({ where: { guestPersonId: In(personIds) } }),
      accountGuestId ? manager.getRepository(AccountEntity).findOne({ where: { guestId: accountGuestId } }) : null,
    ]);
    const houseName = new Map(houses.map(house => [house.id, house.name]));
    const room = new Map(rooms.map(item => [item.id, item]));
    const table = new Map(tables.map(item => [item.id, item.name]));
    return {
      rooms: assignments.map(item => ({
        personId: item.guestId, night: item.night,
        room: room.get(item.roomId)?.name ?? '?', house: houseName.get(room.get(item.roomId)?.houseId ?? '') ?? '?',
      })),
      tables: tableAssignments.map(item => ({ personId: item.guestId, table: table.get(item.tableId) ?? '?', seat: item.seat })),
      stays: stays.map(item => ({ personId: item.guestId, arrivalDate: item.arrivalDate, departureDate: item.departureDate })),
      civilStays: civilStays.map(item => item.personId),
      presences: presences.map(item => item.guestPersonId),
      account: account ? { status: account.status } : null,
    };
  }

  async issueInviteToken(id: string, rotate = false): Promise<{ token: string }> {
    if (!this.transactionManager) return this.transaction(service => service.issueInviteToken(id, rotate));
    const guest = await this.guestsRepository.findOne({ where: { id } });
    if (!guest) {
      throw new NotFoundException('Guest not found');
    }
    if (guest.inviteToken && !rotate) {
      return { token: guest.inviteToken };
    }
    guest.inviteToken = randomBytes(32).toString('base64url');
    guest.inviteTokenCreatedAt = new Date();
    await this.guestsRepository.save(guest);
    return { token: guest.inviteToken };
  }

  async applyPublicRsvp(token: string, input: PublicRsvpInput): Promise<GuestEntity> {
    if (!this.transactionManager) return this.transaction(service => service.applyPublicRsvp(token, input));
    if (!input || typeof input !== 'object') throw new BadRequestException('Réponse invalide.');
    const guest = await this.findByInviteToken(token);
    const householdIds = new Set(this.guestPersonIds(guest));
    const people = Array.isArray(input.people) ? input.people : [];
    if (!people.length) {
      throw new BadRequestException('Indiquez une réponse pour chaque personne invitée.');
    }
    for (const person of people) {
      if (!person || !householdIds.has(person.id)) {
        throw new BadRequestException('Cette invitation ne concerne pas cette personne.');
      }
      if (!isRsvp(person.rsvp)) {
        throw new BadRequestException('Réponse RSVP invalide.');
      }
      if (person.civilRsvp !== undefined) {
        if (!guest.invitedCivil) throw new BadRequestException('Cette invitation ne concerne pas le mariage civil.');
        if (!isRsvp(person.civilRsvp)) throw new BadRequestException('Réponse RSVP invalide.');
      }
    }

    const rsvpById = new Map(people.map(person => [person.id, person.rsvp]));
    if (rsvpById.size !== people.length || rsvpById.size !== householdIds.size) {
      throw new BadRequestException('Indiquez une seule réponse pour chaque personne invitée.');
    }
    const primaryRsvp = rsvpById.get(guest.id);
    if (!primaryRsvp) {
      throw new BadRequestException('Indiquez une réponse pour l’invité principal.');
    }

    if (guest.hasPlusOne) {
      const plusId = this.plusOneGuestId(guest.id);
      guest.plusOneRsvp = rsvpById.get(plusId) ?? guest.plusOneRsvp ?? 'pending';
    }
    const civilById = new Map(people.flatMap(person => person.civilRsvp ? [[person.id, person.civilRsvp] as const] : []));
    guest.kids = this.normalizeKids(guest.kids, guest.kids).map(kid => ({
      ...kid,
      rsvp: rsvpById.get(kid.id) ?? kid.rsvp ?? 'pending',
      civilRsvp: civilById.get(kid.id) ?? kid.civilRsvp ?? 'pending',
    }));
    guest.rsvp = primaryRsvp;
    guest.civilRsvp = civilById.get(guest.id) ?? guest.civilRsvp ?? 'pending';
    if (guest.hasPlusOne) {
      guest.civilPlusOneRsvp = civilById.get(this.plusOneGuestId(guest.id)) ?? guest.civilPlusOneRsvp ?? 'pending';
    }

    if (input.events !== undefined) {
      if (!Array.isArray(input.events)) {
        throw new BadRequestException('Événements invalides.');
      }
      guest.events = input.events.filter((event): event is EventKey => EVENT_VALUES.includes(event));
    }
    if (input.dietary !== undefined) {
      guest.dietary = String(input.dietary ?? '').trim();
    }
    if (input.transport !== undefined) {
      guest.transport = String(input.transport ?? '').trim();
    }
    if (input.needsHousing !== undefined) {
      if (typeof input.needsHousing !== 'boolean') throw new BadRequestException('Besoin de couchage invalide.');
      guest.needsHousing = Boolean(input.needsHousing);
    }
    if (input.arrivalDate !== undefined) {
      guest.arrivalDate = normalizeArrivalDate(input.arrivalDate);
    }

    const saved = await this.guestsRepository.save(guest);
    await this.removeDeclinedAssignments(saved);
    return saved;
  }

  plusOneGuestId(guestId: string): string {
    return `${guestId}__plus_one`;
  }

  guestPersonIds(guest: Pick<GuestEntity, 'id' | 'hasPlusOne' | 'kids'>): string[] {
    return [
      guest.id,
      ...(guest.hasPlusOne ? [this.plusOneGuestId(guest.id)] : []),
      ...(guest.kids ?? []).filter(kid => kid.name.trim()).map(kid => kid.id),
    ];
  }

  private async deleteAssignmentsForGuestIds(guestIds: string[]): Promise<void> {
    await Promise.all([
      this.roomAssignmentsRepository.delete({ guestId: In(guestIds) }),
      this.tableAssignmentsRepository.delete({ guestId: In(guestIds) }),
    ]);
  }

  /** Declined people, or a household no longer invited to the religious wedding, leave their rooms and tables. */
  private async removeDeclinedAssignments(guest: GuestEntity): Promise<void> {
    const ids = guest.invitedReligious === false
      ? this.guestPersonIds(guest)
      : guestPeople(guest).filter(person => person.rsvp === 'declined').map(person => person.id);
    if (ids.length) await this.deleteAssignmentsForGuestIds(ids);
  }

  private async assertPersonIds(guest: GuestEntity): Promise<void> {
    const ids = this.guestPersonIds(guest);
    const others = (await this.guestsRepository.find()).filter(item => item.id !== guest.id);
    const used = new Set(others.flatMap(item => this.guestPersonIds(item)));
    if (new Set(ids).size !== ids.length || ids.some(id => used.has(id))) {
      throw new ConflictException('Un identifiant de personne appartient déjà à un autre membre ou foyer.');
    }
  }

  private normalizeGuest(guest: GuestInput, previous?: GuestEntity): Omit<GuestEntity, 'id'> {
    if (!guest || typeof guest !== 'object' || !String(guest.firstName ?? '').trim()) {
      throw new BadRequestException('Le prénom est obligatoire.');
    }
    for (const key of ['hasPlusOne', 'needsHousing', 'invitedReligious', 'invitedCivil', 'invitationSent'] as const) {
      if (guest[key] !== undefined && typeof guest[key] !== 'boolean') throw new BadRequestException('Choix oui/non invalide.');
    }
    for (const value of [guest.rsvp, guest.plusOneRsvp, guest.civilRsvp, guest.civilPlusOneRsvp]) {
      if (value !== undefined && !isRsvp(value)) throw new BadRequestException('Réponse RSVP invalide.');
    }
    if (guest.category !== undefined && !GUEST_CATEGORIES.includes(guest.category)) {
      throw new BadRequestException('Catégorie d’invité invalide.');
    }
    if (guest.plusOneCategory != null && (guest.plusOneCategory === 'maries' || !GUEST_CATEGORIES.includes(guest.plusOneCategory))) {
      throw new BadRequestException('Catégorie du +1 invalide.');
    }
    if (previous?.category === 'maries' ? guest.category !== 'maries' : guest.category === 'maries') {
      throw new BadRequestException('La catégorie « Les mariés » est réservée à Jean et Alice.');
    }
    if (guest.email &&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(guest.email).trim())) throw new BadRequestException('Adresse e-mail invalide.');
    const hasPlusOne = Boolean(guest.hasPlusOne);
    return {
      firstName: String(guest.firstName ?? '').trim(),
      lastName: String(guest.lastName ?? '').trim(),
      email: normalizeEmail(guest.email),
      organizationRole: guest.organizationRole && ['parent', 'sibling', 'witness', 'friend_cousin', 'other'].includes(guest.organizationRole)
        ? guest.organizationRole
        : guest.category?.startsWith('temoins') ? 'witness' : 'other',
      category: guest.category ?? 'amis',
      rsvp: isRsvp(guest.rsvp) ? guest.rsvp : 'pending',
      hasPlusOne,
      plusOneName: String(guest.plusOneName ?? '').trim(),
      plusOneCategory: hasPlusOne ? guest.plusOneCategory ?? null : null,
      // Only formCouple and splitCouple change the link, never a patch or an import.
      partnerId: previous?.partnerId ?? null,
      plusOneRsvp: hasPlusOne
        ? (isRsvp(guest.plusOneRsvp) ? guest.plusOneRsvp : (previous?.plusOneRsvp ?? 'pending'))
        : 'pending',
      kids: this.normalizeKids(guest.kids, previous?.kids),
      invitedReligious: guest.invitedReligious ?? previous?.invitedReligious ?? true,
      invitedCivil: guest.invitedCivil ?? previous?.invitedCivil ?? false,
      civilRsvp: isRsvp(guest.civilRsvp) ? guest.civilRsvp : (previous?.civilRsvp ?? 'pending'),
      civilPlusOneRsvp: hasPlusOne
        ? (isRsvp(guest.civilPlusOneRsvp) ? guest.civilPlusOneRsvp : (previous?.civilPlusOneRsvp ?? 'pending'))
        : 'pending',
      dietary: String(guest.dietary ?? '').trim(),
      events: Array.isArray(guest.events)
        ? guest.events.filter((event): event is EventKey => EVENT_VALUES.includes(event))
        : [],
      transport: String(guest.transport ?? '').trim(),
      needsHousing: Boolean(guest.needsHousing),
      arrivalDate: guest.arrivalDate !== undefined ? normalizeArrivalDate(guest.arrivalDate) : (previous?.arrivalDate ?? ''),
      notes: String(guest.notes ?? '').trim(),
      invitationSent: guest.invitationSent !== undefined ? Boolean(guest.invitationSent) : Boolean(previous?.invitationSent),
      // Only the civil invitation e-mail sets it.
      civilInvitationSentAt: previous?.civilInvitationSentAt ?? null,
      inviteToken: previous?.inviteToken ?? null,
      inviteTokenCreatedAt: previous?.inviteTokenCreatedAt ?? null,
    };
  }

  private async ensureKidIds(guest: GuestEntity): Promise<GuestEntity> {
    const kids = this.normalizeKids(guest.kids, guest.kids);
    const plusOneRsvp = isRsvp(guest.plusOneRsvp) ? guest.plusOneRsvp : 'pending';
    const needsHousing = Boolean(guest.needsHousing);
    const unchanged = JSON.stringify(kids) === JSON.stringify(guest.kids ?? [])
      && guest.plusOneRsvp === plusOneRsvp
      && guest.needsHousing === needsHousing;
    if (unchanged) {
      return guest;
    }
    guest.kids = kids;
    guest.plusOneRsvp = plusOneRsvp;
    guest.needsHousing = needsHousing;
    return this.guestsRepository.save(guest);
  }

  private normalizeKids(kids: unknown, previous: Kid[] = []): Kid[] {
    if (kids === undefined) return [];
    if (!Array.isArray(kids)) throw new BadRequestException('Liste des enfants invalide.');
    return kids.map(kid => {
      const value = kid as Partial<Kid> | null;
      const id = typeof value?.id === 'string' && value.id.trim()
        ? value.id.trim()
        : randomUUID();
      const previousKid = previous.find(item => item.id === id);
      if (value?.rsvp !== undefined && !isRsvp(value.rsvp)) throw new BadRequestException('Réponse RSVP enfant invalide.');
      if (value?.civilRsvp !== undefined && !isRsvp(value.civilRsvp)) throw new BadRequestException('Réponse RSVP enfant invalide.');
      const rawAge = value?.age;
      if (typeof rawAge === 'boolean') {
        throw new BadRequestException('L’âge d’un enfant doit être compris entre 0 et 17 ans.');
      }
      const hasAge = rawAge !== undefined && rawAge !== null && (typeof rawAge !== 'string' || rawAge.trim() !== '');
      if (
        hasAge
        && ((typeof rawAge !== 'number' && typeof rawAge !== 'string')
          || !Number.isInteger(Number(rawAge))
          || Number(rawAge) < 0
          || Number(rawAge) > 17)
      ) {
        throw new BadRequestException('L’âge d’un enfant doit être compris entre 0 et 17 ans.');
      }
      return {
        id,
        name: String(value?.name ?? '').trim(),
        age: rawAge === null || rawAge === undefined ? '' : (typeof rawAge === 'number' ? rawAge : String(rawAge).trim()),
        rsvp: isRsvp(value?.rsvp) ? value.rsvp : (previousKid?.rsvp ?? 'pending'),
        civilRsvp: isRsvp(value?.civilRsvp) ? value.civilRsvp : (previousKid?.civilRsvp ?? 'pending'),
      };
    }).filter(kid => kid.name);
  }
}
