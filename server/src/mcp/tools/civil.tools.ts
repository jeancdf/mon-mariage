import { z } from 'zod';
import { CIVIL_AMBIANCES } from '../../civil/civil-room.entity';
import type { CivilRoom, CivilState, CivilStay } from '../../civil/civil.service';
import { McpToolError, zDate, zId, zText } from './tool-helpers';
import type { McpToolDefinition, McpToolDeps } from './tool.types';

const view = [{ section: 'housing' as const, level: 'view' as const }];
const edit = [{ section: 'housing' as const, level: 'edit' as const }];
const roomId = z.uuid();
const roomFields = z.object({
  building: zText(200).min(1), name: zText(200).min(1), floor: zText(200).optional(),
  bed_type: z.enum(['single', 'double']), beds: z.number().int().min(1).max(8), bedding: zText(200).optional(),
  ambiance: z.enum(['', ...CIVIL_AMBIANCES]).optional().describe('calme, bruyante, passage (pièce de passage) ou vide si inconnue'),
});
const localTime = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/, 'Format attendu : AAAA-MM-JJTHH:mm');

const roomOutput = ({ id, building, name, floor, bedType, beds, bedding, ambiance, photos }: CivilRoom) => ({
  id, building, name, floor, bed_type: bedType, beds, bedding, ambiance, capacity: beds * (bedType === 'double' ? 2 : 1),
  photo_count: photos.length,
});
const stayOutput = ({ personId, roomId, arrivalAt, departureAt, offsite }: CivilStay) => ({
  person_id: personId, room_id: roomId, arrival_at: arrivalAt, departure_at: departureAt, sleeps_offsite: offsite,
});
const roomInput = ({ bed_type, ...fields }: Partial<z.infer<typeof roomFields>>) =>
  bed_type === undefined ? fields : { ...fields, bedType: bed_type };

export const civilOutput = ({ venue, rooms, stays, people }: CivilState) => ({
  venue,
  rooms: rooms.map(roomOutput),
  stays: stays.map(stayOutput),
  people: people.map(({ id, firstName, lastName, isPlusOne, isKid, parentGuestId }) => ({
    id, first_name: firstName, last_name: lastName, is_plus_one: isPlusOne, is_kid: isKid, parent_guest_id: parentGuestId,
  })),
});

export const civilTools = ({ civil }: McpToolDeps): McpToolDefinition[] => [
  {
    name: 'civil_get_state', title: 'Consulter le mariage civil',
    description: 'Renvoie le lieu, les chambres par bâtiment avec leur capacité, les personnes et leurs séjours au mariage civil. Utiliser les identifiants retournés pour affecter une chambre ou préciser les horaires.',
    toolset: 'civil', mode: 'R', access: view, input: z.object({}),
    handler: async () => civilOutput(await civil.state()),
  },
  {
    name: 'civil_get_schedule', title: 'Consulter les arrivées et les départs du mariage civil',
    description: 'Liste les arrivées et départs renseignés par ordre chronologique (heure de Paris), éventuellement pour une seule journée.',
    toolset: 'civil', mode: 'R', access: view, input: z.object({ date: zDate.optional() }),
    handler: async ({ date }) => {
      const { people, rooms, stays } = await civil.state();
      const names = new Map(people.map(person => [person.id, `${person.firstName} ${person.lastName}`.trim()]));
      const roomNames = new Map(rooms.map(room => [room.id, `${room.building} · ${room.name}`]));
      const movements = stays.flatMap(stay => {
        const person = names.get(stay.personId);
        if (!person) return [];
        return ([['arrival', stay.arrivalAt], ['departure', stay.departureAt]] as const).flatMap(([kind, at]) =>
          at && (!date || date === at.slice(0, 10)) ? [{
            kind, at, person_id: stay.personId, person, room_id: stay.roomId, room: roomNames.get(stay.roomId ?? '') ?? null,
          }] : []);
      }).sort((a, b) => a.at.localeCompare(b.at) || a.person.localeCompare(b.person, 'fr'));
      return { movements };
    },
  },
  {
    name: 'civil_update_venue', title: 'Modifier le lieu du mariage civil',
    description: 'Modifie les champs fournis du lieu du mariage civil, dont les dates du séjour, la mairie, l’heure de la cérémonie, celle du cocktail et la date limite de réponse. Une chaîne vide efface le champ (sauf le nom).',
    toolset: 'civil', mode: 'W', access: edit, idempotent: true,
    input: z.object({
      name: zText(200).min(1).optional(), address: zText(500).optional(), notes: zText(5000).optional(),
      starts_on: zDate.or(z.literal('')).optional().describe('Premier jour du séjour, AAAA-MM-JJ.'),
      ends_on: zDate.or(z.literal('')).optional().describe('Dernier jour du séjour, AAAA-MM-JJ.'),
      town_hall: zText(200).optional().describe('Lieu de la cérémonie tel que les invités le lisent, ex. « Mairie de Sens ».'),
      ceremony_time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).or(z.literal('')).optional().describe('Heure de la cérémonie, HH:MM.'),
      cocktail_time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).or(z.literal('')).optional().describe('Début du cocktail sur le lieu, HH:MM.'),
      rsvp_deadline: zDate.or(z.literal('')).optional().describe('Date limite de réponse à l’invitation, AAAA-MM-JJ.'),
    }),
    handler: async ({ starts_on, ends_on, town_hall, ceremony_time, cocktail_time, rsvp_deadline, ...args }, ctx) => {
      const changes = {
        ...args, startsOn: starts_on, endsOn: ends_on, townHall: town_hall, ceremonyTime: ceremony_time, cocktailTime: cocktail_time,
        rsvpDeadline: rsvp_deadline,
      };
      if (Object.values(changes).every(value => value === undefined)) {
        throw new McpToolError('Indiquez au moins un champ du lieu à modifier.');
      }
      const { venue } = await civil.updateVenue(changes);
      ctx.audit.after = venue;
      return { venue };
    },
  },
  {
    name: 'civil_create_room', title: 'Créer une chambre pour le mariage civil',
    description: 'Ajoute une chambre dans un bâtiment du lieu civil. La capacité dépend du nombre de lits et du type de lit (single ou double).',
    toolset: 'civil', mode: 'W', access: edit, idempotencyKey: true, input: roomFields,
    handler: async ({ idempotency_key: _key, ...fields }, ctx) => {
      const room = roomOutput(await civil.createRoomRecord(roomInput(fields)));
      ctx.audit.entityIds.push(room.id);
      ctx.audit.after = room;
      return { room };
    },
  },
  {
    name: 'civil_update_room', title: 'Modifier une chambre du mariage civil',
    description: 'Modifie les champs fournis d’une chambre. La capacité doit suffire pour les occupants actuels.',
    toolset: 'civil', mode: 'W', access: edit, idempotent: true, input: roomFields.partial().extend({ room_id: roomId }),
    handler: async ({ room_id, ...fields }, ctx) => {
      if (!Object.keys(fields).length) throw new McpToolError('Indiquez au moins un champ de la chambre à modifier.');
      const { rooms } = await civil.updateRoom(room_id, roomInput(fields));
      const found = rooms.find(item => item.id === room_id);
      if (!found) throw new McpToolError('Chambre introuvable.');
      const room = roomOutput(found);
      ctx.audit.entityIds.push(room_id);
      ctx.audit.after = room;
      return { room };
    },
  },
  {
    name: 'civil_delete_room', title: 'Supprimer une chambre du mariage civil',
    description: 'Après confirmation, supprime la chambre. Les occupants perdent leur affectation et conservent leurs horaires.',
    toolset: 'civil', mode: 'D', access: edit, input: z.object({ room_id: roomId }),
    preview: async ({ room_id }) => {
      const { rooms, stays } = await civil.state();
      const room = rooms.find(item => item.id === room_id);
      if (!room) throw new McpToolError('Chambre introuvable.');
      const occupants = stays.filter(stay => stay.roomId === room_id).length;
      return { summary: `Supprimer « ${room.building} · ${room.name} » libère ${occupants} occupant(s). Leurs horaires sont conservés.`,
        impact: { room_id, occupants } };
    },
    handler: async ({ room_id }, ctx) => {
      await civil.deleteRoom(room_id);
      ctx.audit.entityIds.push(room_id);
      return { deleted_room_id: room_id };
    },
  },
  {
    name: 'civil_set_stay', title: 'Modifier un séjour au mariage civil',
    description: 'Affecte ou déplace une personne pour tout son séjour et précise son arrivée ou son départ (heure locale AAAA-MM-JJTHH:mm). sleeps_offsite: true pour une personne invitée qui dort chez elle (elle perd sa chambre). Un champ omis est conservé, null l’efface. Tout retirer supprime le séjour après confirmation.',
    toolset: 'civil', mode: 'D', access: edit, idempotent: true,
    input: z.object({
      person_id: zId, room_id: roomId.nullable().optional(), arrival_at: localTime.nullable().optional(), departure_at: localTime.nullable().optional(),
      sleeps_offsite: z.boolean().optional(),
    }),
    needsConfirmation: async ({ person_id, room_id, arrival_at, departure_at, sleeps_offsite }) => {
      const { stays } = await civil.state();
      const current = stays.find(item => item.personId === person_id);
      if (!current) return false;
      const nextRoomId = room_id !== undefined ? room_id : current.roomId;
      const nextArrivalAt = arrival_at !== undefined ? arrival_at : current.arrivalAt;
      const nextDepartureAt = departure_at !== undefined ? departure_at : current.departureAt;
      const nextOffsite = sleeps_offsite !== undefined ? sleeps_offsite : room_id ? false : current.offsite;
      return nextRoomId === null && nextArrivalAt === null && nextDepartureAt === null && !nextOffsite;
    },
    preview: async ({ person_id }) => {
      const { people, stays } = await civil.state();
      if (!people.some(person => person.id === person_id)) throw new McpToolError('Personne introuvable.');
      const stay = stays.find(item => item.personId === person_id);
      return { summary: 'Retirer la chambre, l’arrivée et le départ de cette personne.', impact: { stay: stay ? stayOutput(stay) : null } };
    },
    handler: async ({ person_id, room_id, arrival_at, departure_at, sleeps_offsite }, ctx) => {
      const patch = {
        ...(room_id !== undefined && { roomId: room_id }),
        ...(arrival_at !== undefined && { arrivalAt: arrival_at }),
        ...(departure_at !== undefined && { departureAt: departure_at }),
        ...(sleeps_offsite !== undefined && { offsite: sleeps_offsite }),
      };
      if (!Object.keys(patch).length) throw new McpToolError('Indiquez la chambre, l’arrivée ou le départ à modifier.');
      const { stays } = await civil.saveStay(person_id, patch);
      const saved = stays.find(stay => stay.personId === person_id);
      const stay = saved ? stayOutput(saved) : null;
      ctx.audit.entityIds.push(person_id);
      ctx.audit.after = stay;
      return { person_id, stay };
    },
  },
];
