import { z } from 'zod';
import { addDays } from '../../event-config/event-config.service';
import type { HousingService } from '../../housing/housing.service';
import type { House, HouseDetails } from '../../planner/planner-state.entity';
import { McpToolError, newIdsAfter, zDate, zEuros, zId, zText } from './tool-helpers';
import type { McpToolDefinition, McpToolDeps } from './tool.types';

type Calendar = Awaited<ReturnType<HousingService['calendar']>>;
type Assignment = Calendar['assignments'][number];
type CalendarPerson = Calendar['people'][number];

const capacityOf = (room: { beds: number; bedType: string }) => room.beds * (room.bedType === 'double' ? 2 : 1);
const fullName = (person: { firstName: string; lastName: string }) => `${person.firstName} ${person.lastName}`.trim();
const bedType = z.enum(['single', 'double']);

/** Booking, price and practical info of a logement, as MCP arguments (snake_case). */
const detailsShape = {
  status: z.enum(['booked', 'owned', 'option']).optional().describe("booked = loué (on peut y placer des invités) ; owned = à nous, rien à payer (on peut y placer des invités) ; option = à l'étude (hors répartition par nuit)"),
  site: zText(100).optional().describe('Site (lieu) qui regroupe plusieurs logements sur la page Hébergement, ex. « Gamel » ; "" pour retirer'),
  landlord: zText(200).optional().describe('Loueur ou propriétaire'),
  city: zText(200).optional(),
  distance: zText(200).optional().describe('Texte libre, ex. « 5 min en voiture »'),
  maps_url: zText(2000).optional().describe('Lien http(s), ex. Google Maps ; "" pour effacer'),
  arrival_date: zDate.nullable().optional().describe('Premier jour réservé (AAAA-MM-JJ) ; null pour effacer'),
  departure_date: zDate.nullable().optional().describe('Jour du départ (exclu des nuits) ; null pour effacer'),
  price: zEuros.nullable().optional().describe('Prix total du séjour en euros ; null pour effacer'),
  announced_beds: z.number().int().min(0).max(200).nullable().optional().describe('Couchages annoncés par le loueur, avant la saisie des chambres'),
  notes: zText(4000).optional().describe('Remplace les notes existantes'),
};
type DetailsArgs = { [K in keyof typeof detailsShape]?: z.infer<(typeof detailsShape)[K]> };

const toDetails = (args: DetailsArgs): Partial<HouseDetails> => {
  const details: Partial<HouseDetails> = {
    status: args.status, site: args.site, landlord: args.landlord, city: args.city, distance: args.distance, mapsUrl: args.maps_url,
    arrivalDate: args.arrival_date, departureDate: args.departure_date, price: args.price, announcedBeds: args.announced_beds, notes: args.notes,
  };
  return Object.fromEntries(Object.entries(details).filter(([, value]) => value !== undefined));
};

const roomCapacity = (house: House) => house.rooms.reduce((sum, room) => sum + capacityOf(room), 0);

/** A house without booking dates counts as available every night of the window. */
const coversNight = (house: House, night: string) =>
  !house.arrivalDate || !house.departureDate || (house.arrivalDate <= night && night < house.departureDate);

/** Consecutive nights in the same room become one [from, until[ range. */
const toRanges = (assignments: Assignment[]) => {
  const sorted = [...assignments].sort((a, b) => a.guestId.localeCompare(b.guestId) || a.night.localeCompare(b.night));
  const ranges: { person_id: string; room_id: string; from: string; until: string }[] = [];
  for (const item of sorted) {
    const last = ranges[ranges.length - 1];
    if (last && last.person_id === item.guestId && last.room_id === item.roomId && last.until === item.night) last.until = addDays(item.night, 1);
    else ranges.push({ person_id: item.guestId, room_id: item.roomId, from: item.night, until: addDays(item.night, 1) });
  }
  return ranges;
};

/** Nights a person must be housed: their stay if known, otherwise the wedding night only. */
const requiredNights = (person: CalendarPerson, calendar: Calendar): string[] => {
  if (!person.needsHousing || person.rsvp !== 'confirmed') return [];
  if (person.arrivalDate && person.departureDate) return calendar.nights.filter(night => night >= person.arrivalDate! && night < person.departureDate!);
  return [calendar.weddingDate];
};

const personState = (calendar: Calendar, personId: string) => {
  const person = calendar.people.find(item => item.id === personId);
  return {
    person: person ? { id: person.id, name: fullName(person), rsvp: person.rsvp, arrival_date: person.arrivalDate, departure_date: person.departureDate } : null,
    bookings: toRanges(calendar.assignments.filter(item => item.guestId === personId)),
  };
};

const describeRanges = (ranges: ReturnType<typeof toRanges>, calendar: Calendar) => {
  const rooms = new Map(calendar.houses.flatMap(house => house.rooms.map(room => [room.id, `${house.name} / ${room.name}`] as const)));
  return ranges.map(range => `${rooms.get(range.room_id) ?? range.room_id} du ${range.from} au ${range.until} (départ)`);
};

const nightsBetween = (from: string, until: string): string[] => {
  const result: string[] = [];
  for (let date = from; date < until; date = addDays(date, 1)) result.push(date);
  return result;
};

export const housingTools = ({ housing }: McpToolDeps): McpToolDefinition[] => {
  const housesSnapshot = async () => housing.findAll();

  const roomLookup = async (roomId: string) => {
    for (const house of await housesSnapshot()) {
      const room = house.rooms.find(item => item.id === roomId);
      if (room) return { house, room };
    }
    throw new McpToolError('Chambre introuvable : utilisez housing_list_houses pour obtenir les identifiants.');
  };

  const compactHouse = (house: House) => {
    const paid = house.payments.filter(payment => payment.paid).reduce((sum, payment) => sum + payment.amount, 0);
    return {
      id: house.id, name: house.name, status: house.status, site: house.site,
      rooms: house.rooms.map(room => ({ id: room.id, name: room.name, bed_type: room.bedType, beds: room.beds, capacity: capacityOf(room) })),
      capacity: roomCapacity(house),
      announced_beds: house.announcedBeds,
      landlord: house.landlord, city: house.city, distance: house.distance, maps_url: house.mapsUrl,
      arrival_date: house.arrivalDate, departure_date: house.departureDate,
      booked_nights: house.arrivalDate && house.departureDate ? nightsBetween(house.arrivalDate, house.departureDate).length : null,
      price: house.price,
      payments: house.payments.map(payment => ({ id: payment.id, label: payment.label, amount: payment.amount, paid: payment.paid })),
      paid, remaining: house.price === null ? null : Math.max(0, Math.round((house.price - paid) * 100) / 100),
      notes: house.notes,
    };
  };

  const findHouse = async (houseId: string) => {
    const house = (await housesSnapshot()).find(item => item.id === houseId);
    if (!house) throw new McpToolError('Maison introuvable : utilisez housing_list_houses.');
    return house;
  };

  const assignmentSummary = async (personId: string, beforeCal: Calendar, afterCal: Calendar, ctx: Parameters<McpToolDefinition['handler']>[1]) => {
    const before = personState(beforeCal, personId);
    const after = personState(afterCal, personId);
    ctx.audit.entityIds.push(personId);
    ctx.audit.before = before;
    ctx.audit.after = after;
    return { before, after };
  };

  return [
    {
      name: 'housing_get_calendar',
      title: 'Calendrier des nuits',
      description: "Vue compacte du logement sur la fenêtre J-7 → J+1 : nuits, maisons (statut booked/option et dates de réservation) et chambres avec capacité, personnes concernées par l'hébergement (RSVP, dates de séjour) et réservations regroupées en plages [from, until[ (until = nuit du départ, exclue). Pour modifier : housing_assign_guest ou housing_bulk_assign.",
      toolset: 'housing', mode: 'R', access: [{ section: 'housing', level: 'view' }], idempotent: true,
      input: z.object({}).strict(),
      handler: async () => {
        const calendar = await housing.calendar();
        const booked = new Set(calendar.assignments.map(item => item.guestId));
        return {
          wedding_date: calendar.weddingDate, start_date: calendar.startDate, end_date: calendar.endDate, nights: calendar.nights,
          houses: calendar.houses.map(house => ({
            id: house.id, name: house.name, status: house.status, arrival_date: house.arrivalDate, departure_date: house.departureDate,
            rooms: house.rooms.map(room => ({ id: room.id, name: room.name, bed_type: room.bedType, beds: room.beds, capacity: capacityOf(room) })),
          })),
          people: calendar.people.filter(person => person.needsHousing || booked.has(person.id)).map(person => ({
            id: person.id, name: fullName(person), rsvp: person.rsvp, needs_housing: person.needsHousing,
            arrival_date: person.arrivalDate, departure_date: person.departureDate,
          })),
          bookings: toRanges(calendar.assignments),
        };
      },
    },
    {
      name: 'housing_list_houses',
      title: 'Maisons et chambres',
      description: 'Liste les maisons (logements) avec leur fiche : statut (booked = loué, owned = à nous, option = à l’étude), site, loueur, ville, distance, lien Maps, dates de réservation [arrival_date, departure_date[, prix, paiements (payé / reste), couchages annoncés et notes ; leurs chambres (type de lit, nombre de lits) et leur capacité (un lit double compte pour 2 personnes). Fournit les identifiants pour housing_update_house, housing_set_payment, housing_create_room, housing_assign_guest, etc.',
      toolset: 'housing', mode: 'R', access: [{ section: 'housing', level: 'view' }], idempotent: true,
      input: z.object({}).strict(),
      handler: async () => ({ houses: (await housesSnapshot()).map(compactHouse) }),
    },
    {
      name: 'housing_create_house',
      title: 'Créer une maison',
      description: "Crée une maison (logement loué) sans chambre, avec sa fiche si on la connaît : statut (booked par défaut), loueur, ville, distance, lien Maps, dates de réservation (départ exclu des nuits), prix total, couchages annoncés, notes. Enchaîner avec housing_set_payment pour les échéances et housing_create_room pour les chambres.",
      toolset: 'housing', mode: 'W', access: [{ section: 'housing', level: 'edit' }], idempotencyKey: true,
      input: z.object({ name: zText(120).min(1), ...detailsShape }).strict(),
      handler: async (args: { name: string } & DetailsArgs, ctx) => {
        const before = await housesSnapshot();
        const after = await housing.createHouse({ name: args.name, ...toDetails(args) });
        const createdIds = new Set(newIdsAfter(before, after));
        const created = after.find(item => createdIds.has(item.id) && item.name === args.name) ?? after.find(item => createdIds.has(item.id));
        if (!created) throw new McpToolError('La maison créée est introuvable.');
        const house = compactHouse(created);
        ctx.audit.entityIds.push(created.id);
        ctx.audit.after = house;
        return { house, effects: ['Maison créée sans chambre : ajoutez-en avec housing_create_room.'] };
      },
    },
    {
      name: 'housing_update_house',
      title: 'Modifier une maison',
      description: "Modifie le nom et/ou la fiche d'une maison : statut, loueur, ville, distance, lien Maps, dates de réservation, prix, couchages annoncés, notes. Seuls les champs fournis changent ; null efface une date, le prix ou les couchages annoncés. Passer en option (à l'étude) retire le logement de la répartition par nuit ; des dates de réservation empêchent de placer des invités hors de ces nuits. Les paiements se gèrent avec housing_set_payment.",
      toolset: 'housing', mode: 'W', access: [{ section: 'housing', level: 'edit' }], idempotent: true,
      input: z.object({ house_id: zId, name: zText(120).min(1).optional(), ...detailsShape }).strict(),
      handler: async (args: { house_id: string; name?: string } & DetailsArgs, ctx) => {
        if (args.name === undefined && !Object.keys(toDetails(args)).length) throw new McpToolError('Indiquez au moins un champ à modifier (name, status, dates, price…).');
        const before = await findHouse(args.house_id);
        const after = (await housing.updateHouse(args.house_id, { name: args.name, ...toDetails(args) })).find(item => item.id === args.house_id);
        if (!after) throw new McpToolError('Maison introuvable après mise à jour.');
        ctx.audit.entityIds.push(args.house_id);
        ctx.audit.before = compactHouse(before);
        ctx.audit.after = compactHouse(after);
        const effects: string[] = [];
        if (before.status !== after.status) effects.push(after.status === 'option'
          ? 'Logement passé à l’étude : il sort de la répartition par nuit et ne peut plus recevoir d’invités.'
          : before.status === 'option' ? 'Logement réservé : il apparaît dans la répartition par nuit.' : after.status === 'owned' ? 'Logement passé « à nous » : rien à payer.' : 'Logement passé en location.');
        return { house: compactHouse(after), effects };
      },
    },
    {
      name: 'housing_set_payment',
      title: "Échéance d'un logement",
      description: "Ajoute, modifie, marque payée ou supprime une échéance de paiement d'une maison (acompte, solde…). Sans payment_id : ajoute une échéance (label et amount requis, paid=false par défaut). Avec payment_id : modifie les champs fournis, ou supprime l'échéance avec remove=true. Les identifiants viennent de housing_list_houses.",
      toolset: 'housing', mode: 'W', access: [{ section: 'housing', level: 'edit' }], idempotencyKey: true,
      input: z.object({
        house_id: zId,
        payment_id: zId.optional(),
        label: zText(100).min(1).optional(),
        amount: zEuros.optional(),
        paid: z.boolean().optional(),
        remove: z.literal(true).optional(),
      }).strict(),
      handler: async (args: { house_id: string; payment_id?: string; label?: string; amount?: number; paid?: boolean; remove?: true }, ctx) => {
        const changes = args.label !== undefined || args.amount !== undefined || args.paid !== undefined;
        if (!args.payment_id && (!args.label || args.amount === undefined)) throw new McpToolError('Pour ajouter une échéance, indiquez label et amount.');
        if (args.remove && (!args.payment_id || changes)) throw new McpToolError('remove=true demande payment_id et aucun autre champ.');
        if (args.payment_id && !args.remove && !changes) throw new McpToolError('Indiquez au moins un champ à modifier (label, amount ou paid).');
        const before = await findHouse(args.house_id);
        let payments = before.payments.map(payment => ({ ...payment }));
        if (args.payment_id && !payments.some(payment => payment.id === args.payment_id)) {
          throw new McpToolError('Échéance introuvable : utilisez housing_list_houses pour voir les paiements de la maison.');
        }
        if (args.remove) payments = payments.filter(payment => payment.id !== args.payment_id);
        else if (args.payment_id) payments = payments.map(payment => payment.id !== args.payment_id ? payment : {
          ...payment, label: args.label ?? payment.label, amount: args.amount ?? payment.amount, paid: args.paid ?? payment.paid,
        });
        else payments.push({ id: '', label: args.label!, amount: args.amount!, paid: args.paid ?? false });
        const after = (await housing.updateHouse(args.house_id, { payments })).find(item => item.id === args.house_id);
        if (!after) throw new McpToolError('Maison introuvable après mise à jour.');
        const knownIds = new Set(before.payments.map(payment => payment.id));
        const payment = args.remove ? null
          : after.payments.find(item => args.payment_id ? item.id === args.payment_id : !knownIds.has(item.id)) ?? null;
        ctx.audit.entityIds.push(args.house_id);
        ctx.audit.before = compactHouse(before).payments;
        ctx.audit.after = compactHouse(after).payments;
        const house = compactHouse(after);
        return { house, payment, effects: [house.remaining === null ? 'Prix total non renseigné.' : `Payé : ${house.paid} €, reste : ${house.remaining} €.`] };
      },
    },
    {
      name: 'housing_delete_house',
      title: 'Supprimer une maison',
      description: 'Supprime une maison, TOUTES ses chambres et TOUTES les réservations de nuits associées (les personnes redeviennent sans chambre). Irréversible : demande une confirmation en deux temps.',
      toolset: 'housing', mode: 'D', access: [{ section: 'housing', level: 'edit' }],
      input: z.object({ house_id: zId }).strict(),
      preview: async (args: { house_id: string }) => {
        const house = (await housesSnapshot()).find(item => item.id === args.house_id);
        if (!house) throw new McpToolError('Maison introuvable : utilisez housing_list_houses.');
        const calendar = await housing.calendar();
        const roomIds = new Set(house.rooms.map(room => room.id));
        const bookings = calendar.assignments.filter(item => roomIds.has(item.roomId));
        const people = new Set(bookings.map(item => item.guestId)).size;
        return {
          summary: `Supprimer la maison « ${house.name} » retire ${house.rooms.length} chambre(s) et ${bookings.length} nuit(s) réservée(s) pour ${people} personne(s).`,
          impact: { rooms: house.rooms.length, booked_nights: bookings.length, people },
        };
      },
      handler: async (args: { house_id: string }, ctx) => {
        const before = (await housesSnapshot()).find(item => item.id === args.house_id);
        if (!before) throw new McpToolError('Maison introuvable : utilisez housing_list_houses.');
        await housing.deleteHouse(args.house_id);
        ctx.audit.entityIds.push(args.house_id);
        ctx.audit.before = compactHouse(before);
        return { deleted_house_id: args.house_id, effects: ['Chambres et réservations de la maison supprimées.'] };
      },
    },
    {
      name: 'housing_create_room',
      title: 'Créer une chambre',
      description: "Ajoute une chambre à une maison. La capacité vaut beds (lit simple) ou beds × 2 (lit double). Enchaîner avec housing_assign_guest pour y loger des personnes.",
      toolset: 'housing', mode: 'W', access: [{ section: 'housing', level: 'edit' }], idempotencyKey: true,
      input: z.object({ house_id: zId, name: zText(120).min(1), bed_type: bedType, beds: z.number().int().min(1).max(8) }).strict(),
      handler: async (args: { house_id: string; name: string; bed_type: 'single' | 'double'; beds: number }, ctx) => {
        const housesBefore = await housesSnapshot();
        if (!housesBefore.some(item => item.id === args.house_id)) throw new McpToolError('Maison introuvable : utilisez housing_list_houses.');
        const before = housesBefore.flatMap(house => house.rooms);
        const after = await housing.createRoom(args.house_id, { name: args.name, bedType: args.bed_type, beds: args.beds });
        const createdIds = new Set(newIdsAfter(before, after.flatMap(house => house.rooms)));
        const targetHouse = after.find(house => house.id === args.house_id);
        const room = targetHouse?.rooms.find(item => createdIds.has(item.id) && item.name === args.name)
          ?? after.flatMap(house => house.rooms).find(item => createdIds.has(item.id));
        if (!room) throw new McpToolError('La chambre créée est introuvable.');
        const id = room.id;
        const result = { id, house_id: args.house_id, name: room.name, bed_type: room.bedType, beds: room.beds, capacity: capacityOf(room) };
        ctx.audit.entityIds.push(id);
        ctx.audit.after = result;
        return { room: result, effects: [] };
      },
    },
    {
      name: 'housing_update_room',
      title: 'Modifier une chambre',
      description: "Modifie le nom, le type de lit ou le nombre de lits d'une chambre. Refusé (409) si la nouvelle capacité est inférieure au nombre d'occupants d'une nuit : déplacer d'abord des personnes avec housing_assign_guest.",
      toolset: 'housing', mode: 'W', access: [{ section: 'housing', level: 'edit' }], idempotent: true,
      input: z.object({ room_id: zId, name: zText(120).min(1).optional(), bed_type: bedType.optional(), beds: z.number().int().min(1).max(8).optional() }).strict(),
      handler: async (args: { room_id: string; name?: string; bed_type?: 'single' | 'double'; beds?: number }, ctx) => {
        if (args.name === undefined && args.bed_type === undefined && args.beds === undefined) throw new McpToolError('Indiquez au moins un champ à modifier (name, bed_type ou beds).');
        const { room: previous } = await roomLookup(args.room_id);
        const patch = { ...(args.name !== undefined && { name: args.name }), ...(args.bed_type !== undefined && { bedType: args.bed_type }), ...(args.beds !== undefined && { beds: args.beds }) };
        const after = (await housing.updateRoom(args.room_id, patch)).flatMap(house => house.rooms).find(item => item.id === args.room_id);
        if (!after) throw new McpToolError('Chambre introuvable après mise à jour.');
        const result = { id: after.id, name: after.name, bed_type: after.bedType, beds: after.beds, capacity: capacityOf(after) };
        ctx.audit.entityIds.push(args.room_id);
        ctx.audit.before = { id: previous.id, name: previous.name, bed_type: previous.bedType, beds: previous.beds, capacity: capacityOf(previous) };
        ctx.audit.after = result;
        return { room: result, effects: [] };
      },
    },
    {
      name: 'housing_delete_room',
      title: 'Supprimer une chambre',
      description: 'Supprime une chambre et toutes ses réservations de nuits (les occupants redeviennent sans chambre pour ces nuits). Irréversible : demande une confirmation en deux temps.',
      toolset: 'housing', mode: 'D', access: [{ section: 'housing', level: 'edit' }],
      input: z.object({ room_id: zId }).strict(),
      preview: async (args: { room_id: string }) => {
        const { room } = await roomLookup(args.room_id);
        const bookings = (await housing.calendar()).assignments.filter(item => item.roomId === args.room_id);
        const people = new Set(bookings.map(item => item.guestId)).size;
        return {
          summary: `Supprimer la chambre « ${room.name} » retire ${bookings.length} nuit(s) réservée(s) pour ${people} personne(s).`,
          impact: { booked_nights: bookings.length, people },
        };
      },
      handler: async (args: { room_id: string }, ctx) => {
        const { room } = await roomLookup(args.room_id);
        await housing.deleteRoom(args.room_id);
        ctx.audit.entityIds.push(args.room_id);
        ctx.audit.before = { id: room.id, name: room.name, beds: room.beds, bed_type: room.bedType };
        return { deleted_room_id: args.room_id, effects: ['Réservations de la chambre supprimées.'] };
      },
    },
    {
      name: 'housing_assign_guest',
      title: 'Loger une personne',
      description: "Réserve une chambre pour une personne (id de foyer, '<id>__plus_one' ou id d'enfant) sur les nuits [from, until[ (until = nuit du départ, exclue ; sans dates : uniquement la nuit du mariage). Déplace la personne si elle était déjà logée ailleurs ces nuits-là (opération atomique : en cas d'échec rien ne change). Refusé : hors fenêtre J-7 → J+1, chambre complète, RSVP décliné, nuits hors séjour, maison à l'étude (status option), nuits hors des dates de réservation de la maison. room_id=null libère ces nuits (comme housing_unassign_guest). Pour plusieurs personnes utiliser housing_bulk_assign.",
      toolset: 'housing', mode: 'W', access: [{ section: 'housing', level: 'edit' }], idempotent: true,
      input: z.object({ person_id: zId, room_id: zId.nullable(), from: zDate.optional(), until: zDate.optional() }).strict(),
      handler: async (args: { person_id: string; room_id: string | null; from?: string; until?: string }, ctx) => {
        const beforeCal = await housing.calendar();
        if (args.room_id !== null && !beforeCal.houses.some(house => house.rooms.some(room => room.id === args.room_id))) {
          throw new McpToolError('Chambre introuvable : utilisez housing_list_houses pour obtenir les identifiants.');
        }
        await housing.assignGuest(args.person_id, args.room_id, args.from, args.until);
        const afterCal = await housing.calendar();
        const { before, after } = await assignmentSummary(args.person_id, beforeCal, afterCal, ctx);
        const from = args.from ?? afterCal.weddingDate;
        const nights = nightsBetween(from, args.until ?? addDays(from, 1));
        if (args.room_id === null) return { person: after.person, bookings: after.bookings, effects: [`${nights.length} nuit(s) libérée(s) du ${nights[0]} au ${addDays(nights[nights.length - 1], 1)} (départ).`], previous_bookings: before.bookings };
        const moved = beforeCal.assignments.filter(item => item.guestId === args.person_id && nights.includes(item.night) && item.roomId !== args.room_id).length;
        return {
          person: after.person, bookings: after.bookings,
          effects: [`${nights.length} nuit(s) réservée(s) du ${nights[0]} au ${addDays(nights[nights.length - 1], 1)} (départ).`, ...(moved ? [`${moved} nuit(s) déplacée(s) depuis une autre chambre.`] : [])],
          previous_bookings: before.bookings,
        };
      },
    },
    {
      name: 'housing_unassign_guest',
      title: 'Retirer une personne de sa chambre',
      description: "Libère les nuits [from, until[ d'une personne (sans dates : uniquement la nuit du mariage ; pour tout retirer, indiquer la fenêtre complète). Sans effet sur ses dates de séjour.",
      toolset: 'housing', mode: 'W', access: [{ section: 'housing', level: 'edit' }], idempotent: true,
      input: z.object({ person_id: zId, from: zDate.optional(), until: zDate.optional() }).strict(),
      handler: async (args: { person_id: string; from?: string; until?: string }, ctx) => {
        const beforeCal = await housing.calendar();
        await housing.assignGuest(args.person_id, null, args.from, args.until);
        const afterCal = await housing.calendar();
        const { after } = await assignmentSummary(args.person_id, beforeCal, afterCal, ctx);
        const freed = beforeCal.assignments.filter(item => item.guestId === args.person_id).length - afterCal.assignments.filter(item => item.guestId === args.person_id).length;
        return { person: after.person, bookings: after.bookings, effects: [`${freed} nuit(s) libérée(s).`] };
      },
    },
    {
      name: 'housing_set_stay',
      title: 'Définir le séjour',
      description: "Définit les dates de séjour d'une personne : arrivée incluse, départ exclu (dans la fenêtre J-7 → J+1). Refusé si des nuits déjà réservées tombent en dehors : les retirer d'abord avec housing_unassign_guest.",
      toolset: 'housing', mode: 'W', access: [{ section: 'housing', level: 'edit' }], idempotent: true,
      input: z.object({ person_id: zId, arrival_date: zDate, departure_date: zDate }).strict(),
      handler: async (args: { person_id: string; arrival_date: string; departure_date: string }, ctx) => {
        const beforeCal = await housing.calendar();
        await housing.saveStay(args.person_id, args.arrival_date, args.departure_date);
        const afterCal = await housing.calendar();
        const { after } = await assignmentSummary(args.person_id, beforeCal, afterCal, ctx);
        return { person: after.person, bookings: after.bookings, effects: [`Séjour du ${args.arrival_date} au ${args.departure_date} (départ).`] };
      },
    },
    {
      name: 'housing_bulk_assign',
      title: 'Loger plusieurs personnes',
      description: "Applique jusqu'à 100 affectations {person_id, room_id, from, until} en UNE transaction atomique : si une seule échoue (chambre complète, RSVP décliné, hors fenêtre, hors séjour…) rien n'est enregistré et l'erreur nomme l'élément fautif (n° et personne). Les affectations sont appliquées dans l'ordre : un élément voit l'effet des précédents. Avec dry_run=true la même transaction est exécutée puis annulée : rien n'est écrit, le résultat indique ce qui se passerait.",
      toolset: 'housing', mode: 'W', access: [{ section: 'housing', level: 'edit' }],
      input: z.object({
        assignments: z.array(z.object({ person_id: zId, room_id: zId, from: zDate, until: zDate }).strict()).min(1).max(100),
        dry_run: z.boolean().default(false),
      }).strict(),
      handler: async (args: { assignments: { person_id: string; room_id: string; from: string; until: string }[]; dry_run: boolean }, ctx) => {
        const beforeCal = await housing.calendar();
        const knownRooms = new Set(beforeCal.houses.flatMap(house => house.rooms.map(room => room.id)));
        for (const [index, item] of args.assignments.entries()) {
          if (!knownRooms.has(item.room_id)) {
            throw new McpToolError(`Affectation n°${index + 1} (${item.person_id}) : chambre introuvable (${item.room_id}). Aucune affectation du lot n’a été enregistrée.`);
          }
        }
        const { dryRun, results } = await housing.bulkAssign(
          args.assignments.map(item => ({ guestId: item.person_id, roomId: item.room_id, from: item.from, until: item.until })), args.dry_run);
        const people = new Map(beforeCal.people.map(person => [person.id, fullName(person)]));
        const rooms = new Map(beforeCal.houses.flatMap(house => house.rooms.map(room => [room.id, `${house.name} / ${room.name}`] as const)));
        const items = results.map(result => ({
          index: result.index + 1, person_id: result.guestId, person: people.get(result.guestId) ?? null,
          room_id: result.roomId, room: rooms.get(result.roomId) ?? null, nights: result.nights.length, from: result.nights[0], until: addDays(result.nights[result.nights.length - 1], 1),
        }));
        const ids = [...new Set(args.assignments.map(item => item.person_id))];
        ctx.audit.entityIds.push(...ids);
        if (!dryRun) {
          const afterCal = await housing.calendar();
          ctx.audit.before = ids.map(id => personState(beforeCal, id));
          ctx.audit.after = ids.map(id => personState(afterCal, id));
        }
        return {
          dry_run: dryRun, applied: !dryRun, count: items.length, assignments: items,
          effects: [dryRun ? `Simulation : ${items.length} affectation(s) seraient appliquées, rien n'a été écrit.` : `${items.length} affectation(s) enregistrées en une transaction.`],
        };
      },
    },
    {
      name: 'housing_list_unhoused',
      title: 'Personnes sans chambre',
      description: "Liste les personnes confirmées qui ont besoin d'hébergement et n'ont pas de chambre, nuit par nuit. Nuits attendues : celles de leur séjour s'il est défini, sinon uniquement la nuit du mariage. Avec night : une seule nuit. Enchaîner avec housing_assign_guest ou housing_bulk_assign.",
      toolset: 'housing', mode: 'R', access: [{ section: 'housing', level: 'view' }], idempotent: true,
      input: z.object({ night: zDate.optional() }).strict(),
      handler: async (args: { night?: string }) => {
        const calendar = await housing.calendar();
        if (args.night && !calendar.nights.includes(args.night)) throw new McpToolError(`Cette nuit est hors fenêtre : choisissez entre le ${calendar.startDate} et le ${addDays(calendar.endDate, -1)}.`);
        const housed = new Set(calendar.assignments.map(item => `${item.guestId}|${item.night}`));
        const nights = (args.night ? [args.night] : calendar.nights).map(night => {
          const missing = calendar.people.filter(person => requiredNights(person, calendar).includes(night) && !housed.has(`${person.id}|${night}`));
          return { night, count: missing.length, people: missing.map(person => ({ person_id: person.id, name: fullName(person) })) };
        }).filter(item => args.night || item.count > 0);
        return { nights };
      },
    },
    {
      name: 'housing_capacity_report',
      title: 'Capacité et besoins',
      description: "Pour chaque nuit : lits disponibles (chambres des maisons réservées dont la réservation couvre la nuit ; les maisons à l'étude ne comptent pas), personnes confirmées à loger (séjour connu, sinon nuit du mariage), personnes logées, solde (lits − besoins). Ajoute les maisons les plus et les moins remplies sur leurs nuits réservées.",
      toolset: 'housing', mode: 'R', access: [{ section: 'housing', level: 'view' }], idempotent: true,
      input: z.object({}).strict(),
      handler: async () => {
        const calendar = await housing.calendar();
        const roomHouse = new Map<string, string>();
        for (const house of calendar.houses) for (const room of house.rooms) roomHouse.set(room.id, house.id);
        const booked = calendar.houses.filter(house => house.status !== 'option');
        const nights = calendar.nights.map(night => {
          const beds = booked.filter(house => coversNight(house, night)).reduce((sum, house) => sum + roomCapacity(house), 0);
          const needed = calendar.people.filter(person => requiredNights(person, calendar).includes(night)).length;
          const housed = calendar.assignments.filter(item => item.night === night).length;
          return { night, beds, needed, housed, balance: beds - needed };
        });
        const houses = booked.map(house => {
          const capacity = roomCapacity(house);
          const coveredNights = calendar.nights.filter(night => coversNight(house, night)).length;
          const occupied = calendar.assignments.filter(item => roomHouse.get(item.roomId) === house.id).length;
          const rate = capacity && coveredNights ? occupied / (capacity * coveredNights) : 0;
          return { house_id: house.id, name: house.name, capacity, occupied_nights: occupied, occupancy_rate: Math.round(rate * 100) / 100 };
        }).filter(house => house.capacity > 0).sort((a, b) => b.occupancy_rate - a.occupancy_rate);
        return { nights, fullest_houses: houses.slice(0, 3), emptiest_houses: [...houses].reverse().slice(0, 3), over_capacity_nights: nights.filter(item => item.balance < 0).map(item => item.night) };
      },
    },
  ];
};
