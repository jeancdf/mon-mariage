import { z } from 'zod';
import { guestPeople } from '../../guests/guest-people';
import type { Table } from '../../seating/seating.types';
import { FLOOR_HEIGHT, FLOOR_WIDTH } from '../../seating/seating.types';
import { McpToolError, newIdsAfter, paginate, zCursor, zId, zLimit } from './tool-helpers';
import type { McpToolDefinition, McpToolDeps } from './tool.types';

// Seats are 0-based in the service; the tools expose human places, numbered from 1.
const toPlace = (seat: number | null | undefined): number | null => (seat === null || seat === undefined ? null : seat + 1);

type Person = {
  id: string;
  name: string;
  rsvp: string;
  kind: 'adulte' | 'accompagnant' | 'enfant';
  dietary: string;
};

const loadPeople = async (deps: McpToolDeps): Promise<Map<string, Person>> => {
  const people = new Map<string, Person>();
  for (const guest of await deps.guests.findAll()) {
    for (const person of guestPeople(guest)) {
      people.set(person.id, {
        id: person.id,
        name: `${person.firstName} ${person.lastName}`.trim(),
        rsvp: person.rsvp,
        kind: person.isKid ? 'enfant' : person.isPlusOne ? 'accompagnant' : 'adulte',
        dietary: guest.dietary ?? '',
      });
    }
  }
  return people;
};

const nameOf = (people: Map<string, Person>, id: string): string => people.get(id)?.name ?? id;

const placeOf = (tables: Table[], personId: string): { table: Table; seat: number } | null => {
  for (const table of tables) {
    const found = table.assignments.find(assignment => assignment.guestId === personId);
    if (found) return { table, seat: found.seat };
  }
  return null;
};

const compactTable = (table: Table, people: Map<string, Person>) => ({
  id: table.id,
  name: table.name,
  seats: table.seats,
  free_seats: table.seats - table.assignments.length,
  x: table.x,
  y: table.y,
  rotation: table.rotation,
  guests: table.assignments.map(assignment => ({
    seat: toPlace(assignment.seat),
    person_id: assignment.guestId,
    name: nameOf(people, assignment.guestId),
    rsvp: people.get(assignment.guestId)?.rsvp ?? null,
  })),
});

const findTable = (tables: Table[], id: string): Table => {
  const table = tables.find(item => item.id === id);
  if (!table) throw new McpToolError('Table introuvable : vérifiez table_id avec seating_get_plan.');
  return table;
};

const seatingInput = z.number().int().min(1).max(40).describe('Numéro de place à la table, à partir de 1');

const csvCell = (value: string | number): string => {
  const text = String(value);
  return /[;"\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

const bulkInput = z.object({
  assignments: z.array(z.object({
    person_id: zId,
    table_id: zId,
    seat: seatingInput.optional(),
  }).strict()).min(1).max(250),
  dry_run: z.boolean().default(false),
}).strict();

const RSVP_LABELS: Record<string, string> = { confirmed: 'confirmé', pending: 'en attente', declined: 'décliné' };

const seatingTools = (deps: McpToolDeps): McpToolDefinition[] => [
  {
    name: 'seating_get_plan',
    title: 'Plan de table',
    description: "Retourne les tables (position sur un plan de 1400×900, rotation, nombre de places) et les invités assis à chaque place, avec leur nom. Les numéros de place commencent à 1. Enchaîner avec seating_list_unseated pour voir qui n'a pas de place.",
    toolset: 'seating',
    mode: 'R',
    access: [{ section: 'seating', level: 'view' }],
    input: z.object({}).strict(),
    handler: async () => {
      const [tables, people] = await Promise.all([deps.seating.findAll(), loadPeople(deps)]);
      const seated = tables.reduce((sum, table) => sum + table.assignments.length, 0);
      return {
        floor: { width: FLOOR_WIDTH, height: FLOOR_HEIGHT },
        tables: tables.map(table => compactTable(table, people)),
        totals: { tables: tables.length, seats: tables.reduce((sum, table) => sum + table.seats, 0), seated },
      };
    },
  },
  {
    name: 'seating_create_table',
    title: 'Créer une table',
    description: "Ajoute une table rectangulaire (2 à 40 places) sur le plan. x et y (0–1400, 0–900) sont optionnels : par défaut la table est posée au centre. Enchaîner avec seating_assign_guest ou seating_bulk_assign pour placer les invités.",
    toolset: 'seating',
    mode: 'W',
    access: [{ section: 'seating', level: 'edit' }],
    idempotencyKey: true,
    input: z.object({
      name: z.string().trim().min(1).max(80),
      seats: z.number().int().min(2).max(40),
      x: z.number().min(0).max(FLOOR_WIDTH).optional(),
      y: z.number().min(0).max(FLOOR_HEIGHT).optional(),
    }).strict(),
    handler: async (args, ctx) => {
      const before = await deps.seating.findAll();
      const after = await deps.seating.createTable({ name: args.name, seats: args.seats, x: args.x, y: args.y });
      const createdIds = new Set(newIdsAfter(before, after));
      const created = after.find(table => createdIds.has(table.id) && table.name === args.name && table.seats === args.seats)
        ?? after.find(table => createdIds.has(table.id));
      if (!created) throw new McpToolError('La table créée est introuvable.');
      ctx.audit.entityIds.push(created.id);
      ctx.audit.after = created;
      return { table: compactTable(created, new Map()), effects: [`Table « ${args.name} » créée avec ${args.seats} places.`] };
    },
  },
  {
    name: 'seating_update_table',
    title: 'Modifier une table',
    description: "Renomme, redimensionne, déplace ou fait pivoter une table (champs optionnels, au moins un). Réduire le nombre de places en dessous du nombre d'invités assis est refusé : déplacer d'abord des invités avec seating_assign_guest.",
    toolset: 'seating',
    mode: 'W',
    access: [{ section: 'seating', level: 'edit' }],
    idempotent: true,
    input: z.object({
      table_id: zId,
      name: z.string().trim().min(1).max(80).optional(),
      seats: z.number().int().min(2).max(40).optional(),
      x: z.number().min(0).max(FLOOR_WIDTH).optional(),
      y: z.number().min(0).max(FLOOR_HEIGHT).optional(),
      rotation: z.number().min(0).max(359).optional(),
    }).strict(),
    handler: async (args, ctx) => {
      if ([args.name, args.seats, args.x, args.y, args.rotation].every(value => value === undefined)) {
        throw new McpToolError('Indiquez au moins un champ à modifier.');
      }
      const before = findTable(await deps.seating.findAll(), args.table_id);
      const after = (await deps.seating.updateTable(args.table_id, {
        name: args.name, seats: args.seats, x: args.x, y: args.y, rotation: args.rotation,
      })).find(table => table.id === args.table_id);
      if (!after) throw new McpToolError('Table introuvable après mise à jour.');
      ctx.audit.entityIds.push(args.table_id);
      ctx.audit.before = before;
      ctx.audit.after = after;
      const people = await loadPeople(deps);
      const effects: string[] = [];
      if (after && before.seats !== after.seats) effects.push(`Nombre de places : ${before.seats} → ${after.seats}.`);
      for (const assignment of after?.assignments ?? []) {
        const old = before.assignments.find(item => item.guestId === assignment.guestId);
        if (old && old.seat !== assignment.seat) {
          effects.push(`${nameOf(people, assignment.guestId)} déplacé de la place ${toPlace(old.seat)} à la place ${toPlace(assignment.seat)}.`);
        }
      }
      return { table: after ? compactTable(after, people) : null, effects };
    },
  },
  {
    name: 'seating_delete_table',
    title: 'Supprimer une table',
    description: "Supprime une table. Les invités qui y étaient assis redeviennent sans place (aucun invité n'est supprimé). Action à confirmer : l'aperçu liste les invités concernés.",
    toolset: 'seating',
    mode: 'D',
    access: [{ section: 'seating', level: 'edit' }],
    input: z.object({ table_id: zId }).strict(),
    preview: async args => {
      const [tables, people] = await Promise.all([deps.seating.findAll(), loadPeople(deps)]);
      const table = findTable(tables, args.table_id);
      const names = table.assignments.map(assignment => nameOf(people, assignment.guestId));
      return {
        summary: `Supprimer la table « ${table.name} » (${table.seats} places) rend ${names.length} invité(s) sans place.`,
        impact: { table: table.name, unseated_guests: names },
      };
    },
    handler: async (args, ctx) => {
      const people = await loadPeople(deps);
      const table = findTable(await deps.seating.findAll(), args.table_id);
      await deps.seating.deleteTable(args.table_id);
      ctx.audit.entityIds.push(args.table_id);
      ctx.audit.before = table;
      return {
        deleted: { id: table.id, name: table.name },
        effects: [`Table « ${table.name} » supprimée : ${table.assignments.length} invité(s) sans place (${table.assignments.map(item => nameOf(people, item.guestId)).join(', ') || 'aucun'}).`],
      };
    },
  },
  {
    name: 'seating_assign_guest',
    title: 'Placer un invité',
    description: "Place une personne (id de foyer, `<id>__plus_one` ou id d'enfant) à une table, ou la retire du plan avec table_id = null. Sans `seat`, la première place libre est prise. Si la place demandée est occupée, les deux personnes échangent leur place (indiqué dans effects). Une personne ayant décliné est refusée. Enchaîner avec seating_get_plan pour vérifier.",
    toolset: 'seating',
    mode: 'W',
    access: [{ section: 'seating', level: 'edit' }],
    idempotent: true,
    input: z.object({
      person_id: zId,
      table_id: zId.nullable(),
      seat: seatingInput.optional(),
    }).strict(),
    handler: async (args, ctx) => {
      const [before, people] = await Promise.all([deps.seating.findAll(), loadPeople(deps)]);
      const name = nameOf(people, args.person_id);
      const previous = placeOf(before, args.person_id);
      ctx.audit.entityIds.push(args.person_id);
      ctx.audit.before = previous && { table_id: previous.table.id, seat: toPlace(previous.seat) };
      if (args.table_id === null) {
        await deps.seating.assignGuest(args.person_id, null);
        ctx.audit.after = null;
        return { person: { id: args.person_id, name }, table: null, effects: [previous ? `${name} retiré(e) de la table « ${previous.table.name} ».` : `${name} n'avait pas de table.`] };
      }
      const target = findTable(before, args.table_id);
      if (args.seat !== undefined && args.seat > target.seats) {
        throw new McpToolError(`La table « ${target.name} » n'a que ${target.seats} places : choisissez une place de 1 à ${target.seats}.`);
      }
      const after = await deps.seating.assignGuest(args.person_id, args.table_id, args.seat === undefined ? undefined : args.seat - 1);
      const now = placeOf(after, args.person_id);
      if (!now || now.table.id !== args.table_id) {
        throw new McpToolError(`La table « ${target.name} » est complète : rien n'a été modifié.`);
      }
      ctx.audit.after = { table_id: now.table.id, seat: toPlace(now.seat) };
      const effects = [`${name} placé(e) à la table « ${now.table.name} », place ${toPlace(now.seat)}.`];
      for (const table of after) {
        for (const assignment of table.assignments) {
          if (assignment.guestId === args.person_id) continue;
          const old = placeOf(before, assignment.guestId);
          if (old && (old.table.id !== table.id || old.seat !== assignment.seat)) {
            effects.push(`Échange de places : ${nameOf(people, assignment.guestId)} passe à la table « ${table.name} », place ${toPlace(assignment.seat)}.`);
          }
        }
      }
      return { person: { id: args.person_id, name }, table: { id: now.table.id, name: now.table.name }, seat: toPlace(now.seat), effects };
    },
  },
  {
    name: 'seating_bulk_assign',
    title: 'Placer plusieurs invités',
    description: "Place jusqu'à 250 personnes en une seule opération atomique : si une affectation échoue (personne inconnue ou déclinée, table introuvable ou complète), rien n'est modifié et l'erreur indique l'affectation fautive. Les affectations sont appliquées dans l'ordre ; une place occupée provoque l'échange avec l'occupant. Utiliser dry_run = true pour simuler (rien n'est écrit) avant d'appliquer.",
    toolset: 'seating',
    mode: 'W',
    access: [{ section: 'seating', level: 'edit' }],
    input: bulkInput,
    handler: async (args: z.infer<typeof bulkInput>, ctx) => {
      const ids = args.assignments.map(item => item.person_id);
      const duplicate = ids.find((id, index) => ids.indexOf(id) !== index);
      if (duplicate) throw new McpToolError(`La personne ${duplicate} apparaît plusieurs fois dans le lot.`);
      const [before, people] = await Promise.all([deps.seating.findAll(), loadPeople(deps)]);
      for (const [index, item] of args.assignments.entries()) {
        const table = before.find(candidate => candidate.id === item.table_id);
        if (!table) {
          throw new McpToolError(`Affectation ${index + 1} (${item.person_id}) : table introuvable (${item.table_id}).`);
        }
        if (item.seat !== undefined && item.seat > table.seats) {
          throw new McpToolError(`Affectation ${index + 1} (${item.person_id}) : la table « ${table.name} » n'a que ${table.seats} places.`);
        }
      }
      const { results } = await deps.seating.bulkAssignGuests(
        args.assignments.map(item => ({ guestId: item.person_id, tableId: item.table_id, seat: item.seat === undefined ? undefined : item.seat - 1 })),
        args.dry_run,
      );
      const tableName = (id: string) => before.find(table => table.id === id)?.name ?? id;
      const details = results.map(result => ({
        person_id: result.guestId,
        name: nameOf(people, result.guestId),
        table_id: result.tableId,
        table: tableName(result.tableId),
        seat: toPlace(result.seat),
        previous: result.previous && { table: tableName(result.previous.tableId), seat: toPlace(result.previous.seat) },
        swapped_with: result.swapped && {
          person_id: result.swapped.guestId,
          name: nameOf(people, result.swapped.guestId),
          now_at: { table: tableName(result.swapped.tableId), seat: toPlace(result.swapped.seat) },
        },
      }));
      const swaps = details.filter(item => item.swapped_with).length;
      ctx.audit.entityIds.push(...ids);
      ctx.audit.before = results.map(result => ({ person_id: result.guestId, previous: result.previous && { table_id: result.previous.tableId, seat: toPlace(result.previous.seat) } }));
      ctx.audit.after = args.dry_run ? null : results.map(result => ({ person_id: result.guestId, table_id: result.tableId, seat: toPlace(result.seat) }));
      return {
        dry_run: args.dry_run,
        count: details.length,
        swaps,
        assignments: details,
        effects: [
          args.dry_run
            ? `Simulation : ${details.length} affectation(s) possibles, ${swaps} échange(s) de places. Rien n'a été modifié.`
            : `${details.length} personne(s) placée(s), ${swaps} échange(s) de places.`,
        ],
      };
    },
  },
  {
    name: 'seating_list_unseated',
    title: 'Invités sans place',
    description: "Liste les personnes (foyer, accompagnants, enfants) qui n'ont pas de table. Par défaut seulement les confirmées ; avec only_confirmed = false, les réponses en attente sont incluses (les personnes ayant décliné ne sont jamais listées car elles ne peuvent pas être placées). Enchaîner avec seating_assign_guest ou seating_bulk_assign.",
    toolset: 'seating',
    mode: 'R',
    access: [{ section: 'seating', level: 'view' }],
    input: z.object({
      only_confirmed: z.boolean().default(true),
      limit: zLimit,
      cursor: zCursor,
    }).strict(),
    handler: async args => {
      const [tables, people] = await Promise.all([deps.seating.findAll(), loadPeople(deps)]);
      const seated = new Set(tables.flatMap(table => table.assignments.map(assignment => assignment.guestId)));
      const unseated = [...people.values()]
        .filter(person => !seated.has(person.id) && (args.only_confirmed ? person.rsvp === 'confirmed' : person.rsvp !== 'declined'))
        .map(person => ({ person_id: person.id, name: person.name, kind: person.kind, rsvp: person.rsvp }));
      const page = paginate(unseated, args.limit, args.cursor);
      return { unseated: page.items, total: page.total, next_cursor: page.next_cursor };
    },
  },
  {
    name: 'seating_export_plan',
    title: 'Exporter le plan de table',
    description: "Exporte le plan de table par table, pour impression ou pour le traiteur, avec le régime alimentaire (celui du foyer). Formats : json (structuré), csv (séparateur point-virgule, en-têtes français, un invité par ligne) ou markdown. Lecture seule.",
    toolset: 'seating',
    mode: 'R',
    access: [{ section: 'seating', level: 'view' }],
    input: z.object({ format: z.enum(['json', 'csv', 'markdown']).default('json') }).strict(),
    handler: async args => {
      const [tables, people] = await Promise.all([deps.seating.findAll(), loadPeople(deps)]);
      const sorted = [...tables].sort((a, b) => a.name.localeCompare(b.name, 'fr', { numeric: true }));
      const rowsOf = (table: Table) => table.assignments.map(assignment => {
        const person = people.get(assignment.guestId);
        return {
          seat: toPlace(assignment.seat) as number,
          name: person?.name ?? assignment.guestId,
          kind: person?.kind ?? '',
          rsvp: person?.rsvp ?? '',
          dietary: person?.dietary ?? '',
        };
      });
      const rows = sorted.flatMap(table => rowsOf(table).map(row => ({ table: table.name, ...row })));
      if (args.format === 'csv') {
        const header = ['Table', 'Place', 'Nom', 'Type', 'Réponse', 'Régime alimentaire'];
        const lines = rows.map(row => [row.table, row.seat, row.name, row.kind, RSVP_LABELS[row.rsvp] ?? row.rsvp, row.dietary].map(csvCell).join(';'));
        return { format: 'csv', rows: rows.length, content: [header.join(';'), ...lines].join('\n') };
      }
      if (args.format === 'markdown') {
        const sections = sorted.map(table => {
          const lines = table.assignments.map(assignment => {
            const person = people.get(assignment.guestId);
            const diet = person?.dietary ? ` — régime : ${person.dietary}` : '';
            return `${toPlace(assignment.seat)}. ${person?.name ?? assignment.guestId}${diet}`;
          });
          return [`## ${table.name} (${table.assignments.length}/${table.seats})`, ...(lines.length ? lines : ['_Table vide_'])].join('\n');
        });
        return { format: 'markdown', rows: rows.length, content: ['# Plan de table', ...sections].join('\n\n') };
      }
      return {
        format: 'json',
        rows: rows.length,
        tables: sorted.map(table => ({
          name: table.name,
          seats: table.seats,
          guests: rowsOf(table),
        })),
      };
    },
  },
];

export { seatingTools };
