import { z } from 'zod';
import type { AssigneeId, TodoGroup } from '../../planner/planner-state.entity';
import { normalizeTodoText } from '../../todos/todos.service';
import { McpToolError, newIdsAfter, paginate, zCursor, zDate, zId, zLimit, zText } from './tool-helpers';
import type { McpToolDefinition, McpToolDeps } from './tool.types';

const ASSIGNEES = ['marie', 'elle', 'famille', 'prestataire'] as const;
const zAssignee = z.enum(ASSIGNEES);
const zTitle = zText(120).min(1);
const zLabel = zText(300).min(1);

const zItem = z.object({
  group_title: zTitle,
  label: zLabel,
  assignee: zAssignee.optional(),
  due_date: zDate.optional(),
}).strict();

const toTask = (group: TodoGroup, task: TodoGroup['tasks'][number]) => ({
  id: task.id,
  group_id: group.id,
  group_title: group.title,
  label: task.label,
  done: task.done,
  assignee: task.assignee as AssigneeId,
  due_date: task.dueDate || null,
});

const allTasks = (groups: TodoGroup[]) => groups.flatMap(group => group.tasks.map(task => toTask(group, task)));

const findTask = (groups: TodoGroup[], taskId: string) => {
  const task = allTasks(groups).find(item => item.id === taskId);
  if (!task) throw new McpToolError('Tâche introuvable : vérifiez task_id avec todos_list.');
  return task;
};

const findGroup = (groups: TodoGroup[], groupId: string) => {
  const group = groups.find(item => item.id === groupId);
  if (!group) throw new McpToolError('Groupe introuvable : vérifiez group_id avec todos_list.');
  return group;
};

export const todosTools = (deps: McpToolDeps): McpToolDefinition[] => {
  const access = (level: 'view' | 'edit') => [{ section: 'todos' as const, level }];
  const duplicateTitle = (groups: TodoGroup[], title: string, exceptId?: string) =>
    groups.some(group => group.id !== exceptId && normalizeTodoText(group.title) === normalizeTodoText(title));

  return [
    {
      name: 'todos_list',
      title: 'Lister les tâches',
      description: "Liste les tâches du planning, groupe par groupe, avec filtres facultatifs (groupe, fait ou non, responsable, échéance au plus tard le, texte). Renvoie aussi la liste des groupes avec leur avancement. Ne modifie rien. Enchaîner avec todos_set_task_done ou todos_update_task.",
      toolset: 'todos',
      mode: 'R',
      access: access('view'),
      idempotent: true,
      input: z.object({
        group_id: zId.optional(),
        done: z.boolean().optional(),
        assignee: zAssignee.optional(),
        due_before: zDate.optional(),
        text: zText(100).optional(),
        limit: zLimit,
        cursor: zCursor,
      }),
      handler: async args => {
        const groups = await deps.todos.findAll();
        const text = args.text ? normalizeTodoText(args.text) : '';
        const tasks = allTasks(groups).filter(task =>
          (!args.group_id || task.group_id === args.group_id)
          && (args.done === undefined || task.done === args.done)
          && (!args.assignee || task.assignee === args.assignee)
          && (!args.due_before || (task.due_date !== null && task.due_date <= args.due_before))
          && (!text || normalizeTodoText(task.label).includes(text)));
        const page = paginate(tasks, args.limit, args.cursor);
        return {
          groups: groups.map(group => ({
            id: group.id, title: group.title, task_count: group.tasks.length, done_count: group.tasks.filter(task => task.done).length,
          })),
          tasks: page.items,
          total: page.total,
          next_cursor: page.next_cursor,
        };
      },
    },
    {
      name: 'todos_create_group',
      title: 'Créer un groupe de tâches',
      description: "Crée un groupe de tâches vide. Refusé si le titre est vide ou identique (accents et casse ignorés) à un groupe existant. Enchaîner avec todos_create_task ou todos_add_items.",
      toolset: 'todos',
      mode: 'W',
      access: access('edit'),
      idempotencyKey: true,
      input: z.object({ title: zTitle }),
      handler: async ({ title }, ctx) => {
        const before = await deps.todos.findAll();
        if (duplicateTitle(before, title)) throw new McpToolError(`Un groupe « ${title} » existe déjà.`);
        const after = await deps.todos.createGroup({ title });
        const createdIds = new Set(newIdsAfter(before, after));
        const created = after.find(group => createdIds.has(group.id) && normalizeTodoText(group.title) === normalizeTodoText(title))
          ?? after.find(group => createdIds.has(group.id));
        if (!created) throw new McpToolError('Le groupe créé est introuvable.');
        const id = created.id;
        ctx.audit.entityIds.push(id);
        ctx.audit.after = { id, title };
        return { group: { id, title, task_count: 0 }, effects: ['Groupe créé, sans tâche.'] };
      },
    },
    {
      name: 'todos_rename_group',
      title: 'Renommer un groupe de tâches',
      description: "Change le titre d'un groupe de tâches (ses tâches sont conservées). Refusé si le titre est vide ou déjà pris par un autre groupe.",
      toolset: 'todos',
      mode: 'W',
      access: access('edit'),
      idempotent: true,
      input: z.object({ group_id: zId, title: zTitle }),
      handler: async ({ group_id, title }, ctx) => {
        const before = await deps.todos.findAll();
        const group = findGroup(before, group_id);
        if (duplicateTitle(before, title, group_id)) throw new McpToolError(`Un autre groupe « ${title} » existe déjà.`);
        await deps.todos.updateGroup(group_id, { title });
        ctx.audit.entityIds.push(group_id);
        ctx.audit.before = { id: group_id, title: group.title };
        ctx.audit.after = { id: group_id, title };
        return { group: { id: group_id, title, task_count: group.tasks.length }, effects: [`Groupe renommé : « ${group.title} » devient « ${title} ».`] };
      },
    },
    {
      name: 'todos_delete_group',
      title: 'Supprimer un groupe de tâches',
      description: "Supprime un groupe ET toutes ses tâches, définitivement. Opération en deux étapes : le premier appel décrit l'impact et renvoie un confirmation_token à repasser pour exécuter. Pour conserver les tâches, utiliser d'abord todos_move_task.",
      toolset: 'todos',
      mode: 'D',
      access: access('edit'),
      input: z.object({ group_id: zId }),
      preview: async ({ group_id }) => {
        const group = findGroup(await deps.todos.findAll(), group_id);
        const open = group.tasks.filter(task => !task.done).length;
        return {
          summary: `Supprimer le groupe « ${group.title} » retire ${group.tasks.length} tâche(s) dont ${open} non faite(s).`,
          impact: { group: group.title, tasks_deleted: group.tasks.length, open_tasks_deleted: open },
        };
      },
      handler: async ({ group_id }, ctx) => {
        const group = findGroup(await deps.todos.findAll(), group_id);
        await deps.todos.deleteGroup(group_id);
        ctx.audit.entityIds.push(group_id);
        ctx.audit.before = { id: group.id, title: group.title, tasks: group.tasks.map(task => ({ id: task.id, label: task.label })) };
        return { deleted: { id: group.id, title: group.title }, effects: [`${group.tasks.length} tâche(s) supprimée(s) avec le groupe.`] };
      },
    },
    {
      name: 'todos_create_task',
      title: 'Créer une tâche',
      description: "Crée une tâche dans un groupe existant (group_id) ou désigné par son titre (group_title). Si le groupe n'existe pas, refus sauf create_group_if_missing = true (le groupe est alors créé). Responsable par défaut : marie. Pour ajouter beaucoup de tâches d'un coup, préférer todos_add_items.",
      toolset: 'todos',
      mode: 'W',
      access: access('edit'),
      idempotencyKey: true,
      input: z.object({
        group_id: zId.optional(),
        group_title: zTitle.optional(),
        label: zLabel,
        assignee: zAssignee.optional(),
        due_date: zDate.optional(),
        done: z.boolean().default(false),
        create_group_if_missing: z.boolean().default(false),
      }),
      handler: async (args, ctx) => {
        if (!args.group_id === !args.group_title) throw new McpToolError('Indiquez soit group_id, soit group_title (un seul des deux).');
        let groups = await deps.todos.findAll();
        const effects: string[] = [];
        let group: TodoGroup | undefined;
        if (args.group_id) {
          group = findGroup(groups, args.group_id);
        } else {
          const title = args.group_title as string;
          group = groups.find(item => normalizeTodoText(item.title) === normalizeTodoText(title));
          if (!group) {
            if (!args.create_group_if_missing) throw new McpToolError(`Le groupe « ${title} » n'existe pas : créez-le avec todos_create_group ou passez create_group_if_missing à true.`);
            const created = await deps.todos.createGroup({ title });
            const createdGroupIds = new Set(newIdsAfter(groups, created));
            group = created.find(item => createdGroupIds.has(item.id) && normalizeTodoText(item.title) === normalizeTodoText(title))
              ?? created.find(item => createdGroupIds.has(item.id));
            if (!group) throw new McpToolError('Le groupe créé est introuvable.');
            groups = created;
            effects.push(`Groupe « ${title} » créé.`);
          }
        }
        const target = group;
        const after = await deps.todos.createTask(target.id, {
          label: args.label, done: args.done, assignee: args.assignee ?? 'marie', dueDate: args.due_date ?? '',
        });
        const createdTaskIds = new Set(newIdsAfter(allTasks(groups), allTasks(after)));
        const task = allTasks(after).find(item => createdTaskIds.has(item.id) && item.group_id === target.id && item.label === args.label)
          ?? allTasks(after).find(item => createdTaskIds.has(item.id));
        if (!task) throw new McpToolError('La tâche créée est introuvable.');
        const taskId = task.id;
        ctx.audit.entityIds.push(taskId);
        ctx.audit.after = task;
        effects.push(`Tâche ajoutée au groupe « ${target.title} ».`);
        return { task, effects };
      },
    },
    {
      name: 'todos_add_items',
      title: 'Ajouter des tâches en lot',
      description: "Ajoute jusqu'à 100 tâches en une seule opération atomique (tout ou rien), en créant les groupes manquants. Les tâches déjà présentes dans leur groupe (libellé identique, casse/accents/espaces ignorés) ou répétées dans le lot sont ignorées et listées dans skipped. Avec dry_run = true, rien n'est écrit : le résultat montre ce qui serait créé. Responsable par défaut : marie.",
      toolset: 'todos',
      mode: 'W',
      access: access('edit'),
      idempotencyKey: true,
      input: z.object({
        items: z.array(zItem).min(1).max(100),
        dry_run: z.boolean().default(false),
      }),
      handler: async ({ items, dry_run }, ctx) => {
        const result = await deps.todos.addItems((items as z.infer<typeof zItem>[]).map(item => ({
          groupTitle: item.group_title, label: item.label, assignee: item.assignee, dueDate: item.due_date,
        })), dry_run);
        const created = result.created.map(task => ({
          id: dry_run ? null : task.id, group_title: task.groupTitle, label: task.label, assignee: task.assignee, due_date: task.dueDate || null,
        }));
        if (!dry_run) {
          ctx.audit.entityIds.push(...result.created.map(task => task.id), ...result.createdGroups.map(group => group.id));
          ctx.audit.after = { created: result.created.length, skipped: result.skipped.length, groups_created: result.createdGroups.map(group => group.title) };
        }
        const effects = [
          dry_run ? 'Simulation : aucune donnée écrite.' : `${result.created.length} tâche(s) créée(s).`,
          ...(result.createdGroups.length ? [`${dry_run ? 'Groupes qui seraient créés' : 'Groupes créés'} : ${result.createdGroups.map(group => `« ${group.title} »`).join(', ')}.`] : []),
          ...(result.skipped.length ? [`${result.skipped.length} doublon(s) ignoré(s).`] : []),
        ];
        return {
          dry_run,
          created,
          skipped: result.skipped.map(item => ({ index: item.index, group_title: item.groupTitle, label: item.label, reason: item.reason })),
          effects,
        };
      },
    },
    {
      name: 'todos_update_task',
      title: 'Modifier une tâche',
      description: "Modifie le libellé, le responsable, l'échéance (null pour l'effacer) et/ou l'état d'une tâche ; seuls les champs fournis changent. Pour changer de groupe, utiliser todos_move_task ; pour juste cocher, todos_set_task_done.",
      toolset: 'todos',
      mode: 'W',
      access: access('edit'),
      idempotent: true,
      input: z.object({
        task_id: zId,
        label: zLabel.optional(),
        assignee: zAssignee.optional(),
        due_date: zDate.nullable().optional(),
        done: z.boolean().optional(),
      }),
      handler: async (args, ctx) => {
        if (args.label === undefined && args.assignee === undefined && args.due_date === undefined && args.done === undefined) {
          throw new McpToolError('Aucune modification demandée : fournissez au moins un champ à changer.');
        }
        const before = findTask(await deps.todos.findAll(), args.task_id);
        const after = await deps.todos.updateTask(args.task_id, {
          label: args.label, assignee: args.assignee, done: args.done,
          dueDate: args.due_date === undefined ? undefined : (args.due_date ?? ''),
        });
        const task = findTask(after, args.task_id);
        ctx.audit.entityIds.push(args.task_id);
        ctx.audit.before = before;
        ctx.audit.after = task;
        return { task, effects: ['Tâche mise à jour.'] };
      },
    },
    {
      name: 'todos_set_task_done',
      title: 'Cocher ou décocher une tâche',
      description: "Marque une tâche comme faite (done = true, par défaut) ou à refaire (done = false). Sans effet si l'état est déjà celui demandé.",
      toolset: 'todos',
      mode: 'W',
      access: access('edit'),
      idempotent: true,
      input: z.object({ task_id: zId, done: z.boolean().default(true) }),
      handler: async ({ task_id, done }, ctx) => {
        const before = findTask(await deps.todos.findAll(), task_id);
        ctx.audit.entityIds.push(task_id);
        ctx.audit.before = before;
        if (before.done === done) {
          ctx.audit.after = before;
          return { task: before, effects: [`La tâche était déjà ${done ? 'faite' : 'à faire'} : rien à changer.`] };
        }
        const task = findTask(await deps.todos.updateTask(task_id, { done }), task_id);
        ctx.audit.after = task;
        return { task, effects: [done ? 'Tâche marquée comme faite.' : 'Tâche remise à faire.'] };
      },
    },
    {
      name: 'todos_move_task',
      title: 'Déplacer une tâche vers un autre groupe',
      description: "Déplace une tâche vers un autre groupe existant, sans changer ses autres champs. Sans effet si elle est déjà dans ce groupe.",
      toolset: 'todos',
      mode: 'W',
      access: access('edit'),
      idempotent: true,
      input: z.object({ task_id: zId, to_group_id: zId }),
      handler: async ({ task_id, to_group_id }, ctx) => {
        const groups = await deps.todos.findAll();
        const before = findTask(groups, task_id);
        const target = findGroup(groups, to_group_id);
        ctx.audit.entityIds.push(task_id);
        ctx.audit.before = before;
        if (before.group_id === to_group_id) {
          ctx.audit.after = before;
          return { task: before, effects: ['La tâche est déjà dans ce groupe : rien à changer.'] };
        }
        const task = findTask(await deps.todos.moveTask(task_id, to_group_id), task_id);
        ctx.audit.after = task;
        return { task, effects: [`Tâche déplacée de « ${before.group_title} » vers « ${target.title} ».`] };
      },
    },
    {
      name: 'todos_delete_task',
      title: 'Supprimer une tâche',
      description: "Supprime définitivement une tâche. Opération en deux étapes : le premier appel décrit l'impact et renvoie un confirmation_token à repasser pour exécuter. Pour la garder, préférer todos_set_task_done.",
      toolset: 'todos',
      mode: 'D',
      access: access('edit'),
      input: z.object({ task_id: zId }),
      preview: async ({ task_id }) => {
        const task = findTask(await deps.todos.findAll(), task_id);
        return {
          summary: `Supprimer la tâche « ${task.label} » du groupe « ${task.group_title} »${task.done ? '' : ' (non faite)'}.`,
          impact: { task: task.label, group: task.group_title, done: task.done },
        };
      },
      handler: async ({ task_id }, ctx) => {
        const task = findTask(await deps.todos.findAll(), task_id);
        await deps.todos.deleteTask(task_id);
        ctx.audit.entityIds.push(task_id);
        ctx.audit.before = task;
        return { deleted: { id: task.id, label: task.label, group_title: task.group_title }, effects: ['Tâche supprimée.'] };
      },
    },
  ];
};
