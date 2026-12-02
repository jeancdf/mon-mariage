const assert = require('node:assert/strict');
const { describe, it, beforeEach } = require('node:test');

const { FinalWeeksService } = require('../dist/final-weeks/final-weeks.service.js');
const { finalWeeksTools } = require('../dist/mcp/tools/final-weeks.tools.js');

const CONFIG = { weddingDate: '2026-12-20', preparationStart: '2026-12-01', dailyStart: '2026-12-14' };
const ORGANIZER = { id: 'acc-org', isOrganizer: true, guestId: null, status: 'active' };
const COOK = { id: 'acc-cook', isOrganizer: false, guestId: 'g1', status: 'active', email: 'cook@example.org' };
const DISABLED = { id: 'acc-off', isOrganizer: false, guestId: null, status: 'disabled', email: 'off@example.org' };

const makeEnv = () => {
  const state = {
    presences: [], meals: [], cooks: [], tasks: [], assignees: [], writes: 0, nextId: 1,
    guests: [
      { id: 'g1', firstName: 'Camille', lastName: 'Durand', hasPlusOne: true, plusOneName: 'Alex', kids: [{ id: 'k1', name: 'Léa' }], organizationRole: '' },
      { id: 'g2', firstName: 'Paul', lastName: 'Martin', hasPlusOne: false, kids: [], organizationRole: '' },
    ],
    accounts: [ORGANIZER, COOK, DISABLED],
  };
  const id = prefix => `${prefix}${state.nextId++}`;
  const taskView = task => ({ ...task, assignees: state.assignees.filter(row => row.taskId === task.id).map(row => ({ accountId: row.accountId })) });
  const mealView = meal => ({ ...meal, cooks: state.cooks.filter(row => row.mealId === meal.id).map(row => ({ accountId: row.accountId })) });

  const presencesRepository = {
    find: async () => state.presences,
    findOne: async ({ where }) => state.presences.find(item => item.guestPersonId === where.guestPersonId) ?? null,
    create: value => ({ id: id('p'), ...value }),
    save: async value => { state.writes += 1; if (!state.presences.includes(value)) state.presences.push(value); return value; },
  };
  const mealsRepository = {
    find: async () => [...state.meals].sort((a, b) => a.date.localeCompare(b.date)).map(mealView),
    findOne: async ({ where }) => {
      const meal = state.meals.find(item => item.date === where.date && item.kind === where.kind);
      return meal ? mealView(meal) : null;
    },
    create: value => ({ id: id('m'), ...value }),
    save: async value => {
      state.writes += 1;
      const { cooks, ...plain } = value;
      const index = state.meals.findIndex(item => item.id === plain.id);
      if (index >= 0) state.meals[index] = plain; else state.meals.push(plain);
      return plain;
    },
  };
  const cooksRepository = {
    delete: async ({ mealId }) => { state.writes += 1; state.cooks = state.cooks.filter(row => row.mealId !== mealId); },
    insert: async rows => { state.writes += 1; state.cooks.push(...rows); },
  };
  const tasksRepository = {
    find: async () => [...state.tasks].sort((a, b) => a.scheduledAt - b.scheduledAt).map(taskView),
    findOne: async ({ where }) => { const task = state.tasks.find(item => item.id === where.id); return task ? taskView(task) : null; },
    create: value => ({ id: id('t'), ...value }),
    save: async value => {
      state.writes += 1;
      const { assignees, ...plain } = value;
      const index = state.tasks.findIndex(item => item.id === plain.id);
      if (index >= 0) state.tasks[index] = plain; else state.tasks.push(plain);
      return plain;
    },
    delete: async taskId => {
      const before = state.tasks.length;
      state.tasks = state.tasks.filter(item => item.id !== taskId);
      state.assignees = state.assignees.filter(row => row.taskId !== taskId);
      state.writes += 1;
      return { affected: before - state.tasks.length };
    },
  };
  const assigneesRepository = {
    delete: async ({ taskId }) => { state.writes += 1; state.assignees = state.assignees.filter(row => row.taskId !== taskId); },
    insert: async rows => { state.writes += 1; state.assignees.push(...rows); },
  };
  const guestsRepository = { find: async () => state.guests };
  const accountsRepository = {
    find: async options => {
      const wanted = options?.where?.id?.value;
      return wanted ? state.accounts.filter(account => wanted.includes(account.id)) : state.accounts;
    },
  };
  const roomsRepository = { find: async () => [] };
  const eventConfig = { getConfiguration: () => CONFIG, getTimeZone: () => 'Europe/Paris' };
  const service = new FinalWeeksService(
    presencesRepository, mealsRepository, cooksRepository, tasksRepository, assigneesRepository,
    guestsRepository, accountsRepository, roomsRepository, eventConfig,
  );
  const tools = Object.fromEntries(finalWeeksTools({ finalWeeks: service, eventConfig }).map(tool => [tool.name, tool]));
  const ctx = () => ({ account: ORGANIZER, audit: { entityIds: [] } });
  const call = async (name, args, context = ctx()) => {
    const tool = tools[name];
    const parsed = tool.input.parse(args);
    return { result: await tool.handler(parsed, context), ctx: context };
  };
  return { state, tools, call, ctx, service };
};

describe('final weeks MCP tools', () => {
  let env;
  beforeEach(() => { env = makeEnv(); });

  it('declares every tool with consistent metadata', () => {
    const names = Object.keys(env.tools).sort();
    assert.deepEqual(names, [
      'final_weeks_create_tasks', 'final_weeks_delete_task', 'final_weeks_get_hub', 'final_weeks_list_meals',
      'final_weeks_list_tasks', 'final_weeks_save_meal', 'final_weeks_set_task_status', 'final_weeks_update_presence',
      'final_weeks_update_task',
    ]);
    for (const tool of Object.values(env.tools)) {
      assert.equal(tool.toolset, 'final_weeks');
      assert.ok(tool.access.length > 0);
      assert.ok(tool.mode !== 'R' ? tool.access[0].level === 'edit' : tool.access[0].level === 'view');
    }
    assert.equal(env.tools.final_weeks_create_tasks.idempotencyKey, true);
    assert.equal(env.tools.final_weeks_delete_task.mode, 'D');
    assert.equal(typeof env.tools.final_weeks_delete_task.preview, 'function');
  });

  it('creates a single task converting Paris time and reports the new entity', async () => {
    const { result, ctx } = await env.call('final_weeks_create_tasks', {
      title: 'Courses', scheduled_at: '2026-12-05T10:00', ends_at: '2026-12-05T11:30', category: 'groceries',
      assignee_account_ids: ['acc-cook'],
    });
    assert.equal(result.count, 1);
    assert.equal(result.created[0].scheduled_at, '2026-12-05T10:00');
    assert.equal(result.created[0].ends_at, '2026-12-05T11:30');
    assert.equal(result.created[0].assignees[0].account_id, 'acc-cook');
    assert.equal(env.state.tasks[0].scheduledAt.toISOString(), '2026-12-05T09:00:00.000Z');
    assert.deepEqual(ctx.audit.entityIds, [env.state.tasks[0].id]);
  });

  it('expands a weekday recurrence into separate occurrences', async () => {
    // 2026-12-07 is a Monday; Monday and Wednesday (1, 3) until the 16th: 7, 9, 14, 16.
    const { result } = await env.call('final_weeks_create_tasks', {
      title: 'Ménage', scheduled_at: '2026-12-07T09:00', category: 'cleaning',
      recurrence: { type: 'weekdays', weekdays: [1, 3], until_date: '2026-12-16' },
    });
    assert.equal(result.count, 4);
    assert.equal(env.state.tasks.length, 4);
    assert.match(result.effects[0], /4 occurrences/);
  });

  it('refuses invalid creations without writing anything', async () => {
    await assert.rejects(env.call('final_weeks_create_tasks', { title: 'X', scheduled_at: '2026-12-05T10:00', ends_at: '2026-12-05T09:00', category: 'other' }), /fin doit être postérieure/);
    await assert.rejects(env.call('final_weeks_create_tasks', { title: 'X', scheduled_at: '2026-12-05T10:00', category: 'other', recurrence: { type: 'weekdays' } }), /weekdays/);
    await assert.rejects(env.call('final_weeks_create_tasks', { title: 'X', scheduled_at: '2026-12-05T10:00', category: 'other', assignee_account_ids: ['acc-off'] }), /introuvable ou désactivé/);
    await assert.rejects(env.call('final_weeks_create_tasks', { title: 'X', scheduled_at: '2027-02-01T10:00', category: 'other' }), /D−56/);
    assert.throws(() => env.tools.final_weeks_create_tasks.input.parse({ title: 'X', scheduled_at: 'demain', category: 'other' }));
    assert.throws(() => env.tools.final_weeks_create_tasks.input.parse({ title: 'X', scheduled_at: '2026-12-05T10:00', category: 'nope' }));
    assert.equal(env.state.writes, 0);
  });

  it('updates only the given fields and keeps the duration when moving the start', async () => {
    await env.call('final_weeks_create_tasks', { title: 'Courses', scheduled_at: '2026-12-05T10:00', ends_at: '2026-12-05T11:00', category: 'groceries' });
    const taskId = env.state.tasks[0].id;
    const { result, ctx } = await env.call('final_weeks_update_task', { task_id: taskId, scheduled_at: '2026-12-06T14:00', notes: 'Marché' });
    assert.equal(result.task.scheduled_at, '2026-12-06T14:00');
    assert.equal(result.task.ends_at, '2026-12-06T15:00');
    assert.equal(result.task.notes, 'Marché');
    assert.equal(result.task.title, 'Courses');
    assert.equal(ctx.audit.before.scheduledAt.slice(0, 10), '2026-12-05');
    const cleared = await env.call('final_weeks_update_task', { task_id: taskId, ends_at: null });
    assert.equal(cleared.result.task.ends_at, null);
  });

  it('refuses an update with an unknown assignee before touching the task', async () => {
    await env.call('final_weeks_create_tasks', { title: 'Courses', scheduled_at: '2026-12-05T10:00', category: 'groceries' });
    const taskId = env.state.tasks[0].id;
    const writes = env.state.writes;
    await assert.rejects(env.call('final_weeks_update_task', { task_id: taskId, title: 'Autre', assignee_account_ids: ['ghost'] }), /introuvable ou désactivé/);
    await assert.rejects(env.call('final_weeks_update_task', { task_id: 'nope', title: 'Autre' }), /Responsabilité introuvable/);
    assert.equal(env.state.writes, writes);
    assert.equal(env.state.tasks[0].title, 'Courses');
    assert.throws(() => env.tools.final_weeks_update_task.input.parse({ task_id: taskId }), /au moins un champ/);
  });

  it('sets a task status', async () => {
    await env.call('final_weeks_create_tasks', { title: 'Courses', scheduled_at: '2026-12-05T10:00', category: 'groceries' });
    const taskId = env.state.tasks[0].id;
    const { result } = await env.call('final_weeks_set_task_status', { task_id: taskId, status: 'done' });
    assert.equal(result.previous_status, 'todo');
    assert.equal(env.state.tasks[0].status, 'done');
    const again = await env.call('final_weeks_set_task_status', { task_id: taskId, status: 'done' });
    assert.match(again.result.effects[0], /déjà/);
  });

  it('previews then deletes a single occurrence of a series', async () => {
    await env.call('final_weeks_create_tasks', {
      title: 'Ménage', scheduled_at: '2026-12-07T09:00', category: 'cleaning', assignee_account_ids: ['acc-cook'],
      recurrence: { type: 'daily', until_date: '2026-12-09' },
    });
    assert.equal(env.state.tasks.length, 3);
    const taskId = env.state.tasks[1].id;
    const writes = env.state.writes;
    const preview = await env.tools.final_weeks_delete_task.preview({ task_id: taskId }, env.ctx());
    assert.equal(env.state.writes, writes);
    assert.match(preview.summary, /Ménage/);
    assert.match(preview.summary, /2026-12-08 à 09:00/);
    assert.match(preview.summary, /Seule cette occurrence/);
    assert.match(preview.summary, /Camille Durand/);
    assert.equal(preview.impact.part_of_series, true);
    await env.call('final_weeks_delete_task', { task_id: taskId });
    assert.equal(env.state.tasks.length, 2);
    assert.ok(!env.state.tasks.some(task => task.id === taskId));
    await assert.rejects(env.tools.final_weeks_delete_task.preview({ task_id: 'nope' }, env.ctx()), /introuvable/);
  });

  it('lists tasks with filters and pagination', async () => {
    await env.call('final_weeks_create_tasks', { title: 'A', scheduled_at: '2026-12-03T10:00', category: 'groceries', assignee_account_ids: ['acc-cook'] });
    await env.call('final_weeks_create_tasks', { title: 'B', scheduled_at: '2026-12-10T10:00', category: 'cooking' });
    await env.call('final_weeks_create_tasks', { title: 'C', scheduled_at: '2026-12-12T10:00', category: 'cooking' });
    await env.call('final_weeks_set_task_status', { task_id: env.state.tasks[2].id, status: 'done' });
    const names = async args => (await env.call('final_weeks_list_tasks', args)).result.tasks.map(task => task.title);
    assert.deepEqual(await names({}), ['A', 'B', 'C']);
    assert.deepEqual(await names({ category: 'cooking' }), ['B', 'C']);
    assert.deepEqual(await names({ assignee_id: 'acc-cook' }), ['A']);
    assert.deepEqual(await names({ status: 'done' }), ['C']);
    assert.deepEqual(await names({ from: '2026-12-10', to: '2026-12-11' }), ['B']);
    const page = (await env.call('final_weeks_list_tasks', { limit: 2 })).result;
    assert.equal(page.tasks.length, 2);
    assert.equal(page.total, 3);
    assert.ok(page.next_cursor);
    await assert.rejects(env.call('final_weeks_list_tasks', { from: '2026-12-12', to: '2026-12-01' }), /précéder/);
  });

  it('updates presence and derives meal headcounts like the hub', async () => {
    const { result } = await env.call('final_weeks_update_presence', {
      person_id: 'g1', arrival_at: '2026-12-10T09:00', departure_at: '2026-12-12T18:00',
      meal_selections: { '2026-12-11': ['lunch', 'dinner'], '2026-12-13': ['lunch'] },
    });
    assert.equal(result.person.arrival_at, '2026-12-10T09:00');
    assert.equal(result.person.meal_days, 2);
    await env.call('final_weeks_update_presence', { person_id: 'g1__plus_one', arrival_at: '2026-12-10T09:00', departure_at: '2026-12-12T18:00', meal_selections: { '2026-12-11': ['lunch'] } });
    await env.call('final_weeks_save_meal', { date: '2026-12-11', kind: 'lunch', menu: 'Quiche' });
    await env.call('final_weeks_save_meal', { date: '2026-12-11', kind: 'dinner', menu: 'Soupe' });
    const meals = (await env.call('final_weeks_list_meals', {})).result.meals;
    assert.equal(meals.find(meal => meal.kind === 'lunch').headcount, 2);
    assert.equal(meals.find(meal => meal.kind === 'dinner').headcount, 1);
    const hub = (await env.call('final_weeks_get_hub', {})).result;
    assert.equal(hub.meals.find(meal => meal.kind === 'lunch').headcount, 2);
  });

  it('refuses invalid presence updates without writing', async () => {
    await assert.rejects(env.call('final_weeks_update_presence', { person_id: 'nobody', arrival_at: '2026-12-10T09:00' }), /Personne introuvable/);
    await assert.rejects(env.call('final_weeks_update_presence', { person_id: 'g1', arrival_at: '2026-12-12T09:00', departure_at: '2026-12-10T09:00' }), /postérieur/);
    await assert.rejects(env.call('final_weeks_update_presence', { person_id: 'g1', arrival_at: '2027-03-01T09:00' }), /D−56/);
    assert.throws(() => env.tools.final_weeks_update_presence.input.parse({ person_id: 'g1' }));
    assert.throws(() => env.tools.final_weeks_update_presence.input.parse({ person_id: 'g1', meal_selections: { '2026-12-11': ['brunch'] } }));
    assert.throws(() => env.tools.final_weeks_update_presence.input.parse({ person_id: 'g1', meal_selections: { demain: ['lunch'] } }));
    assert.equal(env.state.writes, 0);
  });

  it('keeps the departure check against the stored arrival', async () => {
    await env.call('final_weeks_update_presence', { person_id: 'g2', arrival_at: '2026-12-10T09:00' });
    await assert.rejects(env.call('final_weeks_update_presence', { person_id: 'g2', departure_at: '2026-12-09T09:00' }), /postérieur/);
    const cleared = await env.call('final_weeks_update_presence', { person_id: 'g2', arrival_at: null });
    assert.equal(cleared.result.person.arrival_at, null);
  });

  it('saves a meal, then updates it, with cooks validated up front', async () => {
    const created = await env.call('final_weeks_save_meal', { date: '2026-12-11', kind: 'dinner', menu: 'Soupe', cook_account_ids: ['acc-cook'] });
    assert.equal(created.result.effects[0], 'Repas créé.');
    assert.equal(created.result.meal.cooks[0].account_id, 'acc-cook');
    const updated = await env.call('final_weeks_save_meal', { date: '2026-12-11', kind: 'dinner', notes: 'Sans gluten' });
    assert.equal(updated.result.effects[0], 'Repas existant mis à jour.');
    assert.equal(updated.result.meal.menu, 'Soupe');
    assert.equal(updated.result.meal.cooks.length, 1);
    const cleared = await env.call('final_weeks_save_meal', { date: '2026-12-11', kind: 'dinner', cook_account_ids: [] });
    assert.equal(cleared.result.meal.cooks.length, 0);

    const writes = env.state.writes;
    await assert.rejects(env.call('final_weeks_save_meal', { date: '2026-12-12', kind: 'lunch', menu: 'Pâtes', cook_account_ids: ['ghost'] }), /introuvable ou désactivé/);
    await assert.rejects(env.call('final_weeks_save_meal', { date: '2027-05-01', kind: 'lunch', menu: 'Pâtes' }), /D−56/);
    assert.equal(env.state.writes, writes);
    assert.equal(env.state.meals.length, 1);
    assert.throws(() => env.tools.final_weeks_save_meal.input.parse({ date: '2026-12-11', kind: 'brunch', menu: 'x' }));
    assert.throws(() => env.tools.final_weeks_save_meal.input.parse({ date: '2026-12-11', kind: 'lunch' }));
  });

  it('filters meals by date range', async () => {
    await env.call('final_weeks_save_meal', { date: '2026-12-05', kind: 'lunch', menu: 'A' });
    await env.call('final_weeks_save_meal', { date: '2026-12-15', kind: 'lunch', menu: 'B' });
    const { result } = await env.call('final_weeks_list_meals', { from: '2026-12-10' });
    assert.deepEqual(result.meals.map(meal => meal.menu), ['B']);
  });

  it('never exposes invite tokens or secrets in the hub', async () => {
    env.state.guests[0].inviteToken = 'SECRET-TOKEN';
    env.state.guests[0].inviteTokenCreatedAt = new Date();
    const { result } = await env.call('final_weeks_get_hub', {});
    const text = JSON.stringify(result);
    assert.ok(!/SECRET-TOKEN|inviteToken|passwordHash|email/i.test(text));
    assert.equal(result.people.length, 4);
    assert.deepEqual(Object.keys(result.tasks_by_status).sort(), ['cancelled', 'done', 'in_progress', 'todo']);
  });
});
