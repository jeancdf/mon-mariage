import { z } from 'zod';
import type { SectionKey } from '../../auth/auth.types';
import { addDays } from '../../event-config/event-config.service';
import { guestPeople } from '../../guests/guest-people';
import { civilOutput } from './civil.tools';
import { McpToolError } from './tool-helpers';
import type { McpCallContext, McpToolDefinition, McpToolDeps } from './tool.types';

const SNAPSHOT_MAX_BYTES = 5 * 1024 * 1024;
const SAMPLE_SIZE = 10;
const COMMITTED_STATUSES = new Set(['reserve', 'acompte-paye', 'solde-paye']);
const SNAPSHOT_SECTIONS = ['guests', 'housing', 'civil', 'seating', 'budget', 'vendors', 'todos', 'final_weeks'] as const;
type SnapshotSection = typeof SNAPSHOT_SECTIONS[number];
const snapshotPermission = (section: SnapshotSection): SectionKey => section === 'civil' ? 'housing' : section;

const todayIn = (timeZone: string, now = new Date()): string =>
  new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);

const snakeKey = (key: string): string => key.replace(/[A-Z]/g, letter => `_${letter.toLowerCase()}`);
const snakeKeys = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(snakeKeys);
  if (value && typeof value === 'object' && !(value instanceof Date)) {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([key, item]) => [snakeKey(key), snakeKeys(item)]));
  }
  return value;
};

const phaseOf = (today: string, preparationStart: string, dailyStart: string, weddingDate: string): string => {
  if (today < preparationStart) return 'avant_preparation';
  if (today < dailyStart) return 'preparation';
  if (today < weddingDate) return 'semaine_du_mariage';
  if (today === weddingDate) return 'jour_j';
  return 'apres_mariage';
};

const personName = (person: { firstName: string; lastName: string }): string =>
  `${person.firstName} ${person.lastName}`.trim();

export const overviewTools = (deps: McpToolDeps): McpToolDefinition[] => [
  {
    name: 'wedding_get_overview',
    title: "Vue d'ensemble du mariage",
    description: "Donne la date, le lieu, le fuseau, les prénoms, la phase en cours (préparation, semaine du mariage…) et le tableau de bord : invités par RSVP, lits, places, budget, tâches, prestataires, J-X et semaines finales. Seules les sections que le jeton peut consulter sont renvoyées. Pour le détail, enchaîner avec wedding_get_attention_points ou wedding_get_deadlines.",
    toolset: 'overview',
    mode: 'R',
    access: [{ section: 'dashboard', level: 'view' }],
    idempotent: true,
    input: z.object({}),
    handler: async (_args, ctx) => {
      const config = deps.eventConfig.getConfiguration();
      const today = todayIn(config.timeZone);
      const summary = await deps.dashboard.getSummary(ctx.account);
      const visible = (section: SectionKey) => ctx.can(section, 'view');
      return {
        config: {
          wedding_date: config.weddingDate,
          place: config.weddingPlace,
          time_zone: config.timeZone,
          couple_names: config.coupleNames,
          today,
          phase: phaseOf(today, config.preparationStart, config.dailyStart, config.weddingDate),
          days_remaining: summary.daysRemaining,
        },
        guests: visible('guests') ? snakeKeys(summary.guests) : undefined,
        housing: visible('housing') ? snakeKeys(summary.housing) : undefined,
        seating: visible('seating') ? snakeKeys(summary.seating) : undefined,
        budget: visible('budget') ? snakeKeys({
          totalEstimated: summary.budget.totalEstimated,
          totalSpent: summary.budget.totalSpent,
          categories: summary.budget.categories.map(({ name, estimated, spent }) => ({ name, estimated, spent })),
        }) : undefined,
        todos: visible('todos') ? snakeKeys(summary.todos) : undefined,
        vendors: visible('vendors') ? snakeKeys(summary.vendors) : undefined,
        final_weeks: visible('final_weeks') ? snakeKeys(summary.finalWeeks) : undefined,
      };
    },
  },
  {
    name: 'wedding_get_deadlines',
    title: 'Échéances à venir',
    description: "Liste triée par date des échéances des prochains jours : tâches à faire avec une date, soldes prestataires à payer, rendez-vous prestataires et dépenses datées du budget. Les éléments en retard (tâches non faites, soldes non payés) sont inclus et marqués overdue. Ne modifie rien.",
    toolset: 'overview',
    mode: 'R',
    access: [{ section: 'todos', level: 'view' }, { section: 'vendors', level: 'view' }, { section: 'budget', level: 'view' }],
    idempotent: true,
    input: z.object({ within_days: z.number().int().min(1).max(365).default(30) }),
    handler: async ({ within_days }) => {
      const config = deps.eventConfig.getConfiguration();
      const today = todayIn(config.timeZone);
      const limit = addDays(today, within_days);
      const [groups, vendors, budget] = await Promise.all([deps.todos.findAll(), deps.vendors.findAll(), deps.budget.find()]);
      const deadlines: Array<Record<string, unknown> & { date: string; kind: string }> = [];
      for (const group of groups) {
        for (const task of group.tasks) {
          const date = (task.dueDate ?? '').slice(0, 10);
          if (task.done || !date || date > limit) continue;
          deadlines.push({ date, kind: 'tache', label: task.label, overdue: date < today, id: task.id, group: group.title, assignee: task.assignee });
        }
      }
      for (const vendor of vendors) {
        if (vendor.status === 'ecarte') continue;
        const balance = (vendor.balanceDueDate ?? '').slice(0, 10);
        if (balance && balance <= limit && vendor.status !== 'solde-paye') {
          deadlines.push({ date: balance, kind: 'solde_prestataire', label: `Solde ${vendor.name}`, overdue: balance < today, id: vendor.id, status: vendor.status });
        }
        const meeting = (vendor.meetingDate ?? '').slice(0, 10);
        if (meeting && meeting >= today && meeting <= limit) {
          deadlines.push({ date: meeting, kind: 'rendez_vous_prestataire', label: `Rendez-vous ${vendor.name}`, overdue: false, id: vendor.id });
        }
      }
      for (const category of budget.categories) {
        for (const item of category.items) {
          const date = (item.date ?? '').slice(0, 10);
          if (!date || date < today || date > limit) continue;
          deadlines.push({ date, kind: 'depense_budget', label: item.label, overdue: false, id: item.id, category: category.name, amount: item.amount });
        }
      }
      deadlines.sort((a, b) => a.date.localeCompare(b.date) || a.kind.localeCompare(b.kind));
      return {
        today,
        until: limit,
        overdue_count: deadlines.filter(item => item.overdue).length,
        total: deadlines.length,
        deadlines: deadlines.slice(0, 200),
        truncated: deadlines.length > 200,
      };
    },
  },
  {
    name: 'wedding_get_attention_points',
    title: "Points d'attention",
    description: "Repère ce qui demande une action : RSVP en attente, confirmés sans table, confirmés à loger sans chambre certaines nuits, prestataires réservés sans contrat signé, acomptes non payés, tâches en retard, tables ou chambres en surcapacité. Seules les familles d'alertes dont le jeton peut consulter la section sont analysées. Ne modifie rien ; enchaîner avec guests_list, housing_list_unhoused, seating_list_unseated, etc.",
    toolset: 'overview',
    mode: 'R',
    access: [{ section: 'dashboard', level: 'view' }],
    idempotent: true,
    input: z.object({}),
    handler: async (_args, ctx) => {
      const today = todayIn(deps.eventConfig.getConfiguration().timeZone);
      const alerts: Array<{ code: string; severity: 'info' | 'warning' | 'critical'; count: number; message: string; sample: unknown[] }> = [];
      const add = (code: string, severity: 'info' | 'warning' | 'critical', message: string, items: unknown[]) => {
        if (items.length) alerts.push({ code, severity, count: items.length, message, sample: items.slice(0, SAMPLE_SIZE) });
      };
      const canGuests = ctx.can('guests', 'view');
      const canHousing = ctx.can('housing', 'view');
      const canSeating = ctx.can('seating', 'view');
      const [guests, calendar, tables, vendors, groups] = await Promise.all([
        canGuests ? deps.guests.findAll() : Promise.resolve([]),
        canHousing ? deps.housing.calendar() : Promise.resolve(null),
        canSeating ? deps.seating.findAll() : Promise.resolve([]),
        ctx.can('vendors', 'view') ? deps.vendors.findAll() : Promise.resolve([]),
        ctx.can('todos', 'view') ? deps.todos.findAll() : Promise.resolve([]),
      ]);

      const people = guests.flatMap(guestPeople);
      if (canGuests) {
        add('rsvp_en_attente', 'warning', 'Personnes sans réponse au RSVP.',
          people.filter(person => person.rsvp === 'pending').map(personName));
      }
      if (canGuests && canSeating) {
        const seated = new Set(tables.flatMap(table => table.assignments.map(assignment => assignment.guestId)));
        add('confirmes_sans_table', 'warning', 'Personnes confirmées sans place à table.',
          people.filter(person => person.rsvp === 'confirmed' && !seated.has(person.id)).map(personName));
      }
      if (calendar) {
        const nightsOf = (arrival: string | null, departure: string | null): string[] =>
          arrival && departure
            ? calendar.nights.filter(night => night >= arrival && night < departure)
            : (calendar.weddingDate ? [calendar.weddingDate] : calendar.nights);
        const housedNights = new Map<string, Set<string>>();
        for (const assignment of calendar.assignments) {
          const set = housedNights.get(assignment.guestId) ?? new Set<string>();
          set.add(assignment.night);
          housedNights.set(assignment.guestId, set);
        }
        const unhoused = calendar.people
          .filter(person => person.rsvp === 'confirmed' && person.needsHousing)
          .map(person => ({ name: personName(person), missing: nightsOf(person.arrivalDate, person.departureDate).filter(night => !housedNights.get(person.id)?.has(night)) }))
          .filter(person => person.missing.length > 0)
          .map(person => ({ name: person.name, nights_without_room: person.missing.length }));
        add('sans_chambre', 'warning', 'Personnes confirmées à loger sans chambre sur au moins une nuit.', unhoused);

        const occupancy = new Map<string, number>();
        for (const assignment of calendar.assignments) {
          const key = `${assignment.roomId}|${assignment.night}`;
          occupancy.set(key, (occupancy.get(key) ?? 0) + 1);
        }
        const overRooms: unknown[] = [];
        for (const house of calendar.houses) {
          for (const room of house.rooms) {
            const capacity = room.beds * (room.bedType === 'double' ? 2 : 1);
            for (const night of calendar.nights) {
              const count = occupancy.get(`${room.id}|${night}`) ?? 0;
              if (count > capacity) overRooms.push({ house: house.name, room: room.name, night, occupants: count, capacity });
            }
          }
        }
        add('chambre_en_surcapacite', 'critical', 'Chambres qui dépassent leur capacité.', overRooms);
      }
      if (canSeating) {
        add('table_en_surcapacite', 'critical', 'Tables qui dépassent leur nombre de places.',
          tables.filter(table => table.assignments.length > table.seats)
            .map(table => ({ table: table.name, seated: table.assignments.length, seats: table.seats })));
      }
      add('contrat_non_signe', 'warning', 'Prestataires réservés ou payés sans contrat signé.',
        vendors.filter(vendor => COMMITTED_STATUSES.has(vendor.status) && !vendor.contractSigned).map(vendor => ({ id: vendor.id, name: vendor.name, status: vendor.status })));
      add('acompte_non_paye', 'warning', 'Acomptes prestataires prévus mais non payés.',
        vendors.filter(vendor => vendor.status !== 'ecarte' && vendor.depositAmount > 0 && !vendor.depositPaid)
          .map(vendor => ({ id: vendor.id, name: vendor.name, deposit_amount: vendor.depositAmount })));
      add('taches_en_retard', 'warning', 'Tâches non terminées dont la date est dépassée.',
        groups.flatMap(group => group.tasks
          .filter(task => !task.done && task.dueDate && task.dueDate.slice(0, 10) < today)
          .map(task => ({ id: task.id, label: task.label, due_date: task.dueDate, group: group.title }))));
      return { today, alert_count: alerts.length, alerts };
    },
  },
  {
    name: 'wedding_export_snapshot',
    title: 'Export complet des données',
    description: "Exporte en JSON les données du mariage (invités sans liens d'invitation, hébergement, mariage civil, plan de table, budget, prestataires, tâches, semaines finales), pour sauvegarde ou analyse. Sans `sections`, toutes celles que le jeton peut consulter sont exportées. Refusé au-delà de 5 Mo : demander alors moins de sections. Ne modifie rien.",
    toolset: 'overview',
    mode: 'R',
    access: ['admin_read'],
    idempotent: true,
    input: z.object({ sections: z.array(z.enum(SNAPSHOT_SECTIONS)).min(1).max(SNAPSHOT_SECTIONS.length).optional() }),
    handler: async ({ sections }, ctx: McpCallContext) => {
      const requested: SnapshotSection[] = sections ? [...new Set<SnapshotSection>(sections)] : [...SNAPSHOT_SECTIONS];
      const denied = requested.filter(section => !ctx.can(snapshotPermission(section), 'view'));
      if (sections && denied.length) throw new McpToolError(`Droit manquant pour exporter : ${[...new Set(denied.map(snapshotPermission))].map(section => `${section}:view`).join(', ')}.`);
      const exported = requested.filter(section => !denied.includes(section));
      const loaders: Record<SnapshotSection, () => Promise<unknown>> = {
        guests: async () => (await deps.guests.findAll()).map(guest => {
          const { inviteToken, inviteTokenCreatedAt: _createdAt, ...fields } = guest;
          return { ...fields, hasInviteLink: Boolean(inviteToken) };
        }),
        housing: () => deps.housing.calendar(),
        civil: async () => civilOutput(await deps.civil.state()),
        seating: () => deps.seating.findAll(),
        budget: () => deps.budget.find(),
        vendors: () => deps.vendors.findAll(),
        todos: () => deps.todos.findAll(),
        final_weeks: () => deps.finalWeeks.getHub(),
      };
      const data: Record<string, unknown> = {};
      for (const section of exported) data[section] = await loaders[section]();
      const result = { exported_at: new Date().toISOString(), sections: exported, skipped_sections: denied, data };
      if (Buffer.byteLength(JSON.stringify(result), 'utf8') > SNAPSHOT_MAX_BYTES) {
        throw new McpToolError('Export trop volumineux (plus de 5 Mo) : demandez moins de sections à la fois.');
      }
      return result;
    },
  },
];
