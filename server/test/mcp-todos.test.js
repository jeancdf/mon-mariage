const assert = require('node:assert/strict');
const { describe, it } = require('node:test');
const { BadRequestException, NotFoundException } = require('@nestjs/common');

const { TodosService, normalizeTodoText } = require('../dist/todos/todos.service.js');
const { TodoGroupEntity } = require('../dist/todos/todo-group.entity.js');
const { TodoTaskEntity } = require('../dist/todos/todo-task.entity.js');
const { todosTools } = require('../dist/mcp/tools/todos.tools.js');
const { McpToolError } = require('../dist/mcp/tools/tool-helpers.js');

/** In-memory repositories with a rollback-capable transaction, shaped like the TypeORM calls TodosService makes. */
const makeDb = (groups = [], tasks = []) => {
  let db = { groups: structuredClone(groups), tasks: structuredClone(tasks) };
  let sequence = 0;
  const writes = { count: 0 };
  const withTasks = group => ({ ...group, tasks: db.tasks.filter(task => task.groupId === group.id).map(task => ({ ...task })) });
  const upsert = (list, value) => {
    writes.count += 1;
    if (!value.id) value.id = `id${++sequence}`;
    const index = list.findIndex(item => item.id === value.id);
    const { tasks: _tasks, ...row } = value;
    if (index >= 0) list[index] = { ...list[index], ...row }; else list.push(row);
    return value;
  };
  const manager = {
    transaction: async work => {
      const snapshot = structuredClone(db);
      try {
        return await work(manager);
      } catch (error) {
        db = snapshot;
        throw error;
      }
    },
    getRepository: entity => (entity === TodoGroupEntity ? groupsRepository : tasksRepository),
  };
  const groupsRepository = {
    manager,
    find: async () => [...db.groups].sort((a, b) => a.title.localeCompare(b.title)).map(withTasks),
    findOne: async ({ where }) => { const group = db.groups.find(item => item.id === where.id); return group ? withTasks(group) : null; },
    create: value => ({ ...value }),
    save: async value => upsert(db.groups, value),
    delete: async id => {
      const before = db.groups.length;
      db.groups = db.groups.filter(group => group.id !== id);
      db.tasks = db.tasks.filter(task => task.groupId !== id);
      return { affected: before - db.groups.length };
    },
  };
  const tasksRepository = {
    manager,
    findOne: async ({ where }) => { const task = db.tasks.find(item => item.id === where.id); return task ? { ...task } : null; },
    create: value => ({ ...value }),
    save: async value => upsert(db.tasks, value),
    delete: async id => {
      const before = db.tasks.length;
      db.tasks = db.tasks.filter(task => task.id !== id);
      return { affected: before - db.tasks.length };
    },
  };
  return { service: new TodosService(groupsRepository, tasksRepository), state: () => db, writes };
};

const seed = () => makeDb(
  [{ id: 'g1', title: 'Cérémonie' }, { id: 'g2', title: 'Réception' }],
  [
    { id: 't1', groupId: 'g1', label: 'Réserver la mairie', done: false, assignee: 'marie', dueDate: '2027-01-10' },
    { id: 't2', groupId: 'g1', label: 'Choisir les alliances', done: true, assignee: 'elle', dueDate: '' },
    { id: 't3', groupId: 'g2', label: 'Goûter le menu', done: false, assignee: 'famille', dueDate: '2027-03-01' },
  ],
);

const makeCtx = () => ({ audit: { entityIds: [] }, can: () => true });
const makeTools = db => {
  const tools = Object.fromEntries(todosTools({ todos: db.service }).map(tool => [tool.name, tool]));
  const run = (name, args, ctx = makeCtx()) => tools[name].handler(tools[name].input.parse(args), ctx);
  return { tools, run };
};

describe('TodosService.addItems', () => {
  it('creates missing groups, trims, and dedupes against existing tasks and within the batch', async () => {
    const db = seed();
    const result = await db.service.addItems([
      { groupTitle: 'ceremonie', label: '  réserver  LA mairie ' },
      { groupTitle: 'Cérémonie', label: 'Fleurs', assignee: 'elle', dueDate: '2027-05-01' },
      { groupTitle: 'Cérémonie', label: 'FLEURS' },
      { groupTitle: 'Voyage de noces', label: 'Billets' },
    ]);
    assert.deepEqual(result.created.map(task => task.label), ['Fleurs', 'Billets']);
    assert.deepEqual(result.skipped.map(item => [item.index, item.reason]), [[0, 'already_exists'], [2, 'duplicate_in_batch']]);
    assert.deepEqual(result.createdGroups.map(group => group.title), ['Voyage de noces']);
    assert.equal(db.state().groups.length, 3);
    assert.equal(db.state().tasks.length, 5);
    assert.equal(db.state().tasks.find(task => task.label === 'Fleurs').assignee, 'elle');
    assert.equal(db.state().tasks.find(task => task.label === 'Billets').assignee, 'marie');
  });

  it('is atomic: a failing item rolls back groups and tasks created before it', async () => {
    const db = seed();
    await assert.rejects(
      db.service.addItems([{ groupTitle: 'Nouveau', label: 'A' }, { groupTitle: 'Cérémonie', label: '   ' }]),
      BadRequestException,
    );
    assert.equal(db.state().groups.length, 2);
    assert.equal(db.state().tasks.length, 3);
  });

  it('dry run reports the result but leaves nothing written', async () => {
    const db = seed();
    const result = await db.service.addItems([{ groupTitle: 'Nouveau', label: 'A' }, { groupTitle: 'Réception', label: 'B' }], true);
    assert.equal(result.created.length, 2);
    assert.equal(result.createdGroups.length, 1);
    assert.equal(db.state().groups.length, 2);
    assert.equal(db.state().tasks.length, 3);
  });

  it('normalizes accents, case and spaces', () => {
    assert.equal(normalizeTodoText('  Réserver   LA  Mairie '), 'reserver la mairie');
  });
});

describe('TodosService.moveTask', () => {
  it('changes only the group of the task', async () => {
    const db = seed();
    const groups = await db.service.moveTask('t1', 'g2');
    assert.deepEqual(groups.find(group => group.id === 'g2').tasks.map(task => task.id).sort(), ['t1', 't3']);
    const moved = db.state().tasks.find(task => task.id === 't1');
    assert.equal(moved.label, 'Réserver la mairie');
    assert.equal(moved.dueDate, '2027-01-10');
    assert.equal(moved.assignee, 'marie');
  });

  it('refuses unknown task or group without writing', async () => {
    const db = seed();
    await assert.rejects(db.service.moveTask('nope', 'g2'), NotFoundException);
    await assert.rejects(db.service.moveTask('t1', 'nope'), NotFoundException);
    assert.equal(db.state().tasks.find(task => task.id === 't1').groupId, 'g1');
  });
});

describe('todos tools', () => {
  it('has the expected tools and modes', () => {
    const { tools } = makeTools(seed());
    assert.deepEqual(Object.keys(tools), [
      'todos_list', 'todos_create_group', 'todos_rename_group', 'todos_delete_group', 'todos_create_task',
      'todos_add_items', 'todos_update_task', 'todos_set_task_done', 'todos_move_task', 'todos_delete_task',
    ]);
    for (const name of ['todos_delete_group', 'todos_delete_task']) assert.equal(tools[name].mode, 'D');
    assert.ok(tools.todos_delete_group.preview && tools.todos_delete_task.preview);
    assert.ok(tools.todos_create_task.idempotencyKey && tools.todos_add_items.idempotencyKey);
  });

  it('lists with filters and pagination', async () => {
    const { run } = makeTools(seed());
    let result = await run('todos_list', { done: false });
    assert.deepEqual(result.tasks.map(task => task.id), ['t1', 't3']);
    assert.equal(result.groups.find(group => group.id === 'g1').done_count, 1);
    result = await run('todos_list', { assignee: 'elle' });
    assert.deepEqual(result.tasks.map(task => task.id), ['t2']);
    result = await run('todos_list', { due_before: '2027-02-01' });
    assert.deepEqual(result.tasks.map(task => task.id), ['t1']);
    result = await run('todos_list', { text: 'MENU' });
    assert.deepEqual(result.tasks.map(task => task.id), ['t3']);
    result = await run('todos_list', { group_id: 'g1', limit: 1 });
    assert.equal(result.tasks.length, 1);
    assert.equal(result.total, 2);
    assert.ok(result.next_cursor);
    result = await run('todos_list', { group_id: 'g1', limit: 1, cursor: result.next_cursor });
    assert.equal(result.tasks.length, 1);
    assert.equal(result.next_cursor, null);
  });

  it('refuses assignees outside the product list', () => {
    const { tools } = makeTools(seed());
    assert.throws(() => tools.todos_create_task.input.parse({ group_id: 'g1', label: 'x', assignee: 'inconnu' }));
  });

  it('creates groups, refusing empty or duplicate titles', async () => {
    const db = seed();
    const { run, tools } = makeTools(db);
    const ctx = makeCtx();
    const created = await run('todos_create_group', { title: 'Voyage' }, ctx);
    assert.equal(created.group.title, 'Voyage');
    assert.deepEqual(ctx.audit.entityIds, [created.group.id]);
    await assert.rejects(run('todos_create_group', { title: 'cérémonie' }), McpToolError);
    assert.throws(() => tools.todos_create_group.input.parse({ title: '   ' }));
    assert.equal(db.state().groups.length, 3);
  });

  it('renames groups but not onto another group title', async () => {
    const db = seed();
    const { run } = makeTools(db);
    await assert.rejects(run('todos_rename_group', { group_id: 'g1', title: 'Réception' }), /existe déjà/);
    const renamed = await run('todos_rename_group', { group_id: 'g1', title: 'Mairie' });
    assert.equal(renamed.group.title, 'Mairie');
    assert.equal(renamed.group.task_count, 2);
  });

  it('previews and deletes a group with its tasks', async () => {
    const db = seed();
    const { tools } = makeTools(db);
    const preview = await tools.todos_delete_group.preview({ group_id: 'g1' }, makeCtx());
    assert.equal(preview.impact.tasks_deleted, 2);
    assert.equal(preview.impact.open_tasks_deleted, 1);
    assert.equal(db.state().groups.length, 2);
    const result = await tools.todos_delete_group.handler({ group_id: 'g1' }, makeCtx());
    assert.match(result.effects[0], /2 tâche/);
    assert.equal(db.state().tasks.length, 1);
  });

  it('creates a task by id or by title, with group creation only on request', async () => {
    const db = seed();
    const { run } = makeTools(db);
    const ctx = makeCtx();
    const byId = await run('todos_create_task', { group_id: 'g1', label: 'Robe', due_date: '2027-02-02' }, ctx);
    assert.equal(byId.task.group_id, 'g1');
    assert.equal(byId.task.assignee, 'marie');
    assert.equal(byId.task.due_date, '2027-02-02');
    assert.deepEqual(ctx.audit.entityIds, [byId.task.id]);
    const byTitle = await run('todos_create_task', { group_title: 'RECEPTION', label: 'Plan de table' });
    assert.equal(byTitle.task.group_id, 'g2');
    await assert.rejects(run('todos_create_task', { group_title: 'Inconnu', label: 'x' }), /n'existe pas/);
    await assert.rejects(run('todos_create_task', { label: 'x' }), /group_id, soit group_title/);
    await assert.rejects(run('todos_create_task', { group_id: 'g1', group_title: 'Cérémonie', label: 'x' }), McpToolError);
    const withGroup = await run('todos_create_task', { group_title: 'Inconnu', label: 'x', create_group_if_missing: true });
    assert.match(withGroup.effects.join(' '), /Groupe « Inconnu » créé/);
    assert.equal(withGroup.task.group_title, 'Inconnu');
    assert.equal(db.state().groups.length, 3);
  });

  it('todos_add_items honours dry_run and reports skipped duplicates', async () => {
    const db = seed();
    const { run } = makeTools(db);
    const dry = await run('todos_add_items', { items: [{ group_title: 'Cérémonie', label: 'Fleurs' }, { group_title: 'Cérémonie', label: 'reserver la mairie' }], dry_run: true });
    assert.equal(dry.dry_run, true);
    assert.equal(dry.created.length, 1);
    assert.equal(dry.skipped.length, 1);
    assert.equal(db.state().tasks.length, 3);
    const ctx = makeCtx();
    const real = await run('todos_add_items', { items: [{ group_title: 'Cérémonie', label: 'Fleurs' }] }, ctx);
    assert.equal(db.state().tasks.length, 4);
    assert.deepEqual(ctx.audit.entityIds, [real.created[0].id]);
    assert.throws(() => makeTools(db).tools.todos_add_items.input.parse({ items: Array.from({ length: 101 }, (_, index) => ({ group_title: 'g', label: `l${index}` })) }));
  });

  it('updates a task, merging fields and clearing the due date', async () => {
    const db = seed();
    const { run } = makeTools(db);
    await assert.rejects(run('todos_update_task', { task_id: 't1' }), /Aucune modification/);
    const ctx = makeCtx();
    const updated = await run('todos_update_task', { task_id: 't1', assignee: 'prestataire', due_date: null }, ctx);
    assert.equal(updated.task.assignee, 'prestataire');
    assert.equal(updated.task.due_date, null);
    assert.equal(updated.task.label, 'Réserver la mairie');
    assert.equal(ctx.audit.before.assignee, 'marie');
    await assert.rejects(run('todos_update_task', { task_id: 'nope', done: true }), /introuvable/);
  });

  it('sets done idempotently', async () => {
    const db = seed();
    const { run } = makeTools(db);
    const first = await run('todos_set_task_done', { task_id: 't1' });
    assert.equal(first.task.done, true);
    const again = await run('todos_set_task_done', { task_id: 't1' });
    assert.match(again.effects[0], /déjà/);
    const undone = await run('todos_set_task_done', { task_id: 't1', done: false });
    assert.equal(undone.task.done, false);
  });

  it('moves a task between groups and no-ops on the same group', async () => {
    const db = seed();
    const { run } = makeTools(db);
    const moved = await run('todos_move_task', { task_id: 't1', to_group_id: 'g2' });
    assert.equal(moved.task.group_title, 'Réception');
    assert.match(moved.effects[0], /déplacée/);
    const same = await run('todos_move_task', { task_id: 't1', to_group_id: 'g2' });
    assert.match(same.effects[0], /déjà/);
    await assert.rejects(run('todos_move_task', { task_id: 't1', to_group_id: 'nope' }), /Groupe introuvable/);
  });

  it('previews and deletes a task', async () => {
    const db = seed();
    const { tools } = makeTools(db);
    const preview = await tools.todos_delete_task.preview({ task_id: 't3' }, makeCtx());
    assert.match(preview.summary, /Goûter le menu/);
    assert.equal(db.state().tasks.length, 3);
    await tools.todos_delete_task.handler({ task_id: 't3' }, makeCtx());
    assert.equal(db.state().tasks.length, 2);
  });
});
