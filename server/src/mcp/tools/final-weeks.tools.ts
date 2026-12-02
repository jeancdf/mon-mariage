import { z } from 'zod';
import { McpToolError, newIdsAfter, paginate, parseParisDateTime, zCursor, zDate, zDateTime, zId, zLimit, zText } from './tool-helpers';
import type { McpToolDefinition, McpToolDeps } from './tool.types';

const TASK_STATUSES = ['todo', 'in_progress', 'done', 'cancelled'] as const;
const TASK_CATEGORIES = ['groceries', 'errands', 'cooking', 'cleaning', 'wedding', 'other'] as const;
const MEAL_KINDS = ['breakfast', 'lunch', 'dinner'] as const;

type MealKind = typeof MEAL_KINDS[number];

interface HubTask {
  id: string; title: string; notes: string; category: string; scheduledAt: string; endsAt: string | null;
  status: string; recurrenceGroupId: string | null; assigneeIds: string[];
}
interface HubPerson {
  id: string; guestId: string; firstName: string; lastName: string; arrivalAt: string | null; departureAt: string | null;
  mealSelections: Record<string, string[]>; room: { name: string; houseName: string } | null;
}
interface HubMeal { id: string; date: string; kind: string; menu: string; notes: string; cookIds: string[]; headcount: number }
interface HubAccount { id: string; name: string; status: string }
interface Hub {
  config: Record<string, unknown>;
  summary: Record<string, unknown>;
  people: HubPerson[];
  meals: HubMeal[];
  tasks: HubTask[];
  accounts: HubAccount[];
}

const zAccountIds = z.array(zId).max(20);

export const finalWeeksTools = (deps: McpToolDeps): McpToolDefinition[] => {
  const readHub = async (): Promise<Hub> => await deps.finalWeeks.getHub() as unknown as Hub;

  const localParts = (iso: string) => {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: deps.eventConfig.getTimeZone(), hourCycle: 'h23',
      year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
    }).formatToParts(new Date(iso));
    const get = (type: string) => parts.find(part => part.type === type)?.value ?? '';
    return { date: `${get('year')}-${get('month')}-${get('day')}`, time: `${get('hour')}:${get('minute')}` };
  };
  const localIso = (iso: string | null): string | null => {
    if (!iso) return null;
    const { date, time } = localParts(iso);
    return `${date}T${time}`;
  };
  const taskDate = (task: HubTask) => localParts(task.scheduledAt).date;

  const accountNames = (hub: Hub) => new Map(hub.accounts.map(account => [account.id, account.name]));
  const compactTask = (task: HubTask, names: Map<string, string>) => ({
    id: task.id,
    title: task.title,
    category: task.category,
    status: task.status,
    scheduled_at: localIso(task.scheduledAt),
    ends_at: localIso(task.endsAt),
    notes: task.notes,
    repeated: task.recurrenceGroupId !== null,
    assignees: task.assigneeIds.map(id => ({ account_id: id, name: names.get(id) ?? 'Compte inconnu' })),
  });
  const compactMeal = (meal: HubMeal, names: Map<string, string>) => ({
    id: meal.id,
    date: meal.date,
    kind: meal.kind,
    menu: meal.menu,
    notes: meal.notes,
    headcount: meal.headcount,
    cooks: meal.cookIds.map(id => ({ account_id: id, name: names.get(id) ?? 'Compte inconnu' })),
  });
  const compactPerson = (person: HubPerson) => ({
    person_id: person.id,
    name: `${person.firstName} ${person.lastName}`.trim(),
    arrival_at: localIso(person.arrivalAt),
    departure_at: localIso(person.departureAt),
    room: person.room ? `${person.room.houseName} · ${person.room.name}`.replace(/^ · /, '') : null,
    meal_days: Object.values(person.mealSelections ?? {}).filter(kinds => kinds.length).length,
  });

  const findTask = (hub: Hub, taskId: string): HubTask => {
    const task = hub.tasks.find(item => item.id === taskId);
    if (!task) throw new McpToolError('Responsabilité introuvable : vérifiez task_id avec final_weeks_list_tasks.');
    return task;
  };
  const assertAccounts = (hub: Hub, ids: string[] | undefined): void => {
    if (!ids?.length) return;
    const known = new Set(hub.accounts.map(account => account.id));
    const missing = ids.filter(id => !known.has(id));
    if (missing.length) throw new McpToolError(`Compte introuvable ou désactivé : ${missing.join(', ')}. Les identifiants valides sont dans final_weeks_get_hub (accounts).`);
  };
  const assertRange = (from?: string, to?: string) => {
    if (from && to && from > to) throw new McpToolError('La date « from » doit précéder « to ».');
  };

  return [
    {
      name: 'final_weeks_get_hub',
      title: 'Tableau de bord des dernières semaines',
      description: "Résumé des dernières semaines : configuration (phase, dates), indicateurs (présents, repas du jour, responsabilités non terminées / non affectées / en retard, avancement), personnes avec leur présence, repas planifiés avec effectifs, comptes affectables et prochaines responsabilités. Utilisez final_weeks_list_tasks pour le détail des responsabilités.",
      toolset: 'final_weeks',
      mode: 'R',
      access: [{ section: 'final_weeks', level: 'view' }],
      input: z.object({}).strict(),
      handler: async () => {
        const hub = await readHub();
        const names = accountNames(hub);
        const counts = Object.fromEntries(TASK_STATUSES.map(status => [status, hub.tasks.filter(task => task.status === status).length]));
        const upcoming = hub.tasks.filter(task => task.status === 'todo' || task.status === 'in_progress').slice(0, 10);
        return {
          config: hub.config,
          summary: hub.summary,
          tasks_by_status: counts,
          next_tasks: upcoming.map(task => compactTask(task, names)),
          meals: hub.meals.map(meal => compactMeal(meal, names)),
          people: hub.people.map(compactPerson),
          accounts: hub.accounts.map(account => ({ account_id: account.id, name: account.name })),
        };
      },
    },
    {
      name: 'final_weeks_list_tasks',
      title: 'Lister les responsabilités',
      description: "Liste les responsabilités opérationnelles des dernières semaines, triées par date. Filtres : statut, compte affecté, catégorie, période (dates AAAA-MM-JJ, heure de Paris). Chaînez avec final_weeks_update_task ou final_weeks_set_task_status.",
      toolset: 'final_weeks',
      mode: 'R',
      access: [{ section: 'final_weeks', level: 'view' }],
      input: z.object({
        status: z.enum(TASK_STATUSES).optional(),
        assignee_id: zId.optional(),
        category: z.enum(TASK_CATEGORIES).optional(),
        from: zDate.optional(),
        to: zDate.optional(),
        limit: zLimit,
        cursor: zCursor,
      }).strict(),
      handler: async args => {
        assertRange(args.from, args.to);
        const hub = await readHub();
        const names = accountNames(hub);
        const matching = hub.tasks.filter(task => {
          if (args.status && task.status !== args.status) return false;
          if (args.category && task.category !== args.category) return false;
          if (args.assignee_id && !task.assigneeIds.includes(args.assignee_id)) return false;
          const date = taskDate(task);
          if (args.from && date < args.from) return false;
          if (args.to && date > args.to) return false;
          return true;
        });
        const page = paginate(matching, args.limit, args.cursor);
        return { tasks: page.items.map(task => compactTask(task, names)), total: page.total, next_cursor: page.next_cursor };
      },
    },
    {
      name: 'final_weeks_create_tasks',
      title: 'Créer des responsabilités',
      description: "Crée une responsabilité, ou une série (récurrence quotidienne ou par jours de la semaine, 64 occurrences maximum, de la date de début jusqu'au mariage). Chaque occurrence est une responsabilité distincte au statut « todo ». Heures sans décalage = heure de Paris. Les dates doivent être dans la fenêtre préparation → mariage. Les comptes affectables sont listés par final_weeks_get_hub.",
      toolset: 'final_weeks',
      mode: 'W',
      access: [{ section: 'final_weeks', level: 'edit' }],
      idempotencyKey: true,
      input: z.object({
        title: zText(200).min(1),
        scheduled_at: zDateTime,
        ends_at: zDateTime.optional(),
        category: z.enum(TASK_CATEGORIES),
        notes: zText(2000).optional(),
        assignee_account_ids: zAccountIds.optional(),
        recurrence: z.object({
          type: z.enum(['none', 'daily', 'weekdays']),
          weekdays: z.array(z.number().int().min(0).max(6)).max(7).optional().describe('0 = dimanche … 6 = samedi ; obligatoire si type = weekdays'),
          until_date: zDate.optional(),
        }).strict().optional(),
      }).strict(),
      handler: async (args, ctx) => {
        const start = parseParisDateTime(args.scheduled_at);
        const end = args.ends_at ? parseParisDateTime(args.ends_at) : null;
        if (end && end <= start) throw new McpToolError("L'heure de fin doit être postérieure à l'heure de début.");
        if (args.recurrence?.type === 'weekdays' && !args.recurrence.weekdays?.length) {
          throw new McpToolError('Précisez recurrence.weekdays (0 = dimanche … 6 = samedi) pour une récurrence par jours de la semaine.');
        }
        const before = await readHub();
        assertAccounts(before, args.assignee_account_ids);
        await deps.finalWeeks.createTasks(ctx.account, {
          title: args.title,
          notes: args.notes,
          category: args.category,
          scheduledAt: start.toISOString(),
          ...(end ? { endsAt: end.toISOString() } : {}),
          assigneeIds: args.assignee_account_ids,
          ...(args.recurrence ? {
            recurrence: { type: args.recurrence.type, weekdays: args.recurrence.weekdays, untilDate: args.recurrence.until_date },
          } : {}),
        });
        const after = await readHub();
        const createdIds = new Set(newIdsAfter(before.tasks, after.tasks));
        const matched = after.tasks.filter(task => createdIds.has(task.id) && task.title === args.title);
        const created = matched.length ? matched : after.tasks.filter(task => createdIds.has(task.id));
        const ids = created.map(task => task.id);
        ctx.audit.entityIds = ids;
        ctx.audit.after = created;
        const names = accountNames(after);
        return {
          created: created.map(task => compactTask(task, names)),
          count: created.length,
          effects: [
            created.length > 1 ? `${created.length} occurrences créées, chacune modifiable séparément.` : '1 responsabilité créée.',
            ...(args.assignee_account_ids?.length ? [] : ['Aucun compte affecté : la responsabilité apparaît comme non affectée.']),
          ],
        };
      },
    },
    {
      name: 'final_weeks_update_task',
      title: 'Modifier une responsabilité',
      description: "Modifie une seule occurrence : titre, notes, catégorie, horaire, statut, comptes affectés (liste complète, [] pour retirer tout le monde). Seuls les champs fournis changent. Déplacer le début conserve la durée si ends_at n'est pas fourni ; ends_at = null supprime l'heure de fin. Les autres occurrences d'une série ne sont pas touchées.",
      toolset: 'final_weeks',
      mode: 'W',
      access: [{ section: 'final_weeks', level: 'edit' }],
      idempotent: true,
      input: z.object({
        task_id: zId,
        title: zText(200).min(1).optional(),
        notes: zText(2000).optional(),
        category: z.enum(TASK_CATEGORIES).optional(),
        scheduled_at: zDateTime.optional(),
        ends_at: zDateTime.nullable().optional(),
        status: z.enum(TASK_STATUSES).optional(),
        assignee_account_ids: zAccountIds.optional(),
      }).strict().refine(
        args => Object.entries(args).some(([key, value]) => key !== 'task_id' && value !== undefined),
        'Fournissez au moins un champ à modifier.',
      ),
      handler: async (args, ctx) => {
        const before = await readHub();
        const task = findTask(before, args.task_id);
        assertAccounts(before, args.assignee_account_ids);
        const input: Record<string, unknown> = {};
        if (args.title !== undefined) input['title'] = args.title;
        if (args.notes !== undefined) input['notes'] = args.notes;
        if (args.category !== undefined) input['category'] = args.category;
        if (args.status !== undefined) input['status'] = args.status;
        if (args.scheduled_at !== undefined) input['scheduledAt'] = parseParisDateTime(args.scheduled_at).toISOString();
        if (args.ends_at !== undefined) input['endsAt'] = args.ends_at === null ? null : parseParisDateTime(args.ends_at).toISOString();
        if (args.assignee_account_ids !== undefined) input['assigneeIds'] = args.assignee_account_ids;
        await deps.finalWeeks.updateTask(ctx.account, args.task_id, input);
        const afterHub = await readHub();
        const after = findTask(afterHub, args.task_id);
        ctx.audit.entityIds = [args.task_id];
        ctx.audit.before = task;
        ctx.audit.after = after;
        const effects: string[] = [];
        if (task.recurrenceGroupId) effects.push('Seule cette occurrence a été modifiée ; les autres occurrences de la série sont inchangées.');
        if (args.scheduled_at !== undefined && args.ends_at === undefined && task.endsAt) effects.push('Durée conservée : l\'heure de fin a été décalée avec le début.');
        return { task: compactTask(after, accountNames(afterHub)), effects };
      },
    },
    {
      name: 'final_weeks_set_task_status',
      title: 'Changer le statut d\'une responsabilité',
      description: "Passe une responsabilité à « todo », « in_progress », « done » ou « cancelled ». Sans effet de bord sur les autres occurrences. Pour modifier autre chose, utilisez final_weeks_update_task.",
      toolset: 'final_weeks',
      mode: 'W',
      access: [{ section: 'final_weeks', level: 'edit' }],
      idempotent: true,
      input: z.object({ task_id: zId, status: z.enum(TASK_STATUSES) }).strict(),
      handler: async (args, ctx) => {
        const before = await readHub();
        const task = findTask(before, args.task_id);
        await deps.finalWeeks.updateTask(ctx.account, args.task_id, { status: args.status });
        ctx.audit.entityIds = [args.task_id];
        ctx.audit.before = task;
        ctx.audit.after = { ...task, status: args.status };
        return {
          task_id: args.task_id,
          title: task.title,
          previous_status: task.status,
          status: args.status,
          effects: task.status === args.status ? ['Le statut était déjà celui demandé.'] : [`Statut passé de « ${task.status} » à « ${args.status} ».`],
        };
      },
    },
    {
      name: 'final_weeks_delete_task',
      title: 'Supprimer une responsabilité',
      description: "Supprime définitivement UNE occurrence (jamais la série entière) et ses affectations. Opération en deux temps : un premier appel renvoie l'aperçu et un jeton de confirmation. Pour seulement l'abandonner, préférez final_weeks_set_task_status avec « cancelled ».",
      toolset: 'final_weeks',
      mode: 'D',
      access: [{ section: 'final_weeks', level: 'edit' }],
      input: z.object({ task_id: zId }).strict(),
      preview: async args => {
        const hub = await readHub();
        const task = findTask(hub, args.task_id);
        const names = accountNames(hub);
        const assignees = task.assigneeIds.map(id => names.get(id) ?? 'Compte inconnu');
        const when = localIso(task.scheduledAt);
        return {
          summary: `Supprimer la responsabilité « ${task.title} » du ${when?.replace('T', ' à ')} (affectée à : ${assignees.join(', ') || 'personne'}). Seule cette occurrence est supprimée${task.recurrenceGroupId ? ' ; les autres occurrences de la série sont conservées' : ''}.`,
          impact: {
            task_id: task.id,
            title: task.title,
            scheduled_at: when,
            status: task.status,
            assignees,
            part_of_series: task.recurrenceGroupId !== null,
            alternative: "final_weeks_set_task_status avec status « cancelled » conserve la trace.",
          },
        };
      },
      handler: async (args, ctx) => {
        const task = findTask(await readHub(), args.task_id);
        await deps.finalWeeks.deleteTask(ctx.account, args.task_id);
        ctx.audit.entityIds = [args.task_id];
        ctx.audit.before = task;
        return {
          deleted: { task_id: task.id, title: task.title, scheduled_at: localIso(task.scheduledAt) },
          effects: ['Une seule occurrence supprimée.'],
        };
      },
    },
    {
      name: 'final_weeks_update_presence',
      title: 'Mettre à jour la présence d\'une personne',
      description: "Met à jour l'arrivée, le départ (ISO 8601, heure de Paris sans décalage ; null pour effacer) et/ou les repas pris (meal_selections : jour AAAA-MM-JJ → breakfast/lunch/dinner). meal_selections REMPLACE tout l'ensemble précédent ; les jours hors fenêtre préparation → mariage sont ignorés. Les effectifs des repas (final_weeks_list_meals) en sont déduits. person_id : voir final_weeks_get_hub (people).",
      toolset: 'final_weeks',
      mode: 'W',
      access: [{ section: 'final_weeks', level: 'edit' }],
      idempotent: true,
      input: z.object({
        person_id: zId,
        arrival_at: zDateTime.nullable().optional(),
        departure_at: zDateTime.nullable().optional(),
        meal_selections: z.record(zDate, z.array(z.enum(MEAL_KINDS)).max(3)).optional()
          .refine(value => !value || Object.keys(value).length <= 90, 'trop de jours dans meal_selections'),
      }).strict().refine(
        args => args.arrival_at !== undefined || args.departure_at !== undefined || args.meal_selections !== undefined,
        'Fournissez arrival_at, departure_at ou meal_selections.',
      ),
      handler: async (args, ctx) => {
        const before = await readHub();
        const person = before.people.find(item => item.id === args.person_id);
        if (!person) throw new McpToolError('Personne introuvable : vérifiez person_id avec final_weeks_get_hub.');
        const arrival = args.arrival_at === undefined ? undefined : args.arrival_at === null ? null : parseParisDateTime(args.arrival_at);
        const departure = args.departure_at === undefined ? undefined : args.departure_at === null ? null : parseParisDateTime(args.departure_at);
        const finalArrival = arrival === undefined ? (person.arrivalAt ? new Date(person.arrivalAt) : null) : arrival;
        const finalDeparture = departure === undefined ? (person.departureAt ? new Date(person.departureAt) : null) : departure;
        if (finalArrival && finalDeparture && finalDeparture < finalArrival) {
          throw new McpToolError("Le départ doit être postérieur à l'arrivée.");
        }
        const input: Record<string, unknown> = {};
        if (arrival !== undefined) input['arrivalAt'] = arrival ? arrival.toISOString() : null;
        if (departure !== undefined) input['departureAt'] = departure ? departure.toISOString() : null;
        if (args.meal_selections !== undefined) input['mealSelections'] = args.meal_selections;
        await deps.finalWeeks.updatePresence(ctx.account, args.person_id, input);
        const afterPerson = (await readHub()).people.find(item => item.id === args.person_id) ?? person;
        ctx.audit.entityIds = [args.person_id];
        ctx.audit.before = person;
        ctx.audit.after = afterPerson;
        const effects: string[] = [];
        if (args.meal_selections !== undefined) effects.push('Les repas sélectionnés ont remplacé les précédents ; les effectifs des repas sont recalculés (seuls les repas pendant la présence comptent).');
        if (!afterPerson.arrivalAt && !afterPerson.departureAt) effects.push("Sans arrivée ni départ, la personne n'est comptée dans aucun repas.");
        return { person: compactPerson(afterPerson), meal_selections: afterPerson.mealSelections, effects };
      },
    },
    {
      name: 'final_weeks_list_meals',
      title: 'Lister les repas planifiés',
      description: "Liste les repas planifiés (menu, notes, cuisiniers) avec l'effectif calculé : personnes présentes dont la sélection de repas inclut ce repas (même calcul que final_weeks_get_hub). Dates AAAA-MM-JJ. Pour planifier ou modifier un repas, utilisez final_weeks_save_meal.",
      toolset: 'final_weeks',
      mode: 'R',
      access: [{ section: 'final_weeks', level: 'view' }],
      input: z.object({ from: zDate.optional(), to: zDate.optional() }).strict(),
      handler: async args => {
        assertRange(args.from, args.to);
        const hub = await readHub();
        const names = accountNames(hub);
        const meals = hub.meals.filter(meal => (!args.from || meal.date >= args.from) && (!args.to || meal.date <= args.to));
        return { meals: meals.map(meal => compactMeal(meal, names)), count: meals.length };
      },
    },
    {
      name: 'final_weeks_save_meal',
      title: 'Planifier un repas',
      description: "Crée ou met à jour le repas d'un jour (breakfast, lunch ou dinner) : menu, notes et cuisiniers (liste complète de comptes, [] pour retirer tous les cuisiniers). Seuls les champs fournis changent. Le jour doit être dans la fenêtre préparation → mariage. Vérifiez ensuite l'effectif avec final_weeks_list_meals.",
      toolset: 'final_weeks',
      mode: 'W',
      access: [{ section: 'final_weeks', level: 'edit' }],
      idempotent: true,
      input: z.object({
        date: zDate,
        kind: z.enum(MEAL_KINDS),
        menu: zText(2000).optional(),
        notes: zText(2000).optional(),
        cook_account_ids: zAccountIds.optional(),
      }).strict().refine(
        args => args.menu !== undefined || args.notes !== undefined || args.cook_account_ids !== undefined,
        'Fournissez menu, notes ou cook_account_ids.',
      ),
      handler: async (args, ctx) => {
        const before = await readHub();
        assertAccounts(before, args.cook_account_ids);
        const previous = before.meals.find(meal => meal.date === args.date && meal.kind === args.kind);
        await deps.finalWeeks.saveMeal(ctx.account, args.date, args.kind as MealKind, {
          menu: args.menu,
          notes: args.notes,
          cookIds: args.cook_account_ids,
        });
        const after = await readHub();
        const meal = after.meals.find(item => item.date === args.date && item.kind === args.kind);
        ctx.audit.entityIds = meal ? [meal.id] : [];
        ctx.audit.before = previous ?? null;
        ctx.audit.after = meal ?? null;
        return {
          meal: meal ? compactMeal(meal, accountNames(after)) : null,
          effects: [previous ? 'Repas existant mis à jour.' : 'Repas créé.'],
        };
      },
    },
  ];
};
