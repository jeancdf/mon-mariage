import { z } from 'zod';
import { GuestEntity, Kid } from '../../guests/guest.entity';
import { guestPeople } from '../../guests/guest-people';
import type { GuestPlacements } from '../../guests/guests.service';
import { McpToolError, paginate, zCursor, zId, zLimit, zText } from './tool-helpers';
import type { McpCallContext, McpToolDefinition, McpToolDeps } from './tool.types';

const rsvpEnum = z.enum(['confirmed', 'pending', 'declined']);
const categoryEnum = z.enum(['maries', 'famille-moi', 'famille-elle', 'amis', 'amis-moi', 'amis-elle', 'temoins', 'temoins-moi', 'temoins-elle', 'enfants'])
  .describe("famille-moi / temoins-moi / amis-moi = côté de Jean (J), famille-elle / temoins-elle / amis-elle = côté d'Alice (A), amis / temoins = côté pas encore choisi, maries = Jean et Alice (réservé, ni création ni suppression)");
const eventEnum = z.enum(['rehearsal', 'ceremony', 'dinner']);
const roleEnum = z.enum(['parent', 'sibling', 'witness', 'friend_cousin', 'other']);
const kidAge = z.number().int().min(0).max(17);

const kidInput = z.object({
  id: zId.optional(),
  name: zText(100).min(1),
  age: kidAge,
  rsvp: rsvpEnum.optional(),
}).strict();

const guestFields = {
  first_name: zText(100).min(1),
  last_name: zText(100),
  email: zText(200),
  category: categoryEnum,
  rsvp: rsvpEnum,
  has_plus_one: z.boolean(),
  plus_one_name: zText(100),
  plus_one_rsvp: rsvpEnum,
  dietary: zText(500),
  events: z.array(eventEnum).max(3),
  transport: zText(200),
  needs_housing: z.boolean(),
  notes: zText(2000),
  organization_role: roleEnum,
  invited_religious: z.boolean(),
  invited_civil: z.boolean(),
  civil_rsvp: rsvpEnum,
  civil_plus_one_rsvp: rsvpEnum,
};

const FIELD_MAP: Record<string, string> = {
  first_name: 'firstName', last_name: 'lastName', email: 'email', category: 'category', rsvp: 'rsvp',
  has_plus_one: 'hasPlusOne', plus_one_name: 'plusOneName', plus_one_rsvp: 'plusOneRsvp', dietary: 'dietary',
  events: 'events', transport: 'transport', needs_housing: 'needsHousing', notes: 'notes', organization_role: 'organizationRole',
  invited_religious: 'invitedReligious', invited_civil: 'invitedCivil', civil_rsvp: 'civilRsvp', civil_plus_one_rsvp: 'civilPlusOneRsvp',
};

const ACCOUNT_ROLES = ['parent', 'sibling', 'witness'];

const norm = (value: string): string => value.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
const fullName = (guest: Pick<GuestEntity, 'firstName' | 'lastName'>): string => `${guest.firstName} ${guest.lastName}`.trim();

const plural = (count: number, singular: string, pluralForm = `${singular}s`) => `${count} ${count > 1 ? pluralForm : singular}`;

const summary = (guest: GuestEntity) => ({
  id: guest.id,
  first_name: guest.firstName,
  last_name: guest.lastName,
  email: guest.email,
  organization_role: guest.organizationRole,
  category: guest.category,
  rsvp: guest.rsvp,
  has_plus_one: guest.hasPlusOne,
  plus_one_name: guest.plusOneName,
  plus_one_rsvp: guest.hasPlusOne ? guest.plusOneRsvp : null,
  kids: (guest.kids ?? []).map(kid => ({ id: kid.id, name: kid.name, age: kid.age, rsvp: kid.rsvp ?? 'pending', civil_rsvp: kid.civilRsvp ?? 'pending' })),
  invited_religious: guest.invitedReligious !== false,
  invited_civil: Boolean(guest.invitedCivil),
  civil_rsvp: guest.invitedCivil ? guest.civilRsvp : null,
  civil_plus_one_rsvp: guest.invitedCivil && guest.hasPlusOne ? guest.civilPlusOneRsvp : null,
  dietary: guest.dietary,
  events: guest.events,
  transport: guest.transport,
  needs_housing: guest.needsHousing,
  notes: guest.notes,
  has_invite_link: Boolean(guest.inviteToken),
  invitation_sent: Boolean(guest.invitationSent),
});

const listItem = (guest: GuestEntity) => ({
  id: guest.id,
  name: fullName(guest),
  category: guest.category,
  invited_religious: guest.invitedReligious !== false,
  invited_civil: Boolean(guest.invitedCivil),
  people: guestPeople(guest).map(person => ({ id: person.id, name: `${person.firstName} ${person.lastName}`.trim(), rsvp: person.rsvp })),
  events: guest.events,
  needs_housing: guest.needsHousing,
  has_invite_link: Boolean(guest.inviteToken),
  invitation_sent: Boolean(guest.invitationSent),
});

type Tally = { confirmed: number; pending: number; declined: number; total: number };
const tally = (rsvps: string[]): Tally => {
  const result: Tally = { confirmed: 0, pending: 0, declined: 0, total: rsvps.length };
  for (const rsvp of rsvps) if (rsvp === 'confirmed' || rsvp === 'pending' || rsvp === 'declined') result[rsvp] += 1;
  return result;
};

const levenshtein = (a: string, b: string): number => {
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    const current = [i];
    for (let j = 1; j <= b.length; j += 1) {
      current[j] = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    previous = current;
  }
  return previous[b.length];
};

const countsFor = (placed: GuestPlacements, personId: string) => ({
  nights: placed.rooms.filter(item => item.personId === personId).length,
  seats: placed.tables.filter(item => item.personId === personId).length,
  presences: placed.presences.filter(id => id === personId).length,
  stays: placed.stays.filter(item => item.personId === personId).length,
  civilStays: placed.civilStays.filter(id => id === personId).length,
});

const placementText = (counts: ReturnType<typeof countsFor>, includeStayAndPresence: boolean): string => {
  const parts = [
    counts.nights ? plural(counts.nights, 'nuit de chambre', 'nuits de chambre') : '',
    counts.seats ? plural(counts.seats, 'place à table', 'places à table') : '',
    includeStayAndPresence && counts.presences ? plural(counts.presences, 'présence (semaines finales)', 'présences (semaines finales)') : '',
    includeStayAndPresence && counts.stays ? plural(counts.stays, 'séjour', 'séjours') : '',
    includeStayAndPresence && counts.civilStays ? plural(counts.civilStays, 'séjour au mariage civil', 'séjours au mariage civil') : '',
  ].filter(Boolean);
  return parts.join(', ');
};

const totalCounts = (placed: GuestPlacements) => ({
  room_nights: placed.rooms.length,
  seats: placed.tables.length,
  presences: placed.presences.length,
  stays: placed.stays.length,
  civil_stays: placed.civilStays.length,
});

type GuestInputArgs = Record<string, any>;

const toInput = (args: GuestInputArgs): Record<string, unknown> => {
  const input: Record<string, unknown> = {};
  for (const [key, field] of Object.entries(FIELD_MAP)) if (args[key] !== undefined) input[field] = args[key];
  if (args.kids !== undefined) {
    input.kids = (args.kids as z.infer<typeof kidInput>[]).map(kid => ({ id: kid.id, name: kid.name, age: kid.age, rsvp: kid.rsvp }));
  }
  return input;
};

const accountEffect = (guest: GuestEntity, previous?: GuestEntity): string[] => {
  if (!guest.email || !ACCOUNT_ROLES.includes(guest.organizationRole)) return [];
  if (previous && previous.email === guest.email && previous.organizationRole === guest.organizationRole) return [];
  return [`Un compte invité en attente d'activation est créé ou synchronisé pour ${guest.email} (rôle ${guest.organizationRole}).`];
};

/** Side effects of a household write, from what was attached to its people before the write. */
const changeEffects = (before: GuestEntity, after: GuestEntity, placed: GuestPlacements): string[] => {
  const effects: string[] = [];
  const now = new Map(guestPeople(after).map(person => [person.id, person]));
  for (const person of guestPeople(before)) {
    const name = `${person.firstName} ${person.lastName}`.trim();
    const current = now.get(person.id);
    const counts = countsFor(placed, person.id);
    if (!current) {
      const text = placementText(counts, true);
      effects.push(`${name} retiré(e) du foyer${text ? ` : ${text} supprimé(s)` : ' (aucun placement à libérer)'}.`);
    } else if (current.rsvp === 'declined' && person.rsvp !== 'declined') {
      const text = placementText(counts, false);
      effects.push(`RSVP décliné pour ${name}${text ? ` : ${text} libéré(es)` : ' : aucune chambre ni table à libérer'} (séjour et présence conservés).`);
    }
  }
  return effects;
};

type ImportRow = GuestInputArgs;

const importSchema = z.object({
  guests: z.array(z.object({ id: zId.optional(), ...Object.fromEntries(Object.entries(guestFields).map(([key, schema]) => [key, schema.optional()])), kids: z.array(kidInput).max(20).optional() })
    .strict()).min(1).max(500),
  dry_run: z.boolean().default(true),
});

export const guestsTools = (deps: McpToolDeps): McpToolDefinition[] => {
  const guestsService = deps.guests;

  const loadGuest = async (id: string): Promise<GuestEntity> => {
    const guest = (await guestsService.findAll()).find(item => item.id === id);
    if (!guest) throw new McpToolError('Foyer introuvable : vérifiez guest_id (voir guests_list).');
    return guest;
  };

  const placementsOf = (guest: GuestEntity, withAccount = false) =>
    guestsService.placementsFor(guestsService.guestPersonIds(guest), withAccount ? guest.id : undefined);

  /** Runs one household write, auditing before/after and describing its side effects. */
  const mutate = async (ctx: McpCallContext, id: string, work: (before: GuestEntity) => Promise<GuestEntity>, extra: string[] = []) => {
    const before = await loadGuest(id);
    const placed = await placementsOf(before);
    const after = await work(before);
    ctx.audit.entityIds.push(id);
    ctx.audit.before = summary(before);
    ctx.audit.after = summary(after);
    return { before, after, effects: [...changeEffects(before, after, placed), ...accountEffect(after, before), ...extra] };
  };

  const resolvePerson = async (personId: string) => {
    const guests = await guestsService.findAll();
    for (const guest of guests) {
      if (guest.id === personId) return { guest, kind: 'household' as const };
      if (personId === guestsService.plusOneGuestId(guest.id)) return { guest, kind: 'plus_one' as const };
      if ((guest.kids ?? []).some(kid => kid.id === personId)) return { guest, kind: 'kid' as const };
    }
    throw new McpToolError('Personne introuvable : person_id doit être l\'id du foyer, `<id>__plus_one` ou l\'id d\'un enfant (voir guests_get).');
  };

  /** Builds service inputs from import rows; kids of an existing household are merged, never dropped. */
  const importInputs = (rows: ImportRow[], existing: Map<string, GuestEntity>) => rows.map((row, index) => {
    const label = `Ligne ${index + 1}`;
    const input = toInput(row);
    if (row.id) {
      const current = existing.get(row.id);
      if (!current) throw new McpToolError(`${label} : le foyer ${row.id} n'existe pas (un nouveau foyer s'importe sans id).`);
      input.id = row.id;
      if (row.kids !== undefined) {
        const kids: Partial<Kid>[] = current.kids.map(kid => ({ ...kid }));
        for (const provided of row.kids as z.infer<typeof kidInput>[]) {
          const match = kids.find(kid => (provided.id && kid.id === provided.id) || (!provided.id && norm(kid.name ?? '') === norm(provided.name)));
          if (match) Object.assign(match, { name: provided.name, age: provided.age, ...(provided.rsvp ? { rsvp: provided.rsvp } : {}) });
          else kids.push({ ...(provided.id ? { id: provided.id } : {}), name: provided.name, age: provided.age, rsvp: provided.rsvp });
        }
        input.kids = kids;
      }
    } else if (!row.first_name) {
      throw new McpToolError(`${label} : le prénom est obligatoire pour créer un foyer.`);
    }
    return input;
  });

  const runImport = async (args: z.infer<typeof importSchema>, dryRun: boolean) => {
    const before = await guestsService.findAll();
    const byId = new Map(before.map(guest => [guest.id, guest]));
    const inputs = importInputs(args.guests, byId);
    const result = await guestsService.importBatch(inputs as never[], dryRun);
    const known = new Set(before.map(guest => norm(fullName(guest))));
    const warnings: string[] = [];
    for (const guest of result.created) {
      const key = norm(fullName(guest));
      if (known.has(key)) warnings.push(`« ${fullName(guest)} » existe déjà : vérifiez qu'il ne s'agit pas d'un doublon (guests_find_duplicates).`);
      known.add(key);
    }
    return {
      dry_run: dryRun,
      created_count: result.created.length,
      updated_count: result.updated.length,
      deleted_count: 0,
      untouched_count: before.length - result.updated.length,
      created: result.created.map(guest => ({ ...(dryRun ? {} : { id: guest.id }), name: fullName(guest) })),
      updated: result.updated.map(guest => {
        const previous = summary(byId.get(guest.id)!) as Record<string, unknown>;
        const next = summary(guest) as Record<string, unknown>;
        return { id: guest.id, name: fullName(guest), changed_fields: Object.keys(next).filter(key => JSON.stringify(next[key]) !== JSON.stringify(previous[key])) };
      }),
      warnings,
    };
  };

  const dietaryItems = (text: string) => text.split(/[,;\n]+/).map(item => item.trim()).filter(Boolean);

  return [
    {
      name: 'guests_list',
      title: 'Lister les invités',
      description: "Liste les foyers invités (compacts, avec le RSVP de chaque personne : invité, +1, enfants). Filtres : rsvp (au moins une personne du foyer a ce RSVP), category, needs_housing, event, invitation_sent (false = invitations à envoyer), text (nom, e-mail, +1, enfants). N'expose jamais le lien d'invitation (seulement has_invite_link). Chaîner avec guests_get pour le détail.",
      toolset: 'guests', mode: 'R',
      access: [{ section: 'guests', level: 'view' }],
      input: z.object({
        rsvp: rsvpEnum.optional(), category: categoryEnum.optional(), needs_housing: z.boolean().optional(),
        event: eventEnum.optional(), invitation_sent: z.boolean().optional(), text: zText(100).optional(), limit: zLimit, cursor: zCursor,
      }),
      handler: async args => {
        const text = args.text ? norm(args.text) : '';
        const guests = (await guestsService.findAll()).filter(guest => {
          if (args.category && guest.category !== args.category) return false;
          if (args.needs_housing !== undefined && Boolean(guest.needsHousing) !== args.needs_housing) return false;
          if (args.event && !guest.events.includes(args.event)) return false;
          if (args.invitation_sent !== undefined && Boolean(guest.invitationSent) !== args.invitation_sent) return false;
          if (args.rsvp && !guestPeople(guest).some(person => person.rsvp === args.rsvp)) return false;
          if (text) {
            const haystack = norm([guest.firstName, guest.lastName, guest.email, guest.plusOneName, ...(guest.kids ?? []).map(kid => kid.name)].join(' '));
            if (!haystack.includes(text)) return false;
          }
          return true;
        });
        const page = paginate(guests, args.limit, args.cursor);
        return { guests: page.items.map(listItem), total: page.total, next_cursor: page.next_cursor };
      },
    },
    {
      name: 'guests_get',
      title: 'Détail d’un foyer',
      description: "Détail d'un foyer : champs du foyer et, pour chaque personne (invité, +1, enfants, identifiants à utiliser comme person_id), RSVP, chambre par nuit et séjour (si le jeton a le droit hébergement) et table/place (si droit plan de table).",
      toolset: 'guests', mode: 'R',
      access: [{ section: 'guests', level: 'view' }],
      input: z.object({ guest_id: zId }),
      handler: async (args, ctx) => {
        const guest = await loadGuest(args.guest_id);
        const people = guestPeople(guest);
        const placed = await guestsService.placementsFor(people.map(person => person.id));
        const showHousing = ctx.can('housing', 'view');
        const showSeating = ctx.can('seating', 'view');
        return {
          guest: summary(guest),
          people: people.map(person => ({
            id: person.id,
            name: `${person.firstName} ${person.lastName}`.trim(),
            role: person.isKid ? 'enfant' : person.isPlusOne ? 'plus_un' : 'invite_principal',
            rsvp: person.rsvp,
            ...(showHousing ? {
              housing: {
                stay: placed.stays.filter(item => item.personId === person.id).map(item => ({ arrival_date: item.arrivalDate, departure_date: item.departureDate }))[0] ?? null,
                nights: placed.rooms.filter(item => item.personId === person.id).map(item => ({ night: item.night, room: item.room, house: item.house }))
                  .sort((a, b) => String(a.night).localeCompare(String(b.night))),
              },
            } : {}),
            ...(showSeating ? {
              seating: placed.tables.filter(item => item.personId === person.id).map(item => ({ table: item.table, seat: item.seat }))[0] ?? null,
            } : {}),
          })),
        };
      },
    },
    {
      name: 'guests_create',
      title: 'Créer un foyer invité',
      description: "Crée un foyer (invité principal, +1 et enfants optionnels). Réutilise la validation du service (e-mail, catégorie, âge des enfants 0-17). Un e-mail avec un rôle parent/sibling/witness crée ou synchronise un compte invité en attente (indiqué dans effects). Enchaîner avec guests_issue_invite_link pour envoyer le lien RSVP.",
      toolset: 'guests', mode: 'W', idempotencyKey: true,
      access: [{ section: 'guests', level: 'edit' }],
      input: z.object({
        first_name: guestFields.first_name, last_name: guestFields.last_name.optional(), email: guestFields.email.optional(),
        category: guestFields.category, rsvp: guestFields.rsvp.optional(), has_plus_one: guestFields.has_plus_one.optional(),
        plus_one_name: guestFields.plus_one_name.optional(), plus_one_rsvp: guestFields.plus_one_rsvp.optional(),
        kids: z.array(kidInput).max(20).optional(), dietary: guestFields.dietary.optional(), events: guestFields.events.optional(),
        transport: guestFields.transport.optional(), needs_housing: guestFields.needs_housing.optional(),
        notes: guestFields.notes.optional(), organization_role: guestFields.organization_role.optional(),
      }),
      handler: async (args, ctx) => {
        const created = await guestsService.create(toInput(args) as never);
        ctx.audit.entityIds.push(created.id);
        ctx.audit.after = summary(created);
        return { guest: summary(created), effects: accountEffect(created) };
      },
    },
    {
      name: 'guests_update',
      title: 'Modifier un foyer',
      description: "Modifie les champs d'un foyer (patch partiel). Les enfants se gèrent avec guests_add_kid / guests_remove_kid et le RSVP d'une personne avec guests_set_rsvp. Deux mariages : rsvp, plus_one_rsvp et les RSVP enfants sont ceux du religieux (juillet, invited_religious) ; civil_rsvp et civil_plus_one_rsvp ceux du civil (avril, invited_civil). Retirer invited_religious libère chambres et places à table ; retirer invited_civil supprime les séjours du mariage civil. Un RSVP décliné libère les chambres et places à table de la personne (séjour et présence conservés) ; retirer le +1 supprime ses placements, séjour et présence : tout est détaillé dans effects.",
      toolset: 'guests', mode: 'W', idempotent: true,
      access: [{ section: 'guests', level: 'edit' }],
      input: z.object({
        guest_id: zId,
        patch: z.object(Object.fromEntries(Object.entries(guestFields).map(([key, schema]) => [key, schema.optional()]))).strict()
          .refine(patch => Object.keys(patch).length > 0, 'patch ne doit pas être vide'),
      }),
      handler: async (args, ctx) => {
        const { after, effects } = await mutate(ctx, args.guest_id, () => guestsService.update(args.guest_id, toInput(args.patch) as never));
        return { guest: summary(after), effects };
      },
    },
    {
      name: 'guests_delete',
      title: 'Supprimer un foyer',
      description: "Supprime définitivement un foyer entier (invité, +1, enfants) avec ses chambres, places à table, présences et séjours ; invalide son lien d'invitation et désactive le compte lié. Irréversible : demande une confirmation avec un aperçu de l'impact. Pour un simple refus, préférer guests_set_rsvp.",
      toolset: 'guests', mode: 'D',
      access: [{ section: 'guests', level: 'edit' }],
      input: z.object({ guest_id: zId }),
      preview: async args => {
        const guest = await loadGuest(args.guest_id);
        const placed = await placementsOf(guest, true);
        const counts = totalCounts(placed);
        const people = guestPeople(guest).length;
        return {
          summary: `Supprimer le foyer ${fullName(guest)} (${plural(people, 'personne')}) retire ${plural(counts.room_nights, 'nuit de chambre', 'nuits de chambre')}, ${plural(counts.seats, 'place à table', 'places à table')}, ${plural(counts.presences, 'présence')} et ${plural(counts.stays, 'séjour')}${placed.account ? ' ; le compte lié sera désactivé et ses sessions révoquées' : ''}. Le lien d'invitation ne fonctionnera plus.`,
          impact: { people, ...counts, linked_account: placed.account ? placed.account.status : null, had_invite_link: Boolean(guest.inviteToken) },
        };
      },
      handler: async (args, ctx) => {
        const guest = await loadGuest(args.guest_id);
        const placed = await placementsOf(guest, true);
        await guestsService.delete(args.guest_id);
        ctx.audit.entityIds.push(args.guest_id);
        ctx.audit.before = summary(guest);
        const counts = totalCounts(placed);
        return {
          deleted: { id: guest.id, name: fullName(guest) },
          effects: [
            `Foyer supprimé : ${plural(counts.room_nights, 'nuit de chambre', 'nuits de chambre')}, ${plural(counts.seats, 'place à table', 'places à table')}, ${plural(counts.presences, 'présence')} et ${plural(counts.stays, 'séjour')} retirés.`,
            ...(placed.account ? ['Le compte lié est désactivé et ses sessions sont révoquées.'] : []),
          ],
        };
      },
    },
    {
      name: 'guests_set_rsvp',
      title: 'Définir le RSVP d’une personne',
      description: "Définit le RSVP d'une personne : person_id = id du foyer (invité principal), `<id>__plus_one` ou id d'un enfant (ids visibles dans guests_get). Un refus libère ses chambres et sa place à table (séjour et présence conservés), indiqué dans effects.",
      toolset: 'guests', mode: 'W', idempotent: true,
      access: [{ section: 'guests', level: 'edit' }],
      input: z.object({ person_id: zId, rsvp: rsvpEnum }),
      handler: async (args, ctx) => {
        const { guest, kind } = await resolvePerson(args.person_id);
        let patch: Record<string, unknown>;
        if (kind === 'household') patch = { rsvp: args.rsvp };
        else if (kind === 'plus_one') {
          if (!guest.hasPlusOne) throw new McpToolError("Ce foyer n'a pas d'accompagnant (+1).");
          patch = { plusOneRsvp: args.rsvp };
        } else patch = { kids: guest.kids.map(kid => kid.id === args.person_id ? { ...kid, rsvp: args.rsvp } : kid) };
        const { after, effects } = await mutate(ctx, guest.id, () => guestsService.update(guest.id, patch as never));
        return { guest: summary(after), person_id: args.person_id, rsvp: args.rsvp, effects };
      },
    },
    {
      name: 'guests_set_plus_one',
      title: 'Gérer l’accompagnant (+1)',
      description: "Ajoute ou retire l'accompagnant (+1) d'un foyer, avec son nom et son RSVP. Retirer le +1 supprime ses chambres, place à table, présence et séjour (détaillé dans effects).",
      toolset: 'guests', mode: 'W', idempotent: true,
      access: [{ section: 'guests', level: 'edit' }],
      input: z.object({ guest_id: zId, has_plus_one: z.boolean(), name: zText(100).optional(), rsvp: rsvpEnum.optional() }),
      handler: async (args, ctx) => {
        const patch: Record<string, unknown> = { hasPlusOne: args.has_plus_one };
        if (!args.has_plus_one) patch.plusOneName = '';
        else {
          if (args.name !== undefined) patch.plusOneName = args.name;
          if (args.rsvp !== undefined) patch.plusOneRsvp = args.rsvp;
        }
        const { after, effects } = await mutate(ctx, args.guest_id, () => guestsService.update(args.guest_id, patch as never));
        return { guest: summary(after), effects };
      },
    },
    {
      name: 'guests_add_kid',
      title: 'Ajouter un enfant',
      description: "Ajoute un enfant (0-17 ans) à un foyer ; retourne son kid_id utilisable comme person_id pour guests_set_rsvp, housing_assign_guest ou seating_assign_guest.",
      toolset: 'guests', mode: 'W', idempotencyKey: true,
      access: [{ section: 'guests', level: 'edit' }],
      input: z.object({ guest_id: zId, name: zText(100).min(1), age: kidAge, rsvp: rsvpEnum.optional() }),
      handler: async (args, ctx) => {
        const current = await loadGuest(args.guest_id);
        if (current.kids.some(kid => norm(kid.name) === norm(args.name))) throw new McpToolError(`Un enfant nommé « ${args.name} » existe déjà dans ce foyer.`);
        const { before, after, effects } = await mutate(ctx, args.guest_id, item => guestsService.update(args.guest_id, {
          kids: [...item.kids, { name: args.name, age: args.age, rsvp: args.rsvp }],
        } as never));
        const known = new Set(before.kids.map(kid => kid.id));
        return { guest: summary(after), kid_id: after.kids.find(kid => !known.has(kid.id))?.id ?? null, effects };
      },
    },
    {
      name: 'guests_remove_kid',
      title: 'Retirer un enfant',
      description: "Retire un enfant d'un foyer et supprime ses chambres, place à table, présence et séjour. Irréversible : demande une confirmation avec un aperçu. Pour un simple refus, préférer guests_set_rsvp.",
      toolset: 'guests', mode: 'D',
      access: [{ section: 'guests', level: 'edit' }],
      input: z.object({ guest_id: zId, kid_id: zId }),
      preview: async args => {
        const guest = await loadGuest(args.guest_id);
        const kid = guest.kids.find(item => item.id === args.kid_id);
        if (!kid) throw new McpToolError('Enfant introuvable dans ce foyer (ids visibles dans guests_get).');
        const counts = totalCounts(await guestsService.placementsFor([kid.id]));
        return {
          summary: `Retirer ${kid.name} du foyer ${fullName(guest)} supprime ${plural(counts.room_nights, 'nuit de chambre', 'nuits de chambre')}, ${plural(counts.seats, 'place à table', 'places à table')}, ${plural(counts.presences, 'présence')} et ${plural(counts.stays, 'séjour')}.`,
          impact: { kid: kid.name, ...counts },
        };
      },
      handler: async (args, ctx) => {
        const current = await loadGuest(args.guest_id);
        if (!current.kids.some(kid => kid.id === args.kid_id)) throw new McpToolError('Enfant introuvable dans ce foyer (ids visibles dans guests_get).');
        const { after, effects } = await mutate(ctx, args.guest_id, item => guestsService.update(args.guest_id, {
          kids: item.kids.filter(kid => kid.id !== args.kid_id),
        } as never));
        return { guest: summary(after), effects };
      },
    },
    {
      name: 'guests_import_batch',
      title: 'Importer des foyers (fusion)',
      description: "Importe jusqu'à 500 lignes en une transaction atomique : une ligne avec id met à jour ce foyer (id, lien d'invitation et placements conservés ; seuls les champs fournis changent ; les enfants fournis sont fusionnés, jamais retirés), une ligne sans id crée un foyer. Ne supprime JAMAIS les foyers absents du lot. dry_run vaut true par défaut : simule sans rien écrire (créations, mises à jour, champs modifiés, doublons probables). Avec dry_run=false, l'exécution demande une confirmation en deux temps.",
      toolset: 'guests', mode: 'D',
      access: [{ section: 'guests', level: 'edit' }],
      input: importSchema,
      needsConfirmation: args => args.dry_run === false,
      preview: async args => {
        const result = await runImport(args, true);
        return {
          summary: `Import de ${plural(args.guests.length, 'ligne')} : ${plural(result.created_count, 'création')}, ${plural(result.updated_count, 'mise à jour', 'mises à jour')}, aucune suppression (${plural(result.untouched_count, 'foyer')} inchangé${result.untouched_count > 1 ? 's' : ''}).`,
          impact: result,
        };
      },
      handler: async (args, ctx) => {
        const result = await runImport(args, args.dry_run);
        if (!args.dry_run) {
          const ids = [...result.created.map(item => (item as { id?: string }).id), ...result.updated.map(item => item.id)];
          ctx.audit.entityIds.push(...ids.filter((id): id is string => Boolean(id)));
          ctx.audit.after = { created: result.created_count, updated: result.updated_count };
        }
        return { ...result, effects: args.dry_run ? ['Simulation : rien n\'a été écrit.'] : ['Import appliqué en une transaction ; aucun foyer supprimé, ids et liens d\'invitation conservés.'] };
      },
    },
    {
      name: 'guests_issue_invite_link',
      title: 'Obtenir le lien RSVP',
      description: "Retourne le lien d'invitation RSVP (`/i/<token>`) d'un foyer, en le créant s'il n'existe pas ; un lien existant est renvoyé tel quel. Le jeton est un secret : ne le répétez qu'à la personne concernée. Une fois le lien envoyé au foyer, appeler guests_mark_invitation_sent. Pour invalider un lien déjà envoyé, utiliser guests_regenerate_invite_link.",
      toolset: 'guests', mode: 'W', idempotent: true,
      access: [{ section: 'guests', level: 'edit' }],
      input: z.object({ guest_id: zId }),
      handler: async (args, ctx) => {
        const guest = await loadGuest(args.guest_id);
        const { token } = await guestsService.issueInviteToken(args.guest_id, false);
        ctx.audit.entityIds.push(args.guest_id);
        return {
          guest_id: guest.id, name: fullName(guest), token, path: `/i/${token}`, created: !guest.inviteToken,
          effects: [guest.inviteToken ? 'Lien existant renvoyé.' : 'Nouveau lien créé.'],
        };
      },
    },
    {
      name: 'guests_mark_invitation_sent',
      title: 'Marquer l’invitation comme envoyée',
      description: "Note que le lien d'invitation a été envoyé au foyer (sent = true, par défaut) ou annule cette note (sent = false). La liste des invités affiche alors « En attente » au lieu de « Non envoyée » tant que le foyer n'a pas répondu. Les foyers restant à inviter : guests_list avec invitation_sent = false.",
      toolset: 'guests', mode: 'W', idempotent: true,
      access: [{ section: 'guests', level: 'edit' }],
      input: z.object({ guest_id: zId, sent: z.boolean().default(true) }),
      handler: async (args, ctx) => {
        const { after, effects } = await mutate(ctx, args.guest_id, () => guestsService.update(args.guest_id, { invitationSent: args.sent }));
        return { guest: summary(after), invitation_sent: Boolean(after.invitationSent), effects };
      },
    },
    {
      name: 'guests_regenerate_invite_link',
      title: 'Régénérer le lien RSVP',
      description: "Crée un nouveau lien d'invitation RSVP pour un foyer et invalide l'ancien (déjà envoyé à l'invité). Demande une confirmation. Le nouveau jeton est un secret.",
      toolset: 'guests', mode: 'D',
      access: [{ section: 'guests', level: 'edit' }],
      input: z.object({ guest_id: zId }),
      preview: async args => {
        const guest = await loadGuest(args.guest_id);
        return {
          summary: guest.inviteToken
            ? `Régénérer le lien de ${fullName(guest)} invalide le lien déjà envoyé : l'invité ne pourra plus répondre avec l'ancien lien.`
            : `${fullName(guest)} n'a pas encore de lien : un nouveau lien sera créé (aucun lien existant à invalider).`,
          impact: { had_invite_link: Boolean(guest.inviteToken) },
        };
      },
      handler: async (args, ctx) => {
        const guest = await loadGuest(args.guest_id);
        const { token } = await guestsService.issueInviteToken(args.guest_id, true);
        ctx.audit.entityIds.push(args.guest_id);
        return {
          guest_id: guest.id, name: fullName(guest), token, path: `/i/${token}`,
          effects: [guest.inviteToken ? "L'ancien lien est invalidé." : 'Nouveau lien créé.'],
        };
      },
    },
    {
      name: 'guests_rsvp_summary',
      title: 'Synthèse des RSVP',
      description: "Compte les personnes (invités, +1, enfants) par RSVP, avec adultes/enfants et besoin de couchage (par personne, hors refus). group_by : category (défaut), rsvp ou event (les personnes d'un foyer comptent pour chaque événement du foyer).",
      toolset: 'guests', mode: 'R',
      access: [{ section: 'guests', level: 'view' }],
      input: z.object({ group_by: z.enum(['category', 'rsvp', 'event']).default('category') }),
      handler: async args => {
        const guests = await guestsService.findAll();
        const people = guests.flatMap(guest => guestPeople(guest).map(person => ({ ...person, events: guest.events })));
        const groups: Record<string, string[]> = {};
        const add = (key: string, rsvp: string) => { (groups[key] ??= []).push(rsvp); };
        for (const person of people) {
          if (args.group_by === 'category') add(person.category, person.rsvp);
          else if (args.group_by === 'rsvp') add(person.rsvp, person.rsvp);
          else for (const event of person.events) add(event, person.rsvp);
        }
        const kids = people.filter(person => person.isKid);
        const adults = people.filter(person => !person.isKid);
        const housing = people.filter(person => person.needsHousing && person.rsvp !== 'declined');
        return {
          households: guests.length,
          people: tally(people.map(person => person.rsvp)),
          adults: tally(adults.map(person => person.rsvp)),
          kids: tally(kids.map(person => person.rsvp)),
          housing_requested: { confirmed: housing.filter(person => person.rsvp === 'confirmed').length, pending: housing.filter(person => person.rsvp === 'pending').length },
          group_by: args.group_by,
          groups: Object.fromEntries(Object.entries(groups).map(([key, rsvps]) => [key, tally(rsvps)])),
        };
      },
    },
    {
      name: 'guests_dietary_report',
      title: 'Régimes alimentaires',
      description: "Regroupe les régimes alimentaires saisis (texte libre normalisé : casse, accents, séparateurs , ; et retours à la ligne) avec le nombre de personnes et leurs noms, pour le traiteur. Le régime est saisi par foyer : il concerne toutes les personnes retenues du foyer. only_confirmed (défaut true) ne garde que les personnes confirmées.",
      toolset: 'guests', mode: 'R',
      access: [{ section: 'guests', level: 'view' }],
      input: z.object({ only_confirmed: z.boolean().default(true) }),
      handler: async args => {
        const groups = new Map<string, { label: string; households: Set<string>; names: string[] }>();
        for (const guest of await guestsService.findAll()) {
          const people = guestPeople(guest).filter(person => !args.only_confirmed || person.rsvp === 'confirmed');
          if (!people.length) continue;
          for (const item of dietaryItems(guest.dietary)) {
            const key = norm(item);
            const group = groups.get(key) ?? { label: item, households: new Set<string>(), names: [] };
            group.households.add(guest.id);
            group.names.push(...people.map(person => `${person.firstName} ${person.lastName}`.trim()));
            groups.set(key, group);
          }
        }
        const items = [...groups.values()].map(group => ({ diet: group.label, people_count: group.names.length, households: group.households.size, names: group.names }))
          .sort((a, b) => b.people_count - a.people_count || a.diet.localeCompare(b.diet));
        return { only_confirmed: args.only_confirmed, groups: items };
      },
    },
    {
      name: 'guests_find_duplicates',
      title: 'Doublons probables',
      description: "Repère les doublons probables parmi les foyers : même e-mail, même nom (accents/casse ignorés, nom et prénom inversés, une faute de frappe) ou +1 déjà invité comme foyer. Lecture seule ; corriger avec guests_update ou guests_delete.",
      toolset: 'guests', mode: 'R',
      access: [{ section: 'guests', level: 'view' }],
      input: z.object({ limit: zLimit, cursor: zCursor }),
      handler: async args => {
        const guests = await guestsService.findAll();
        const names = guests.map(guest => ({ guest, direct: norm(fullName(guest)), swapped: norm(`${guest.lastName} ${guest.firstName}`), plus: norm(guest.hasPlusOne ? guest.plusOneName : '') }));
        const pairs: { guests: { id: string; name: string }[]; reasons: string[] }[] = [];
        for (let i = 0; i < names.length; i += 1) {
          for (let j = i + 1; j < names.length; j += 1) {
            const a = names[i];
            const b = names[j];
            const reasons: string[] = [];
            if (a.guest.email && norm(a.guest.email) === norm(b.guest.email)) reasons.push('même e-mail');
            if (a.direct === b.direct) reasons.push('même nom');
            else if (a.direct === b.swapped) reasons.push('nom et prénom inversés');
            else if (a.direct.length >= 6 && Math.abs(a.direct.length - b.direct.length) <= 1 && levenshtein(a.direct, b.direct) <= 1) reasons.push('noms très proches');
            if (a.plus && a.plus === b.direct) reasons.push(`+1 de ${fullName(a.guest)} déjà invité comme foyer`);
            if (b.plus && b.plus === a.direct) reasons.push(`+1 de ${fullName(b.guest)} déjà invité comme foyer`);
            if (reasons.length) pairs.push({ guests: [a.guest, b.guest].map(guest => ({ id: guest.id, name: fullName(guest) })), reasons });
          }
        }
        const page = paginate(pairs, args.limit, args.cursor);
        return { duplicates: page.items, total: page.total, next_cursor: page.next_cursor };
      },
    },
  ];
};
