import { Injectable } from '@angular/core';
import { AdminAccount, AdminProfile, McpToken, McpTokenAccess } from '../data/admin-api.service';
import { DashboardSummary } from '../data/dashboard-api.service';
import {
  FinalWeeksHub, FinalWeeksPerson, FinalWeeksTask, MealKind, TaskPayload,
} from '../data/final-weeks-api.service';
import {
  Budget, BudgetCategory, BudgetItem, BudgetPayment, BudgetSharing, Guest, House, Room, Table, Task, TodoGroup, Vendor,
} from '../data/types';
import { allGuestPeople, civilPeople, emptyGuest, guestPeople } from '../shared/wedding-utils';
import { DemoDataset, DemoPresence, createDemoDataset } from './demo-data';
import { HousingCalendar } from '../data/housing-api.service';
import { CivilAmbiance, CivilInvitationsSummary, CivilRoom, CivilState, CivilStay, MAX_ROOM_PHOTOS } from '../data/civil-api.service';
import { PublicRsvpPerson } from '../data/public-api.service';
import { IDEA_CATEGORIES, Idea, MAX_IDEA_PHOTOS } from '../data/ideas-api.service';

const MEAL_KINDS: MealKind[] = ['breakfast', 'lunch', 'dinner'];
/** Tasks without an explicit end are drawn as one hour, matching the final-weeks gantt. */
const DEFAULT_TASK_DURATION = 60 * 60 * 1000;

const newId = (): string => Math.random().toString(36).slice(2, 11);

const DAY_MS = 24 * 60 * 60 * 1000;

/** Two sample MCP tokens, so the administration shows an active one and a revoked one. */
const demoMcpTokens = (): McpToken[] => {
  const now = Date.now();
  const at = (days: number) => new Date(now + days * DAY_MS).toISOString();
  return [
    { id: newId(), label: 'Claude sur mon ordinateur', access: 'all', state: 'active',
      createdAt: at(-12), expiresAt: at(78), lastUsedAt: at(-1), revokedAt: null },
    { id: newId(), label: 'Ancien assistant', access: 'read-only', state: 'revoked',
      createdAt: at(-40), expiresAt: at(50), lastUsedAt: at(-30), revokedAt: at(-20) },
  ];
};

const localDate = (date: Date): string => {
  const month = `${date.getMonth() + 1}`.padStart(2, '0');
  const day = `${date.getDate()}`.padStart(2, '0');
  return `${date.getFullYear()}-${month}-${day}`;
};

const shiftDays = (date: string, offset: number): string => {
  const shifted = new Date(`${date}T12:00:00`);
  shifted.setDate(shifted.getDate() + offset);
  return localDate(shifted);
};

/** Thrown by the demo backend so the interceptor can surface a matching HTTP status. */
export class DemoHttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

/**
 * In-memory replacement for the NestJS API, used only while the demo mode is on.
 * It owns a mutable copy of the demo dataset so a visitor can create, edit and
 * delete freely: nothing leaves the browser, and reloading restores the seed.
 */
@Injectable({ providedIn: 'root' })
export class DemoBackendService {
  private data: DemoDataset = createDemoDataset();
  private nightAssignments = this.initialNightAssignments();
  private housingStays: Record<string, { arrivalDate: string; departureDate: string }> = {};
  private mcpTokens = demoMcpTokens();

  private initialNightAssignments(): HousingCalendar['assignments'] {
    return this.data.houses.flatMap(house => house.rooms.flatMap(room => room.guestIds.map(guestId => ({ guestId, roomId: room.id, night: this.data.eventConfig.weddingDate }))));
  }

  reset(): void {
    this.data = createDemoDataset();
    this.nightAssignments = this.initialNightAssignments();
    this.housingStays = {};
    this.mcpTokens = demoMcpTokens();
  }

  hasRsvpToken(token: string): boolean {
    return Boolean(token) && this.data.guests.some(guest => guest.inviteToken === token);
  }

  handle(method: string, path: string, body: unknown): unknown {
    const segments = path.replace(/^\/api\//, '').split('/').map(decodeURIComponent);
    const [root] = segments;
    const rest = segments.slice(1);
    switch (root) {
      case 'auth': return this.auth(method, rest);
      case 'event-config': return this.data.eventConfig;
      case 'health': return { status: 'ok' };
      case 'guests': return this.guests(method, rest, body);
      case 'housing': return this.housing(method, rest, body);
      case 'civil': return rest[0] === 'invitations' ? this.civilInvitations(method, rest) : this.civil(method, rest, body);
      case 'ideas': return this.ideasRoutes(method, rest, body);
      case 'seating': return this.seating(method, rest, body);
      case 'budget': return this.budgetRoutes(method, rest, body);
      case 'todos': return this.todosRoutes(method, rest, body);
      case 'vendors': return this.vendorsRoutes(method, rest, body);
      case 'dashboard': return this.dashboard();
      case 'final-weeks': return this.finalWeeks(method, rest, body);
      case 'public': return this.publicRoutes(method, rest, body);
      case 'admin': return this.admin(method, rest, body);
      default: throw new DemoHttpError(404, `Route de démonstration inconnue : ${path}`);
    }
  }

  // ── Auth ──────────────────────────────────────────────────────────
  private auth(method: string, rest: string[]): unknown {
    const [action] = rest;
    if (action === 'me' || action === 'login') {
      return { account: this.data.account, csrfToken: 'demo-csrf-token' };
    }
    if (action === 'logout') return { success: true };
    if (action === 'setup') return { configured: true };
    if (action === 'invitation') {
      throw new DemoHttpError(403, 'Les invitations ne s’utilisent pas en mode démonstration.');
    }
    if (action === 'password') {
      throw new DemoHttpError(403, 'Le mot de passe ne peut pas être modifié en mode démonstration.');
    }
    throw new DemoHttpError(404, `Route d’authentification inconnue : ${method} ${rest.join('/')}`);
  }

  private issueInviteToken(): string {
    const bytes = new Uint8Array(32);
    crypto.getRandomValues(bytes);
    let binary = '';
    bytes.forEach(value => { binary += String.fromCharCode(value); });
    return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  // ── Guests ────────────────────────────────────────────────────────
  private guestResponse(guest: Guest): Guest {
    const { inviteToken, ...fields } = guest;
    return { ...fields, hasInviteLink: Boolean(inviteToken) };
  }

  private guests(method: string, rest: string[], body: unknown): unknown {
    if (method === 'GET' && rest.length === 0) return this.data.guests.map(guest => this.guestResponse(guest));
    if (method === 'PUT' && rest[0] === 'import') {
      const payload = body as { guests?: Partial<Guest>[] };
      if (!payload.guests?.length) throw new DemoHttpError(400, 'Import vide.');
      const next = [...this.data.guests];
      const seen = new Set<string>();
      for (const row of payload.guests) {
        if (row.id) {
          if (seen.has(row.id)) throw new DemoHttpError(400, 'Un foyer est sélectionné plusieurs fois.');
          seen.add(row.id);
          const current = this.find(next, row.id, 'Foyer introuvable.');
          next[next.indexOf(current)] = { ...current, ...row, inviteToken: current.inviteToken };
        } else next.push({ ...emptyGuest(), events: [], ...row, id: newId(), inviteToken: null });
      }
      this.data.guests = next;
      this.pruneAssignments();
      return this.data.guests.map(guest => this.guestResponse(guest));
    }
    if (method === 'POST' && rest.length === 0) {
      const guest = { ...(body as Guest), id: (body as Guest).id || newId() };
      this.data.guests = [...this.data.guests, guest];
      return this.guestResponse(guest);
    }
    if (method === 'PATCH' && rest.length === 1) {
      const existing = this.find(this.data.guests, rest[0], 'Invité introuvable.');
      const patch = body as Partial<Guest>;
      const { inviteToken: _ignoredToken, partnerId: _ignoredPartner, ...safePatch } = patch;
      if (existing.partnerId && safePatch.hasPlusOne) {
        throw new DemoHttpError(409, `${existing.firstName} est en couple avec une autre ligne : déliez-les d’abord dans « Former des couples ».`);
      }
      const updated = { ...existing, ...safePatch, id: existing.id, inviteToken: existing.inviteToken };
      this.data.guests = this.data.guests.map(guest => guest.id === updated.id ? updated : guest);
      this.pruneAssignments();
      return this.guestResponse(updated);
    }
    if (method === 'POST' && rest.length === 2 && rest[1] === 'invite-link') {
      const guest = this.find(this.data.guests, rest[0], 'Invité introuvable.');
      if (!guest.inviteToken) guest.inviteToken = this.issueInviteToken();
      return { token: guest.inviteToken, path: '/i/' + guest.inviteToken };
    }
    if (method === 'POST' && rest.length === 3 && rest[1] === 'invite-link' && rest[2] === 'regenerate') {
      const guest = this.find(this.data.guests, rest[0], 'Invité introuvable.');
      guest.inviteToken = this.issueInviteToken();
      return { token: guest.inviteToken, path: '/i/' + guest.inviteToken };
    }
    if (method === 'POST' && rest.length === 2 && rest[1] === 'couple') {
      const first = this.find(this.data.guests, rest[0], 'Invité introuvable.');
      const second = this.find(this.data.guests, `${(body as { partnerId?: unknown } | null)?.partnerId ?? ''}`, 'Invité introuvable.');
      if (second.id === first.id) throw new DemoHttpError(400, 'Choisissez une autre personne.');
      if (first.hasPlusOne || second.hasPlusOne) throw new DemoHttpError(409, 'Une de ces deux personnes a déjà un +1.');
      if (first.partnerId || second.partnerId) throw new DemoHttpError(409, 'Une de ces deux personnes est déjà en couple.');
      // Same rules as the server: two witnesses or family members are only linked; otherwise the witness,
      // then family, then a known side keeps the entry and the other becomes the +1 with their own category.
      const rank = (item: Guest) => item.organizationRole === 'witness' || item.category.startsWith('temoins') ? 0
        : item.organizationRole === 'parent' || item.organizationRole === 'sibling' || item.category.startsWith('famille') ? 1
          : item.category === 'amis-moi' || item.category === 'amis-elle' ? 2 : 3;
      if (rank(first) <= 1 && rank(second) <= 1) {
        this.data.guests = this.data.guests.map(item => item.id === first.id ? { ...item, partnerId: second.id }
          : item.id === second.id ? { ...item, partnerId: first.id } : item);
        return this.data.guests.map(item => this.guestResponse(item));
      }
      const [guest, partner] = rank(second) < rank(first) ? [second, first] : [first, second];
      if (partner.kids.length) throw new DemoHttpError(409, 'La personne ajoutée en +1 ne doit pas avoir d’enfants.');
      this.movePerson(partner.id, `${guest.id}__plus_one`);
      const couple: Guest = {
        ...guest, hasPlusOne: true, plusOneName: `${partner.firstName} ${partner.lastName}`.trim(),
        plusOneCategory: partner.category, plusOneRsvp: partner.rsvp, civilPlusOneRsvp: partner.civilRsvp,
        invitedReligious: guest.invitedReligious !== false || partner.invitedReligious !== false,
        invitedCivil: Boolean(guest.invitedCivil || partner.invitedCivil),
        invitationSent: Boolean(guest.invitationSent || partner.invitationSent),
        needsHousing: guest.needsHousing || partner.needsHousing,
        events: [...new Set([...guest.events, ...partner.events])],
        transport: guest.transport || partner.transport,
        arrivalDate: guest.arrivalDate || partner.arrivalDate,
      };
      this.data.guests = this.data.guests.filter(item => item.id !== partner.id).map(item => item.id === guest.id ? couple : item);
      this.pruneAssignments();
      return this.data.guests.map(item => this.guestResponse(item));
    }
    if (method === 'POST' && rest.length === 2 && rest[1] === 'split') {
      const guest = this.find(this.data.guests, rest[0], 'Invité introuvable.');
      if (guest.partnerId) {
        this.data.guests = this.data.guests.map(item => item.id === guest.id || item.partnerId === guest.id ? { ...item, partnerId: null } : item);
        return this.data.guests.map(item => this.guestResponse(item));
      }
      if (!guest.hasPlusOne) throw new DemoHttpError(409, 'Cette personne n’a pas de +1.');
      const [firstName, ...lastName] = (guest.plusOneName.trim() || `Accompagnant de ${guest.firstName}`).split(/\s+/);
      const partner: Guest = {
        ...emptyGuest(), id: newId(), inviteToken: null, firstName, lastName: lastName.join(' ') || guest.lastName,
        category: guest.plusOneCategory ?? guest.category, rsvp: guest.plusOneRsvp ?? guest.rsvp, civilRsvp: guest.civilPlusOneRsvp ?? 'pending',
        invitedReligious: guest.invitedReligious, invitedCivil: guest.invitedCivil, invitationSent: guest.invitationSent,
        needsHousing: guest.needsHousing, events: [...guest.events], transport: guest.transport, arrivalDate: guest.arrivalDate,
      };
      this.movePerson(`${guest.id}__plus_one`, partner.id);
      this.data.guests = [...this.data.guests.map(item => item.id === guest.id ? { ...guest, hasPlusOne: false, plusOneName: '', plusOneCategory: null } : item), partner];
      this.pruneAssignments();
      return this.data.guests.map(item => this.guestResponse(item));
    }
    if (method === 'DELETE' && rest.length === 1) {
      this.data.guests = this.data.guests.filter(guest => guest.id !== rest[0])
        .map(guest => guest.partnerId === rest[0] ? { ...guest, partnerId: null } : guest);
      this.pruneAssignments();
      return { success: true };
    }
    throw new DemoHttpError(404, `Route invités inconnue : ${method} ${rest.join('/')}`);
  }

  /** Moves a person's rooms, tables, stays and presences to another person id (couples formed or split). */
  private movePerson(from: string, to: string): void {
    const move = (id: string) => id === from ? to : id;
    this.nightAssignments = this.nightAssignments.map(item => ({ ...item, guestId: move(item.guestId) }));
    this.data.houses = this.data.houses.map(house => ({ ...house, rooms: house.rooms.map(room => ({ ...room, guestIds: room.guestIds.map(move) })) }));
    this.data.tables = this.data.tables.map(table => ({ ...table, assignments: table.assignments.map(item => ({ ...item, guestId: move(item.guestId) })) }));
    this.data.civil.stays = this.data.civil.stays.map(stay => ({ ...stay, personId: move(stay.personId) }));
    if (this.housingStays[from]) { this.housingStays[to] = this.housingStays[from]; delete this.housingStays[from]; }
    if (this.data.presences[from]) { this.data.presences[to] = this.data.presences[from]; delete this.data.presences[from]; }
  }

  /** Drops room seats, table seats and presence rows pointing at people who no longer exist. */
  private pruneAssignments(): void {
    const valid = new Set(allGuestPeople(this.data.guests).map(person => person.id));
    const active = new Set(allGuestPeople(this.data.guests).filter(person => person.rsvp !== 'declined').map(person => person.id));
    this.nightAssignments = this.nightAssignments.filter(item => active.has(item.guestId));
    for (const id of Object.keys(this.housingStays)) if (!valid.has(id)) delete this.housingStays[id];
    const civilIds = new Set(this.data.guests.flatMap(civilPeople).map(person => person.id));
    this.data.civil.stays = this.data.civil.stays.filter(stay => civilIds.has(stay.personId));
    this.data.houses = this.data.houses.map(house => ({
      ...house,
      rooms: house.rooms.map(room => ({ ...room, guestIds: room.guestIds.filter(id => active.has(id)) })),
    }));
    this.data.tables = this.data.tables.map(table => ({
      ...table,
      assignments: table.assignments.filter(assignment => active.has(assignment.guestId)),
    }));
    for (const personId of Object.keys(this.data.presences)) {
      if (!valid.has(personId)) delete this.data.presences[personId];
    }
  }

  // ── Housing ───────────────────────────────────────────────────────
  private housingNights(from: string, until: string): string[] {
    const start = this.data.eventConfig.dailyStart;
    const end = shiftDays(this.data.eventConfig.weddingDate, 2);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(until) || !Number.isFinite(Date.parse(from)) || !Number.isFinite(Date.parse(until)) || from < start || until > end || until <= from) throw new DemoHttpError(400, 'Dates du séjour invalides.');
    const nights: string[] = [];
    for (let night = from; night < until; night = shiftDays(night, 1)) nights.push(night);
    return nights;
  }

  private housingCalendar(): HousingCalendar {
    const roomIds = new Set(this.data.houses.flatMap(house => house.rooms.map(room => room.id)));
    this.nightAssignments = this.nightAssignments.filter(item => roomIds.has(item.roomId));
    const weddingDate = this.data.eventConfig.weddingDate;
    const startDate = this.data.eventConfig.dailyStart;
    const endDate = shiftDays(weddingDate, 2);
    return { weddingDate, startDate, endDate, nights: this.housingNights(startDate, endDate), houses: this.data.houses,
      assignments: [...this.nightAssignments],
      people: allGuestPeople(this.data.guests).map(person => {
        const stay = this.housingStays[person.id];
        const presence = this.data.presences[person.id];
        return { ...person, needsHousing: person.needsHousing || Boolean(stay), arrivalDate: stay?.arrivalDate ?? presence?.arrivalAt?.slice(0, 10) ?? null,
          departureDate: stay?.departureDate ?? presence?.departureAt?.slice(0, 10) ?? null };
      }),
    };
  }

  private housing(method: string, rest: string[], body: unknown): unknown {
    if (method === 'GET' && rest.length === 0) return this.data.houses;
    if (method === 'GET' && rest[0] === 'people') return allGuestPeople(this.data.guests);
    if (method === 'GET' && rest[0] === 'calendar') return this.housingCalendar();
    if (method === 'PUT' && rest[0] === 'people' && rest[2] === 'stay') {
      const { arrivalDate, departureDate } = body as { arrivalDate: string; departureDate: string };
      this.find(allGuestPeople(this.data.guests), rest[1], 'Personne introuvable.');
      const nights = this.housingNights(arrivalDate, departureDate);
      if (this.nightAssignments.some(item => item.guestId === rest[1] && !nights.includes(item.night))) throw new DemoHttpError(409, 'Retirez les réservations en dehors de ces dates avant de raccourcir le séjour.');
      this.housingStays[rest[1]] = { arrivalDate, departureDate };
      return { success: true };
    }

    if (rest[0] === 'houses') {
      if (method === 'POST' && rest.length === 1) {
        const { name, ...details } = body as House;
        this.data.houses = [...this.data.houses, { status: 'booked', payments: [], ...details, id: newId(), name, rooms: [] }];
        return this.data.houses;
      }
      if (method === 'PATCH' && rest.length === 2) {
        const patch = body as Partial<House>;
        const house = this.find(this.data.houses, rest[1], 'Logement introuvable.');
        const arrival = patch.arrivalDate !== undefined ? patch.arrivalDate : house.arrivalDate;
        const departure = patch.departureDate !== undefined ? patch.departureDate : house.departureDate;
        if (arrival && departure && departure <= arrival) throw new DemoHttpError(400, 'Le départ doit être après l’arrivée.');
        const payments = patch.payments?.map(payment => ({ ...payment, id: payment.id || newId() }));
        this.data.houses = this.data.houses.map(item => item.id === rest[1]
          ? { ...item, ...patch, ...(payments ? { payments } : {}), id: item.id, rooms: item.rooms }
          : item);
        return this.data.houses;
      }
      if (method === 'DELETE' && rest.length === 2) {
        const removedHouse = this.data.houses.find(house => house.id === rest[1]);
        const removedRoomIds = new Set((removedHouse?.rooms ?? []).map(room => room.id));
        this.data.houses = this.data.houses.filter(house => house.id !== rest[1]);
        this.nightAssignments = this.nightAssignments.filter(item => !removedRoomIds.has(item.roomId));
        return this.data.houses;
      }
      if (method === 'POST' && rest.length === 3 && rest[2] === 'rooms') {
        const room = body as Omit<Room, 'id' | 'guestIds'>;
        this.find(this.data.houses, rest[1], 'Logement introuvable.');
        this.data.houses = this.data.houses.map(house => house.id === rest[1]
          ? { ...house, rooms: [...house.rooms, { ...room, id: newId(), guestIds: [] }] }
          : house);
        return this.data.houses;
      }
    }

    if (rest[0] === 'rooms' && rest.length === 2) {
      if (method === 'PATCH') {
        const patch = body as Partial<Room>;
        const existing = this.find(this.data.houses.flatMap(house => house.rooms), rest[1], 'Chambre introuvable.');
        const beds = patch.beds ?? existing.beds;
        const bedType = patch.bedType ?? existing.bedType;
        if (!Number.isInteger(beds) || beds < 1 || beds > 8 || !['single', 'double'].includes(bedType)) throw new DemoHttpError(400, 'Indiquez entre 1 et 8 lits, simples ou doubles.');
        for (const night of this.housingCalendar().nights) {
          if (this.nightAssignments.filter(item => item.roomId === existing.id && item.night === night).length > beds * (bedType === 'double' ? 2 : 1)) throw new DemoHttpError(409, `Déplacez des occupants de la nuit du ${night} avant de réduire la capacité.`);
        }
        this.data.houses = this.data.houses.map(house => ({
          ...house,
          rooms: house.rooms.map(room => room.id === rest[1]
            ? { ...room, ...patch, id: room.id, guestIds: room.guestIds }
            : room),
        }));
        return this.data.houses;
      }
      if (method === 'DELETE') {
        this.data.houses = this.data.houses.map(house => ({
          ...house,
          rooms: house.rooms.filter(room => room.id !== rest[1]),
        }));
        this.nightAssignments = this.nightAssignments.filter(item => item.roomId !== rest[1]);
        return this.data.houses;
      }
    }

    if (rest[0] === 'assignments' && rest.length === 2) {
      const guestId = rest[1];
      const payload = body as { roomId: string | null; from?: string; until?: string } | null;
      const from = payload?.from ?? this.data.eventConfig.weddingDate;
      const nights = this.housingNights(from, payload?.until ?? shiftDays(from, 1));
      const roomId = method === 'DELETE' ? null : payload?.roomId;
      const cleared = this.nightAssignments.filter(item => item.guestId !== guestId || !nights.includes(item.night));
      if (roomId) {
        const person = this.find(allGuestPeople(this.data.guests), guestId, 'Personne introuvable.');
        if (person.rsvp === 'declined') throw new DemoHttpError(409, 'Cette personne a décliné l’invitation.');
        const stay = this.housingStays[guestId];
        if (stay && nights.some(night => night < stay.arrivalDate || night >= stay.departureDate)) throw new DemoHttpError(409, 'Ces nuits sont en dehors du séjour.');
        const destination = this.find(this.data.houses.flatMap(house => house.rooms), roomId, 'Chambre introuvable.');
        const lodging = this.data.houses.find(house => house.rooms.some(room => room.id === roomId));
        if (lodging?.status === 'option') throw new DemoHttpError(409, 'Ce logement n’est pas encore réservé : passez-le en « Loué » ou « À nous » pour y placer des invités.');
        if (lodging?.arrivalDate && lodging.departureDate && nights.some(night => night < lodging.arrivalDate! || night >= lodging.departureDate!)) {
          throw new DemoHttpError(409, `Ce logement n’est réservé que du ${lodging.arrivalDate} au ${lodging.departureDate} (jour du départ exclu).`);
        }
        for (const night of nights) {
          if (cleared.filter(item => item.roomId === roomId && item.night === night).length >= destination.beds * (destination.bedType === 'double' ? 2 : 1)) throw new DemoHttpError(409, `Cette chambre est complète la nuit du ${night}. Aucune nuit n’a été modifiée.`);
        }
        cleared.push(...nights.map(night => ({ guestId, roomId, night })));
      }
      this.nightAssignments = cleared;
      this.data.houses = this.data.houses.map(house => ({ ...house, rooms: house.rooms.map(room => ({ ...room,
        guestIds: cleared.filter(item => item.roomId === room.id && item.night === this.data.eventConfig.weddingDate).map(item => item.guestId),
      })) }));
      return this.data.houses;
    }

    throw new DemoHttpError(404, `Route hébergement inconnue : ${method} ${rest.join('/')}`);
  }

  // ── Civil wedding ─────────────────────────────────────────────────
  private civilState(): CivilState {
    return { ...structuredClone(this.data.civil), people: this.data.guests.flatMap(civilPeople) };
  }

  private civilRoomValues(input: Partial<CivilRoom>): Omit<CivilRoom, 'id' | 'photos'> {
    const building = `${input.building ?? ''}`.trim();
    const name = `${input.name ?? ''}`.trim();
    const beds = Number(input.beds);
    if (!building || !name) throw new DemoHttpError(400, 'Le bâtiment et le nom de la chambre sont obligatoires.');
    if (!Number.isInteger(beds) || beds < 1 || beds > 8 || !['single', 'double'].includes(input.bedType ?? '')) throw new DemoHttpError(400, 'Indiquez entre 1 et 8 lits, simples ou doubles.');
    const ambiance = input.ambiance ?? '';
    if (!['', 'calme', 'bruyante', 'passage'].includes(ambiance)) throw new DemoHttpError(400, 'Ambiance invalide.');
    return {
      building, name, floor: `${input.floor ?? ''}`.trim(), bedType: input.bedType!, beds, bedding: `${input.bedding ?? ''}`.trim(),
      ambiance: ambiance as CivilAmbiance,
    };
  }

  /** Same rules as the server; "sending" only stamps the entries, no e-mail leaves the browser. */
  private civilInvitations(method: string, rest: string[]): CivilInvitationsSummary {
    const usable = (email?: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email?.trim() ?? '');
    const invited = this.data.guests.filter(guest => guest.invitedCivil && guest.category !== 'maries');
    const hasEmail = (guest: Guest) =>
      usable(guest.email) || usable(this.data.guests.find(other => other.id === guest.partnerId)?.email);
    const summary = (): CivilInvitationsSummary => ({
      total: invited.length,
      sent: invited.filter(guest => guest.civilInvitationSentAt).length,
      missingEmails: invited.filter(guest => !hasEmail(guest))
        .map(guest => ({ guestId: guest.id, name: `${guest.firstName} ${guest.lastName}`.trim() })),
    });
    if (method === 'GET' && rest.length === 1) return summary();
    if (method === 'POST' && rest[1] === 'send') {
      const missing = summary().missingEmails.length;
      if (missing) throw new DemoHttpError(400, `Il manque encore ${missing} adresse${missing > 1 ? 's' : ''} e-mail.`);
      const now = new Date().toISOString();
      for (const guest of invited.filter(item => !item.civilInvitationSentAt)) {
        guest.inviteToken ??= this.issueInviteToken();
        guest.civilInvitationSentAt = now;
      }
      return summary();
    }
    throw new DemoHttpError(404, `Route inconnue : ${method} civil/${rest.join('/')}`);
  }

  private civil(method: string, rest: string[], body: unknown): CivilState {
    const civil = this.data.civil;
    const capacity = (room: Pick<CivilRoom, 'beds' | 'bedType'>) => room.beds * (room.bedType === 'double' ? 2 : 1);
    const occupants = (roomId: string) => civil.stays.filter(stay => stay.roomId === roomId).length;
    if (method === 'GET' && rest.length === 0) return this.civilState();
    if (method === 'PATCH' && rest[0] === 'venue') {
      const patch = body as Partial<CivilState['venue']>;
      const name = `${patch.name ?? civil.venue.name}`.trim();
      if (!name) throw new DemoHttpError(400, 'Nom du lieu : champ obligatoire.');
      const startsOn = `${patch.startsOn ?? civil.venue.startsOn}`;
      const endsOn = `${patch.endsOn ?? civil.venue.endsOn}`;
      if (startsOn && endsOn && endsOn < startsOn) throw new DemoHttpError(400, 'La fin du séjour doit être le jour du début ou après.');
      civil.venue = {
        name, address: `${patch.address ?? civil.venue.address}`.trim(), notes: `${patch.notes ?? civil.venue.notes}`.trim(), startsOn, endsOn,
        townHall: `${patch.townHall ?? civil.venue.townHall}`.trim(),
        ceremonyTime: `${patch.ceremonyTime ?? civil.venue.ceremonyTime}`,
        cocktailTime: `${patch.cocktailTime ?? civil.venue.cocktailTime}`,
        rsvpDeadline: `${patch.rsvpDeadline ?? civil.venue.rsvpDeadline}`,
      };
      return this.civilState();
    }
    if (rest[0] === 'rooms') {
      if (method === 'POST' && rest.length === 1) {
        civil.rooms = [...civil.rooms, { id: newId(), ...this.civilRoomValues(body as Partial<CivilRoom>), photos: [] }];
        return this.civilState();
      }
      const room = this.find(civil.rooms, rest[1], 'Chambre introuvable.');
      // Photos stay in memory as data URLs: <img> requests do not go through the HTTP interceptor.
      if (rest[2] === 'photos') {
        if (method === 'POST' && rest.length === 3) {
          const data = (body as { data?: unknown } | null)?.data;
          if (typeof data !== 'string' || !data) throw new DemoHttpError(400, 'Photo invalide.');
          if (room.photos.length >= MAX_ROOM_PHOTOS) throw new DemoHttpError(409, `${MAX_ROOM_PHOTOS} photos au maximum par chambre.`);
          room.photos = [...room.photos, { id: newId(), url: `data:image/jpeg;base64,${data}` }];
          return this.civilState();
        }
        if (method === 'DELETE' && rest.length === 4) {
          this.find(room.photos, rest[3], 'Photo introuvable.');
          room.photos = room.photos.filter(photo => photo.id !== rest[3]);
          return this.civilState();
        }
      }
      if (method === 'PATCH') {
        const values = this.civilRoomValues({ ...room, ...(body as Partial<CivilRoom>) });
        if (occupants(room.id) > capacity(values)) throw new DemoHttpError(409, 'Déplacez des occupants avant de réduire la capacité.');
        civil.rooms = civil.rooms.map(item => item.id === room.id ? { id: room.id, ...values, photos: room.photos } : item);
        return this.civilState();
      }
      if (method === 'DELETE') {
        civil.rooms = civil.rooms.filter(item => item.id !== room.id);
        civil.stays = civil.stays.map(stay => stay.roomId === room.id ? { ...stay, roomId: null } : stay);
        return this.civilState();
      }
    }
    if (method === 'PUT' && rest[0] === 'stays' && rest.length === 2) {
      const personId = rest[1];
      this.find(this.data.guests.flatMap(civilPeople), personId, 'Personne introuvable.');
      const patch = (body ?? {}) as Partial<CivilStay>;
      const stay: CivilStay = { ...(civil.stays.find(item => item.personId === personId) ?? { personId, roomId: null, arrivalAt: null, departureAt: null, offsite: false }) };
      const time = (value: unknown): string | null => {
        if (value === null || value === '') return null;
        if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) throw new DemoHttpError(400, 'Date et heure invalides.');
        return value;
      };
      if ('arrivalAt' in patch) stay.arrivalAt = time(patch.arrivalAt);
      if ('departureAt' in patch) stay.departureAt = time(patch.departureAt);
      if (stay.arrivalAt && stay.departureAt && stay.departureAt <= stay.arrivalAt) throw new DemoHttpError(400, 'Le départ doit être après l’arrivée.');
      if ('offsite' in patch) {
        stay.offsite = patch.offsite === true;
        if (stay.offsite) stay.roomId = null;
      }
      if ('roomId' in patch) {
        if (patch.roomId && patch.offsite === true) throw new DemoHttpError(400, 'Une personne qui ne dort pas sur place n’a pas de chambre.');
        if (patch.roomId && patch.roomId !== stay.roomId) {
          const room = this.find(civil.rooms, patch.roomId, 'Chambre introuvable.');
          if (occupants(room.id) >= capacity(room)) throw new DemoHttpError(409, 'Cette chambre est complète.');
        }
        stay.roomId = patch.roomId ?? null;
        if (stay.roomId) stay.offsite = false;
      }
      const others = civil.stays.filter(item => item.personId !== personId);
      civil.stays = stay.roomId || stay.arrivalAt || stay.departureAt || stay.offsite ? [...others, stay] : others;
      return this.civilState();
    }
    throw new DemoHttpError(404, `Route mariage civil inconnue : ${method} ${rest.join('/')}`);
  }

  // ── Seating ───────────────────────────────────────────────────────
  private seating(method: string, rest: string[], body: unknown): unknown {
    if (method === 'GET' && rest.length === 0) return this.data.tables;
    if (method === 'GET' && rest.length === 1 && rest[0] === 'people') return allGuestPeople(this.data.guests);

    if (rest[0] === 'tables') {
      if (method === 'POST' && rest.length === 1) {
        const table = body as Omit<Table, 'id' | 'rotation' | 'assignments'>;
        this.data.tables = [...this.data.tables, { rotation: 0, assignments: [], ...table, id: newId() }];
        return this.data.tables;
      }
      if (method === 'PATCH' && rest.length === 2) {
        const patch = body as Partial<Table>;
        const current = this.find(this.data.tables, rest[1], 'Table introuvable.');
        if (patch.seats !== undefined && patch.seats < current.assignments.length) {
          const seated = current.assignments.length;
          throw new DemoHttpError(409, `${seated} invités sont assis à cette table. Déplacez-en ${seated - patch.seats} avant de réduire le nombre de places.`);
        }
        this.data.tables = this.data.tables.map(table => table.id === rest[1]
          ? { ...table, ...patch, id: table.id, assignments: this.fitAssignments(table, patch.seats) }
          : table);
        return this.data.tables;
      }
      if (method === 'DELETE' && rest.length === 2) {
        this.data.tables = this.data.tables.filter(table => table.id !== rest[1]);
        return this.data.tables;
      }
    }

    if (rest[0] === 'assignments' && rest.length === 2) {
      const guestId = rest[1];
      if (method === 'DELETE') {
        this.data.tables = this.data.tables.map(table => ({
          ...table,
          assignments: table.assignments.filter(assignment => assignment.guestId !== guestId),
        }));
        return this.data.tables;
      }
      if (method === 'PUT') {
        const { tableId, seat } = body as { tableId: string; seat: number | null };
        this.assignSeat(guestId, tableId, seat);
        return this.data.tables;
      }
    }

    throw new DemoHttpError(404, `Route plan de table inconnue : ${method} ${rest.join('/')}`);
  }

  private fitAssignments(table: Table, seats: number | undefined): Table['assignments'] {
    if (seats === undefined || seats >= table.seats) return table.assignments;
    const kept = table.assignments.filter(assignment => assignment.seat >= 0 && assignment.seat < seats);
    const taken = new Set(kept.map(assignment => assignment.seat));
    const next = [...kept];
    for (const assignment of table.assignments) {
      if (assignment.seat >= 0 && assignment.seat < seats) continue;
      let free: number | null = null;
      for (let seat = 0; seat < seats; seat += 1) {
        if (!taken.has(seat)) {
          free = seat;
          break;
        }
      }
      if (free !== null) {
        taken.add(free);
        next.push({ ...assignment, seat: free });
      }
    }
    return next;
  }

  /** Mirrors the server: take the seat, and either swap with the occupant or bump them to a free one. */
  private assignSeat(guestId: string, tableId: string, seat: number | null): void {
    const target = this.find(this.data.tables, tableId, 'Table introuvable.');
    let previous: { tableId: string; seat: number } | null = null;
    for (const table of this.data.tables) {
      const found = table.assignments.find(assignment => assignment.guestId === guestId);
      if (found) previous = { tableId: table.id, seat: found.seat };
    }

    const tables = this.data.tables.map(table => ({
      ...table,
      assignments: table.assignments.filter(assignment => assignment.guestId !== guestId),
    }));
    const destination = tables.find(table => table.id === target.id)!;
    const taken = new Set(destination.assignments.map(assignment => assignment.seat));
    const firstFree = (excluded: number | null = null): number | null => {
      for (let index = 0; index < destination.seats; index += 1) {
        if (index !== excluded && !taken.has(index)) return index;
      }
      return null;
    };

    const wanted = seat !== null && seat >= 0 && seat < destination.seats ? seat : firstFree();
    if (wanted === null) throw new DemoHttpError(400, 'Cette table est complète.');

    const occupant = destination.assignments.find(assignment => assignment.seat === wanted);
    if (occupant) {
      if (previous) {
        const origin = tables.find(table => table.id === previous!.tableId)!;
        origin.assignments = [
          ...origin.assignments.filter(assignment => assignment.guestId !== occupant.guestId),
          { guestId: occupant.guestId, seat: previous.seat },
        ];
        if (previous.tableId !== destination.id) {
          destination.assignments = destination.assignments.filter(a => a.guestId !== occupant.guestId);
        }
      } else {
        taken.delete(wanted);
        const fallback = firstFree(wanted);
        if (fallback === null) throw new DemoHttpError(400, 'Cette table est complète.');
        destination.assignments = destination.assignments.map(assignment =>
          assignment.guestId === occupant.guestId ? { ...assignment, seat: fallback } : assignment);
      }
    }

    destination.assignments = [
      ...destination.assignments.filter(a => a.guestId !== guestId && a.seat !== wanted),
      { guestId, seat: wanted },
    ];
    this.data.tables = tables;
  }

  // ── Budget ────────────────────────────────────────────────────────
  private budgetRoutes(method: string, rest: string[], body: unknown): Budget | BudgetSharing {
    if (method === 'GET' && rest.length === 0) return this.data.budget;
    if (rest[0] === 'sharing') return this.budgetSharingRoutes(method, rest.slice(1), body);
    const categories = this.data.budget.categories;

    if (rest[0] === 'categories') {
      if (method === 'POST' && rest.length === 1) {
        const { name, estimated } = body as { name: string; estimated: number };
        return this.setBudget([...categories, { id: newId(), name, estimated, items: [] }]);
      }
      if (method === 'PATCH' && rest.length === 2) {
        const patch = body as Partial<BudgetCategory>;
        return this.setBudget(categories.map(category => category.id === rest[1]
          ? { ...category, ...patch, id: category.id, items: category.items }
          : category));
      }
      if (method === 'DELETE' && rest.length === 2) {
        return this.setBudget(categories.filter(category => category.id !== rest[1]));
      }
      if (method === 'POST' && rest.length === 3 && rest[2] === 'items') {
        const item = body as Omit<BudgetItem, 'id'>;
        this.find(categories, rest[1], 'Catégorie introuvable.');
        return this.setBudget(categories.map(category => category.id === rest[1]
          ? { ...category, items: [...category.items, { ...item, id: newId() }] }
          : category));
      }
    }

    if (rest[0] === 'items' && rest.length === 2) {
      if (method === 'PATCH') {
        const patch = body as Partial<BudgetItem>;
        return this.setBudget(categories.map(category => ({
          ...category,
          items: category.items.map(item => item.id === rest[1] ? { ...item, ...patch, id: item.id } : item),
        })));
      }
      if (method === 'DELETE') {
        this.data.budgetSharing = {
          ...this.data.budgetSharing,
          payments: this.data.budgetSharing.payments.filter(payment => payment.itemId !== rest[1]),
        };
        return this.setBudget(categories.map(category => ({
          ...category,
          items: category.items.filter(item => item.id !== rest[1]),
        })));
      }
    }

    throw new DemoHttpError(404, `Route budget inconnue : ${method} ${rest.join('/')}`);
  }

  private budgetSharingRoutes(method: string, rest: string[], body: unknown): BudgetSharing {
    const sharing = this.data.budgetSharing;
    if (method === 'GET' && rest.length === 0) return sharing;
    if (method === 'PATCH' && rest[0] === 'settings') {
      this.data.budgetSharing = { ...sharing, ...(body as Partial<Pick<BudgetSharing, 'coupleShare' | 'targetBudget'>>) };
      return this.data.budgetSharing;
    }
    if (rest[0] === 'payments') {
      if (method === 'POST' && rest.length === 1) {
        const payment = { ...(body as Omit<BudgetPayment, 'id'>), id: newId() };
        this.data.budgetSharing = { ...sharing, payments: [payment, ...sharing.payments] };
        return this.data.budgetSharing;
      }
      if (method === 'DELETE' && rest.length === 2) {
        this.data.budgetSharing = { ...sharing, payments: sharing.payments.filter(payment => payment.id !== rest[1]) };
        return this.data.budgetSharing;
      }
    }
    throw new DemoHttpError(404, `Route budget inconnue : ${method} sharing/${rest.join('/')}`);
  }

  private setBudget(categories: BudgetCategory[]): Budget {
    this.data.budget = { categories };
    return this.data.budget;
  }

  // ── Todos ─────────────────────────────────────────────────────────
  private todosRoutes(method: string, rest: string[], body: unknown): TodoGroup[] {
    if (method === 'GET' && rest.length === 0) return this.data.todos;

    if (rest[0] === 'groups') {
      if (method === 'POST' && rest.length === 1) {
        const { title } = body as { title: string };
        this.data.todos = [...this.data.todos, { id: newId(), title, tasks: [] }];
        return this.data.todos;
      }
      if (method === 'PATCH' && rest.length === 2) {
        const patch = body as Partial<TodoGroup>;
        this.data.todos = this.data.todos.map(group => group.id === rest[1]
          ? { ...group, ...patch, id: group.id, tasks: group.tasks }
          : group);
        return this.data.todos;
      }
      if (method === 'DELETE' && rest.length === 2) {
        this.data.todos = this.data.todos.filter(group => group.id !== rest[1]);
        return this.data.todos;
      }
      if (method === 'POST' && rest.length === 3 && rest[2] === 'tasks') {
        const task = body as Omit<Task, 'id'>;
        this.find(this.data.todos, rest[1], 'Groupe introuvable.');
        this.data.todos = this.data.todos.map(group => group.id === rest[1]
          ? { ...group, tasks: [...group.tasks, { ...task, id: newId() }] }
          : group);
        return this.data.todos;
      }
    }

    if (rest[0] === 'tasks' && rest.length === 2) {
      if (method === 'PATCH') {
        const patch = body as Partial<Task>;
        this.data.todos = this.data.todos.map(group => ({
          ...group,
          tasks: group.tasks.map(task => task.id === rest[1] ? { ...task, ...patch, id: task.id } : task),
        }));
        return this.data.todos;
      }
      if (method === 'DELETE') {
        this.data.todos = this.data.todos.map(group => ({
          ...group,
          tasks: group.tasks.filter(task => task.id !== rest[1]),
        }));
        return this.data.todos;
      }
    }

    throw new DemoHttpError(404, `Route à-faire inconnue : ${method} ${rest.join('/')}`);
  }

  // ── Vendors ───────────────────────────────────────────────────────
  private vendorsRoutes(method: string, rest: string[], body: unknown): Vendor[] {
    if (method === 'GET' && rest.length === 0) return this.data.vendors;
    if (method === 'POST' && rest.length === 0) {
      this.data.vendors = [...this.data.vendors, { ...(body as Vendor), id: newId() }];
      return this.data.vendors;
    }
    if (method === 'PATCH' && rest.length === 1) {
      const patch = body as Partial<Vendor>;
      this.data.vendors = this.data.vendors.map(vendor => vendor.id === rest[0]
        ? { ...vendor, ...patch, id: vendor.id }
        : vendor);
      return this.data.vendors;
    }
    if (method === 'DELETE' && rest.length === 1) {
      this.data.vendors = this.data.vendors.filter(vendor => vendor.id !== rest[0]);
      return this.data.vendors;
    }
    throw new DemoHttpError(404, `Route prestataires inconnue : ${method} ${rest.join('/')}`);
  }

  // ── Dashboard ─────────────────────────────────────────────────────
  private dashboard(): DashboardSummary {
    const partySize = (guest: Guest): number =>
      1 + (guest.hasPlusOne ? 1 : 0) + guest.kids.filter(kid => kid.name.trim()).length;
    const people = allGuestPeople(this.data.guests);
    const countBy = (rsvp: Guest['rsvp']): number => people.filter(person => person.rsvp === rsvp).length;
    const confirmedIds = new Set(people.filter(person => person.rsvp === 'confirmed').map(person => person.id));

    const rooms = this.data.houses.flatMap(house => house.rooms);
    const spentOf = (category: BudgetCategory): number =>
      category.items.reduce((total, item) => total + item.amount, 0);
    const tasks = this.data.todos.flatMap(group => group.tasks);
    const committed = this.data.vendors
      .filter(vendor => vendor.status !== 'ecarte')
      .reduce((total, vendor) => total + (vendor.priceFinal || vendor.priceEstimate), 0);
    const weddingDate = new Date(`${this.data.eventConfig.weddingDate}T00:00:00`);
    const todayStart = new Date(`${localDate(new Date())}T00:00:00`);

    return {
      guests: {
        total: this.data.guests.reduce((total, guest) => total + partySize(guest), 0),
        confirmed: countBy('confirmed'),
        pending: countBy('pending'),
        declined: countBy('declined'),
      },
      housing: {
        occupiedBeds: rooms.reduce((total, room) => total + room.guestIds.length, 0),
        totalBeds: rooms.reduce((total, room) => total + room.beds * (room.bedType === 'double' ? 2 : 1), 0),
      },
      seating: {
        seated: this.data.tables.reduce((total, table) => total + table.assignments.length, 0),
        seatedConfirmed: this.data.tables.reduce(
          (total, table) => total + table.assignments.filter(assignment => confirmedIds.has(assignment.guestId)).length,
          0,
        ),
        totalSeats: this.data.tables.reduce((total, table) => total + table.seats, 0),
      },
      budget: {
        totalEstimated: this.data.budget.categories.reduce((total, category) => total + category.estimated, 0),
        totalSpent: this.data.budget.categories.reduce((total, category) => total + spentOf(category), 0),
        categories: this.data.budget.categories.map(category => ({
          id: category.id, name: category.name, estimated: category.estimated, spent: spentOf(category),
        })),
      },
      todos: { total: tasks.length, done: tasks.filter(task => task.done).length },
      vendors: {
        count: this.data.vendors.length,
        reserved: this.data.vendors.filter(vendor =>
          ['reserve', 'acompte-paye', 'solde-paye'].includes(vendor.status)).length,
        totalCommitted: committed,
      },
      daysRemaining: Math.max(0, Math.round((weddingDate.getTime() - todayStart.getTime()) / 86400000)),
      finalWeeks: this.buildHub().summary,
    };
  }

  // ── Final weeks ───────────────────────────────────────────────────
  private finalWeeks(method: string, rest: string[], body: unknown): unknown {
    if (method === 'GET' && rest.length === 0) return this.buildHub();

    if (rest[0] === 'people' && rest.length === 2 && method === 'PUT') {
      const input = body as Partial<DemoPresence>;
      const current = this.data.presences[rest[1]] ?? { arrivalAt: null, departureAt: null, mealSelections: {} };
      this.data.presences[rest[1]] = {
        arrivalAt: 'arrivalAt' in input ? input.arrivalAt ?? null : current.arrivalAt,
        departureAt: 'departureAt' in input ? input.departureAt ?? null : current.departureAt,
        mealSelections: input.mealSelections ?? current.mealSelections,
      };
      return { success: true };
    }

    if (rest[0] === 'meals' && rest.length === 3 && method === 'PUT') {
      const [, date, kind] = rest;
      const input = body as { menu?: string; notes?: string; cookIds?: string[] };
      const existing = this.data.meals.find(meal => meal.date === date && meal.kind === kind);
      if (existing) {
        if (typeof input.menu === 'string') existing.menu = input.menu;
        if (typeof input.notes === 'string') existing.notes = input.notes;
        if (input.cookIds) existing.cookIds = [...input.cookIds];
      } else {
        this.data.meals = [...this.data.meals, {
          id: newId(), date, kind: kind as MealKind,
          menu: input.menu ?? '', notes: input.notes ?? '', cookIds: input.cookIds ?? [], headcount: 0,
        }];
      }
      return { success: true };
    }

    if (rest[0] === 'tasks') {
      if (method === 'POST' && rest.length === 1) {
        this.createFinalTasks(body as TaskPayload);
        return { success: true };
      }
      if (method === 'PATCH' && rest.length === 2) {
        const payload = body as TaskPayload;
        this.data.finalTasks = this.data.finalTasks.map(task => task.id === rest[1]
          ? {
            ...task,
            ...(payload.title !== undefined ? { title: payload.title } : {}),
            ...(payload.notes !== undefined ? { notes: payload.notes } : {}),
            ...(payload.category !== undefined ? { category: payload.category } : {}),
            ...(payload.scheduledAt !== undefined ? { scheduledAt: new Date(payload.scheduledAt).toISOString() } : {}),
            ...(payload.endsAt !== undefined ? { endsAt: payload.endsAt ? new Date(payload.endsAt).toISOString() : null } : {}),
            ...(payload.status !== undefined ? { status: payload.status } : {}),
            ...(payload.assigneeIds !== undefined ? { assigneeIds: [...payload.assigneeIds] } : {}),
          }
          : task);
        return { success: true };
      }
      if (method === 'DELETE' && rest.length === 2) {
        this.data.finalTasks = this.data.finalTasks.filter(task => task.id !== rest[1]);
        return { success: true };
      }
    }

    throw new DemoHttpError(404, `Route dernières semaines inconnue : ${method} ${rest.join('/')}`);
  }

  /** Expands the recurrence options the task form offers into one task per matching day. */
  private createFinalTasks(payload: TaskPayload): void {
    const baseStart = new Date(payload.scheduledAt ?? Date.now());
    if (Number.isNaN(baseStart.getTime())) {
      throw new DemoHttpError(400, 'Date de début invalide.');
    }
    const baseEnd = payload.endsAt ? new Date(payload.endsAt) : null;
    if (baseEnd && Number.isNaN(baseEnd.getTime())) {
      throw new DemoHttpError(400, 'Date de fin invalide.');
    }
    const duration = baseEnd
      ? baseEnd.getTime() - baseStart.getTime()
      : DEFAULT_TASK_DURATION;
    if (duration <= 0) {
      throw new DemoHttpError(400, "L'heure de fin doit être postérieure à l'heure de début.");
    }

    const startDate = localDate(baseStart);
    const recurrence = payload.recurrence ?? { type: 'none' as const };
    let dates: string[];
    if (recurrence.type === 'none') {
      dates = [startDate];
    } else {
      if (recurrence.untilDate && !/^\d{4}-\d{2}-\d{2}$/.test(recurrence.untilDate)) {
        throw new DemoHttpError(400, 'Date de fin de répétition invalide.');
      }
      const until = recurrence.untilDate || startDate;
      if (until < startDate) {
        throw new DemoHttpError(400, 'La fin de répétition précède la première occurrence.');
      }
      const weekdays = recurrence.weekdays ?? [];
      dates = [];
      for (let cursor = startDate; cursor <= until; cursor = shiftDays(cursor, 1)) {
        const weekday = new Date(`${cursor}T12:00:00`).getDay();
        const matches = recurrence.type === 'daily'
          || (recurrence.type === 'weekdays' && weekdays.includes(weekday));
        if (cursor === startDate || matches) dates.push(cursor);
      }
    }

    const groupId = dates.length > 1 ? newId() : null;
    const hours = baseStart.getHours();
    const minutes = baseStart.getMinutes();
    const seconds = baseStart.getSeconds();
    const ms = baseStart.getMilliseconds();
    const created = dates.map(date => {
      const [year, month, day] = date.split('-').map(Number);
      const start = new Date(year, month - 1, day, hours, minutes, seconds, ms);
      return {
        id: newId(),
        title: payload.title ?? 'Nouvelle tâche',
        notes: payload.notes ?? '',
        category: payload.category ?? 'other',
        scheduledAt: start.toISOString(),
        endsAt: new Date(start.getTime() + duration).toISOString(),
        status: payload.status ?? 'todo',
        recurrenceGroupId: groupId,
        assigneeIds: [...(payload.assigneeIds ?? [])],
      } satisfies FinalWeeksTask;
    });
    this.data.finalTasks = [...this.data.finalTasks, ...created];
  }

  private buildHub(): FinalWeeksHub {
    const config = this.data.eventConfig;
    const now = new Date();
    const today = localDate(now);
    const people = this.buildPeople();
    const meals = this.data.meals.map(meal => ({
      ...meal,
      headcount: this.mealHeadcount(people, meal.date, meal.kind),
    }));
    const active = this.data.finalTasks.filter(task => task.status !== 'done' && task.status !== 'cancelled');
    const declinedIds = new Set(
      allGuestPeople(this.data.guests).filter(person => person.rsvp === 'declined').map(person => person.id),
    );

    return {
      config: {
        weddingDate: config.weddingDate,
        weddingPlace: config.weddingPlace,
        preparationStart: config.preparationStart,
        dailyStart: config.dailyStart,
        today,
        phase: this.phase(today, config),
      },
      summary: {
        currentlyPresent: people.filter(person => !declinedIds.has(person.id) && this.presentAt(person, now)).length,
        todayMeals: Object.fromEntries(
          MEAL_KINDS.map(kind => [kind, this.mealHeadcount(people, today, kind)]),
        ) as Record<MealKind, number>,
        unfinished: active.length,
        unassigned: active.filter(task => task.assigneeIds.length === 0).length,
        overdue: active.filter(task => task.scheduledAt.slice(0, 10) < today).length,
        completion: this.data.finalTasks.length
          ? Math.round((this.data.finalTasks.filter(task => task.status === 'done').length / this.data.finalTasks.length) * 100)
          : 0,
      },
      people,
      meals,
      tasks: [...this.data.finalTasks],
      accounts: this.data.accounts.map(account => ({
        id: account.id,
        guestId: account.guestId,
        name: account.name,
        status: account.status,
        disabled: account.status === 'disabled',
      })),
    };
  }

  private buildPeople(): FinalWeeksPerson[] {
    const roomByPerson = new Map<string, { id: string; name: string; houseName: string }>();
    for (const house of this.data.houses) {
      for (const room of house.rooms) {
        for (const personId of room.guestIds) {
          roomByPerson.set(personId, { id: room.id, name: room.name, houseName: house.name });
        }
      }
    }
    const accountByGuest = new Map(this.data.accounts
      .filter(account => account.guestId)
      .map(account => [account.guestId!, { id: account.id, status: account.status }]));

    return this.data.guests.flatMap(guest => guestPeople(guest).map(person => {
      const presence = this.data.presences[person.id];
      return {
        id: person.id,
        guestId: guest.id,
        firstName: person.firstName,
        lastName: person.lastName,
        primary: person.id === guest.id,
        organizationRole: guest.organizationRole,
        arrivalAt: presence?.arrivalAt ?? null,
        departureAt: presence?.departureAt ?? null,
        mealSelections: presence?.mealSelections ?? {},
        account: (person.id === guest.id ? accountByGuest.get(guest.id) : undefined) ?? null,
        room: roomByPerson.get(person.id) ?? null,
        roomsByNight: Object.fromEntries(this.nightAssignments.filter(item => item.guestId === person.id).flatMap(item => {
          for (const house of this.data.houses) {
            const room = house.rooms.find(room => room.id === item.roomId);
            if (room) return [[item.night, { id: room.id, name: room.name, houseName: house.name }]];
          }
          return [];
        })),
      } satisfies FinalWeeksPerson;
    }));
  }

  private mealHeadcount(people: FinalWeeksPerson[], date: string, kind: MealKind): number {
    return people.filter(person => (person.mealSelections[date] ?? []).includes(kind)).length;
  }

  private presentAt(person: FinalWeeksPerson, at: Date): boolean {
    const arrival = person.arrivalAt ? new Date(person.arrivalAt) : null;
    const departure = person.departureAt ? new Date(person.departureAt) : null;
    if (!arrival && !departure) return false;
    return (!arrival || arrival <= at) && (!departure || departure >= at);
  }

  private phase(today: string, config: DemoDataset['eventConfig']): FinalWeeksHub['config']['phase'] {
    if (today < config.preparationStart) return 'before';
    if (today < config.dailyStart) return 'weekly';
    if (today <= config.weddingDate) return 'daily';
    return 'complete';
  }

  // ── Admin ─────────────────────────────────────────────────────────
  private admin(method: string, rest: string[], body: unknown): unknown {
    if (rest[0] === 'mcp-tokens') return this.adminMcpTokens(method, rest, body);
    if (rest[0] === 'mail') {
      if (method === 'GET' && rest[1] === 'status') {
        return {
          host: '', port: 587, user: '', from: '', applicationUrl: '',
          passwordConfigured: false, passwordLength: 0,
        };
      }
      if (method === 'POST' && rest[1] === 'test') {
        throw new DemoHttpError(503, "Les e-mails ne s’envoient pas en mode démonstration. Testez ce bouton sur l’application déployée.");
      }
      throw new DemoHttpError(404, `Route administration inconnue : ${method} ${rest.join('/')}`);
    }
    if (rest[0] === 'accounts') {
      if (method === 'GET' && rest.length === 1) return this.data.accounts;
      if (method === 'POST' && rest.length === 2 && rest[1] === 'organizers') {
        return this.createOrganizerAccount(body);
      }
      if (method === 'POST' && rest.length === 3 && rest[1] === 'guests') {
        const guest = this.find(this.data.guests, rest[2], 'Invité introuvable.');
        if (!guest.email) throw new DemoHttpError(400, 'Adresse e-mail invalide.');
        const duplicate = this.data.accounts.find(account => account.email === guest.email && account.guestId !== guest.id);
        if (duplicate) throw new DemoHttpError(409, 'Cette adresse e-mail est déjà utilisée.');
        const existing = this.data.accounts.find(account => account.guestId === guest.id);
        const created = existing ?? {
          id: newId(),
          guestId: guest.id,
          email: guest.email,
          status: 'pending' as const,
          hasPassword: false,
          invitationSentAt: null,
          invitationExpiresAt: null,
          profileKey: this.profileForGuest(guest),
          isOrganizer: false,
          lastLoginAt: null,
          name: `${guest.firstName} ${guest.lastName}`.trim(),
        };
        const invited = this.markInvited({
          ...created,
          email: guest.email,
          profileKey: this.profileForGuest(guest),
          ...(created.hasPassword ? {} : { status: 'pending' as const }),
        });
        this.data.accounts = existing
          ? this.data.accounts.map(account => account.id === invited.id ? invited : account)
          : [...this.data.accounts, invited];
        return { success: true };
      }
      if (method === 'PATCH' && rest.length === 3 && rest[2] === 'status') {
        const { status } = body as { status: 'pending' | 'active' | 'disabled' };
        this.data.accounts = this.data.accounts.map(account =>
          account.id === rest[1] ? { ...account, status } : account);
        return { success: true };
      }
      if (method === 'POST' && rest.length === 3 && rest[2] === 'invite') {
        const existing = this.find(this.data.accounts, rest[1], 'Compte introuvable.');
        if (existing.status === 'disabled') {
          throw new DemoHttpError(400, "Réactivez ce compte avant d'envoyer une invitation.");
        }
        this.data.accounts = this.data.accounts.map(account =>
          account.id === existing.id ? this.markInvited(account) : account);
        return { success: true };
      }
      if (method === 'POST' && rest.length === 3 && rest[2] === 'cancel-invitation') {
        const existing = this.find(this.data.accounts, rest[1], 'Compte introuvable.');
        if (!existing.invitationSentAt && existing.status !== 'pending') {
          throw new DemoHttpError(400, "Aucune invitation en cours pour ce compte.");
        }
        if (!existing.hasPassword) {
          this.data.accounts = this.data.accounts.filter(account => account.id !== existing.id);
          return { success: true };
        }
        this.data.accounts = this.data.accounts.map(account =>
          account.id === existing.id
            ? { ...account, invitationSentAt: null, invitationExpiresAt: null }
            : account);
        return { success: true };
      }
      if (method === 'DELETE' && rest.length === 2) {
        const existing = this.find(this.data.accounts, rest[1], 'Compte introuvable.');
        if (existing.id === this.data.account.id) {
          throw new DemoHttpError(400, 'Vous ne pouvez pas supprimer votre propre compte.');
        }
        if (existing.isOrganizer && this.data.accounts.filter(account => account.isOrganizer).length <= 1) {
          throw new DemoHttpError(400, 'Le dernier compte organisateur ne peut pas être supprimé.');
        }
        this.data.accounts = this.data.accounts.filter(account => account.id !== existing.id);
        return { success: true };
      }
    }

    if (rest[0] === 'profiles') {
      if (method === 'GET' && rest.length === 1) return this.data.profiles;
      if (method === 'PATCH' && rest.length === 2) {
        const payload = body as { name: string; permissions: Record<string, { canView: boolean; canEdit: boolean }> };
        const updated = this.data.profiles.map(profile => profile.key === rest[1]
          ? {
            ...profile,
            name: payload.name,
            permissions: profile.permissions.map(permission => ({
              ...permission,
              ...(payload.permissions[permission.section] ?? {}),
            })),
          }
          : profile);
        this.data.profiles = updated;
        return updated.find(profile => profile.key === rest[1]) as AdminProfile;
      }
    }

    throw new DemoHttpError(404, `Route administration inconnue : ${method} ${rest.join('/')}`);
  }

  /** Mirrors the MCP token endpoints; demo tokens look real but open nothing. */
  private adminMcpTokens(method: string, rest: string[], body: unknown): unknown {
    if (method === 'GET' && rest.length === 1) return this.mcpTokens;
    if (method === 'POST' && rest.length === 1) {
      const payload = (body ?? {}) as { label?: string; access?: McpTokenAccess; expiresInDays?: number };
      const label = String(payload.label ?? '').trim().slice(0, 120);
      if (!label) throw new DemoHttpError(400, 'Un libellé est obligatoire.');
      if (payload.access !== 'all' && payload.access !== 'read-only') {
        throw new DemoHttpError(400, 'Accès inconnu : lecture et écriture, ou lecture seule.');
      }
      const days = payload.expiresInDays ?? 90;
      if (!Number.isInteger(days) || days < 1 || days > 365) {
        throw new DemoHttpError(400, 'La durée de validité doit être comprise entre 1 et 365 jours.');
      }
      const bytes = crypto.getRandomValues(new Uint8Array(32));
      const token = `mmcp_${btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')}`;
      const now = Date.now();
      this.mcpTokens = [{
        id: newId(), label, access: payload.access, state: 'active',
        createdAt: new Date(now).toISOString(), expiresAt: new Date(now + days * DAY_MS).toISOString(),
        lastUsedAt: null, revokedAt: null,
      }, ...this.mcpTokens];
      return { token, tokens: this.mcpTokens };
    }
    if (method === 'DELETE' && rest.length === 2) {
      const existing = this.find(this.mcpTokens, rest[1], 'Jeton introuvable.');
      if (!existing.revokedAt) {
        this.mcpTokens = this.mcpTokens.map(token => token.id === existing.id
          ? { ...token, state: 'revoked', revokedAt: new Date().toISOString() }
          : token);
      }
      return this.mcpTokens;
    }
    throw new DemoHttpError(404, `Route administration inconnue : ${method} ${rest.join('/')}`);
  }

  /**
   * Mirrors the real admin organizer endpoint so demo visitors can try the
   * fiancée-account flow without touching production data.
   */
  private createOrganizerAccount(body: unknown): { success: true } {
    const payload = (body ?? {}) as {
      email?: string;
      password?: string;
      displayName?: string;
    };
    const email = String(payload.email ?? '').trim().toLocaleLowerCase('fr-FR');
    const displayName = String(payload.displayName ?? '').trim();
    const password = String(payload.password ?? '');
    if (!email.includes('@') || !displayName) {
      throw new DemoHttpError(400, 'Nom et e-mail sont obligatoires.');
    }
    if (password.length < 12) {
      throw new DemoHttpError(400, 'Le mot de passe doit contenir au moins 12 caractères.');
    }
    const existing = this.data.accounts.find(account => account.email === email);
    if (existing?.isOrganizer) {
      throw new DemoHttpError(409, 'Un compte organisateur existe déjà pour cet e-mail.');
    }
    const guest = this.data.guests.find(item =>
      (item.email || '').toLocaleLowerCase('fr-FR') === email);
    if (existing) {
      this.data.accounts = this.data.accounts.map(account => account.id === existing.id
        ? {
          ...account,
          email,
          name: displayName,
          status: 'active',
          profileKey: 'organizer',
          isOrganizer: true,
          hasPassword: true,
          invitationSentAt: null,
          invitationExpiresAt: null,
        }
        : account);
      return { success: true };
    }
    this.data.accounts = [...this.data.accounts, {
      id: newId(),
      guestId: guest?.id ?? null,
      email,
      status: 'active',
      profileKey: 'organizer',
      isOrganizer: true,
      hasPassword: true,
      invitationSentAt: null,
      invitationExpiresAt: null,
      lastLoginAt: null,
      name: displayName,
    }];
    return { success: true };
  }


  // ── Public site / RSVP ──────────────────────────────────────────
  private publicRoutes(method: string, rest: string[], body: unknown): unknown {
    if (rest[0] === 'site' && method === 'GET') {
      const config = this.data.eventConfig;
      const weddingDate = new Date(`${config.weddingDate}T00:00:00`);
      const todayStart = new Date(`${localDate(new Date())}T00:00:00`);
      return {
        coupleNames: config.coupleNames ?? [],
        weddingDate: config.weddingDate,
        weddingPlace: config.weddingPlace,
        timeZone: config.timeZone,
        daysRemaining: Math.max(0, Math.round((weddingDate.getTime() - todayStart.getTime()) / 86400000)),
        events: [
          { key: 'rehearsal', label: 'Répétition' },
          { key: 'ceremony', label: 'Cérémonie' },
          { key: 'dinner', label: 'Dîner' },
        ],
      };
    }
    if (rest[0] === 'civil' && method === 'GET') {
      const { notes: _notes, ...venue } = this.data.civil.venue;
      return venue;
    }
    if (rest[0] === 'rsvp' && rest[2] === 'civil' && rest.length === 3 && method === 'GET') {
      const guest = this.data.guests.find(item => item.inviteToken === rest[1]);
      if (!guest) throw new DemoHttpError(404, 'Invitation introuvable.');
      const ids = new Set(civilPeople(guest).map(person => person.id));
      const roomIds = new Set(this.data.civil.stays.filter(stay => ids.has(stay.personId) && stay.roomId).map(stay => stay.roomId));
      return {
        rooms: this.data.civil.rooms
          .filter(room => roomIds.has(room.id))
          .map(room => ({ name: room.name, building: room.building, floor: room.floor, photoUrl: room.photos[0]?.url ?? null })),
      };
    }
    if (rest[0] === 'rsvp' && rest.length === 2) {
      const guest = this.data.guests.find(item => item.inviteToken === rest[1]);
      if (!guest) throw new DemoHttpError(404, 'Invitation introuvable.');
      if (method === 'GET') return this.toPublicHousehold(guest);
      if (method === 'PUT') {
        const payload = body as {
          people?: { id: string; rsvp: Guest['rsvp']; civilRsvp?: Guest['rsvp'] }[];
          events?: Guest['events'];
          dietary?: string;
          transport?: string;
          needsHousing?: boolean;
          arrivalDate?: string;
        };
        const householdIds = new Set([...guestPeople(guest), ...civilPeople(guest)].map(person => person.id));
        for (const person of payload.people ?? []) {
          if (!householdIds.has(person.id)) throw new DemoHttpError(400, 'Cette invitation ne concerne pas cette personne.');
          if (person.civilRsvp && !guest.invitedCivil) throw new DemoHttpError(400, 'Cette invitation ne concerne pas le mariage civil.');
        }
        const rsvpById = new Map((payload.people ?? []).map(person => [person.id, person.rsvp]));
        const civilById = new Map((payload.people ?? []).flatMap(person => person.civilRsvp ? [[person.id, person.civilRsvp] as const] : []));
        guest.rsvp = rsvpById.get(guest.id) ?? guest.rsvp;
        guest.civilRsvp = civilById.get(guest.id) ?? guest.civilRsvp;
        if (guest.hasPlusOne) {
          guest.plusOneRsvp = rsvpById.get(`${guest.id}__plus_one`) ?? guest.plusOneRsvp ?? guest.rsvp;
          guest.civilPlusOneRsvp = civilById.get(`${guest.id}__plus_one`) ?? guest.civilPlusOneRsvp;
        }
        guest.kids = guest.kids.map(kid => ({
          ...kid,
          rsvp: rsvpById.get(kid.id) ?? kid.rsvp ?? guest.rsvp,
          civilRsvp: civilById.get(kid.id) ?? kid.civilRsvp,
        }));
        if (payload.events) guest.events = payload.events;
        if (payload.dietary !== undefined) guest.dietary = payload.dietary;
        if (payload.transport !== undefined) guest.transport = payload.transport;
        if (payload.needsHousing !== undefined) guest.needsHousing = payload.needsHousing;
        if (payload.arrivalDate !== undefined) guest.arrivalDate = payload.arrivalDate;
        this.pruneAssignments();
        return this.toPublicHousehold(guest);
      }
    }
    throw new DemoHttpError(404, `Route publique inconnue : ${method} ${rest.join('/')}`);
  }

  private toPublicHousehold(guest: Guest) {
    const civil = guest.civilRsvp ?? 'pending';
    const people: PublicRsvpPerson[] = [
      { id: guest.id, name: `${guest.firstName} ${guest.lastName}`.trim(), firstName: guest.firstName.trim(), kind: 'guest', rsvp: guest.rsvp, civilRsvp: civil },
    ];
    if (guest.hasPlusOne) {
      people.push({
        id: `${guest.id}__plus_one`,
        name: guest.plusOneName.trim() || 'Accompagnateur',
        firstName: guest.plusOneName.trim().split(/\s+/)[0],
        kind: 'plusOne',
        rsvp: guest.plusOneRsvp ?? guest.rsvp,
        civilRsvp: guest.civilPlusOneRsvp ?? civil,
      });
    }
    for (const kid of guest.kids) {
      if (!kid.name.trim()) continue;
      people.push({ id: kid.id, name: kid.name, firstName: kid.name.trim(), kind: 'kid', rsvp: kid.rsvp ?? guest.rsvp, civilRsvp: kid.civilRsvp ?? civil });
    }
    return {
      guestId: guest.id,
      invitedReligious: guest.invitedReligious !== false,
      invitedCivil: Boolean(guest.invitedCivil),
      people,
      events: guest.events,
      dietary: guest.dietary,
      transport: guest.transport,
      needsHousing: Boolean(guest.needsHousing),
      arrivalDate: guest.arrivalDate ?? '',
    };
  }
  // ── Ideas ─────────────────────────────────────────────────────────
  private ideaValues(input: Partial<Idea>, current?: Idea): Omit<Idea, 'id' | 'photos'> {
    const category = input.category ?? current?.category;
    if (!IDEA_CATEGORIES.some(item => item.value === category)) throw new DemoHttpError(400, 'Thème invalide.');
    const title = `${input.title ?? current?.title ?? ''}`.trim();
    if (!title) throw new DemoHttpError(400, 'Le titre est obligatoire.');
    const link = `${input.link ?? current?.link ?? ''}`.trim();
    if (link && !/^https?:\/\//i.test(link)) throw new DemoHttpError(400, 'Lien invalide : il doit commencer par http:// ou https://.');
    return {
      category: category!, title, link, note: `${input.note ?? current?.note ?? ''}`.trim(),
      colors: Array.isArray(input.colors) ? input.colors.map(color => `${color}`.toLowerCase()) : current?.colors ?? [],
    };
  }

  private ideasRoutes(method: string, rest: string[], body: unknown): Idea[] {
    const list = () => structuredClone(this.data.ideas);
    if (method === 'GET' && rest.length === 0) return list();
    if (method === 'POST' && rest.length === 0) {
      this.data.ideas = [...this.data.ideas, { id: newId(), ...this.ideaValues(body as Partial<Idea>), photos: [] }];
      return list();
    }
    const idea = this.find(this.data.ideas, rest[0], 'Idée introuvable.');
    // Photos stay in memory as data URLs: <img> requests do not go through the HTTP interceptor.
    if (rest[1] === 'photos') {
      if (method === 'POST' && rest.length === 2) {
        const data = (body as { data?: unknown } | null)?.data;
        if (typeof data !== 'string' || !data) throw new DemoHttpError(400, 'Photo invalide.');
        if (idea.photos.length >= MAX_IDEA_PHOTOS) throw new DemoHttpError(409, `${MAX_IDEA_PHOTOS} photos au maximum par idée.`);
        idea.photos = [...idea.photos, { id: newId(), url: `data:image/jpeg;base64,${data}` }];
        return list();
      }
      if (method === 'DELETE' && rest.length === 3) {
        this.find(idea.photos, rest[2], 'Photo introuvable.');
        idea.photos = idea.photos.filter(photo => photo.id !== rest[2]);
        return list();
      }
    }
    if (method === 'PATCH' && rest.length === 1) {
      this.data.ideas = this.data.ideas.map(item => item.id === idea.id
        ? { ...item, ...this.ideaValues(body as Partial<Idea>, item) } : item);
      return list();
    }
    if (method === 'DELETE' && rest.length === 1) {
      this.data.ideas = this.data.ideas.filter(item => item.id !== idea.id);
      return list();
    }
    throw new DemoHttpError(404, `Route idées inconnue : ${method} ${rest.join('/')}`);
  }

  private find<T extends { id: string }>(items: T[], id: string, message: string): T {
    const found = items.find(item => item.id === id);
    if (!found) throw new DemoHttpError(404, message);
    return found;
  }

  private profileForGuest(guest: Guest): AdminAccount['profileKey'] {
    const role = guest.organizationRole;
    if (role === 'parent' || role === 'sibling' || role === 'witness' || role === 'friend_cousin') return role;
    return 'other';
  }

  /** Mirrors the 48h invitation window the real API stamps on send. */
  private markInvited(account: AdminAccount): AdminAccount {
    const sentAt = new Date();
    return {
      ...account,
      invitationSentAt: sentAt.toISOString(),
      invitationExpiresAt: new Date(sentAt.getTime() + 48 * 60 * 60 * 1000).toISOString(),
    };
  }
}
