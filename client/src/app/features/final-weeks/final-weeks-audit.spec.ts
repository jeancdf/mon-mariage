import { TestBed } from '@angular/core/testing';
import { ActivatedRoute } from '@angular/router';
import { AuthService } from '../../auth/auth.service';
import {
  FinalWeeksApiService,
  FinalWeeksHub,
  FinalWeeksMeal,
  FinalWeeksPerson,
  FinalWeeksTask,
} from '../../data/final-weeks-api.service';
import { ToastService } from '../../shared/toast.service';
import { FinalWeeksComponent } from './final-weeks.component';

type TestAccount = FinalWeeksHub['accounts'][number] & { disabled?: boolean };

function createHub(): FinalWeeksHub {
  const accounts: TestAccount[] = [
    { id: 'acc-org', guestId: null, name: 'Organisateur', status: 'active', disabled: false },
    { id: 'acc-alice', guestId: 'p-alice', name: 'Alice', status: 'active', disabled: false },
    { id: 'acc-disabled', guestId: 'p-bob', name: 'Bob', status: 'disabled', disabled: true },
  ];
  const people: FinalWeeksPerson[] = [
    {
      id: 'p-alice',
      guestId: 'p-alice',
      firstName: 'Alice',
      lastName: 'Dupont',
      primary: true,
      organizationRole: 'witness',
      arrivalAt: '2027-07-14T10:00:00.000Z',
      departureAt: '2027-07-18T10:00:00.000Z',
      mealSelections: { '2027-07-15': ['lunch'] },
      account: { id: 'acc-alice', status: 'active' },
      room: null,
    },
    {
      id: 'p-bob',
      guestId: 'p-bob',
      firstName: 'Bob',
      lastName: 'Martin',
      primary: true,
      organizationRole: 'friend_cousin',
      arrivalAt: '2027-07-14T10:00:00.000Z',
      departureAt: '2027-07-18T10:00:00.000Z',
      mealSelections: {},
      account: { id: 'acc-disabled', status: 'disabled' },
      room: null,
    },
  ];
  const tasks: FinalWeeksTask[] = [
    {
      id: 't-1',
      title: 'Installer les tables',
      notes: '',
      category: 'wedding',
      scheduledAt: '2027-07-14T18:00:00.000Z',
      endsAt: '2027-07-16T10:00:00.000Z',
      status: 'todo',
      recurrenceGroupId: null,
      assigneeIds: ['acc-alice', 'acc-disabled'],
    },
  ];
  const meals: FinalWeeksMeal[] = [
    {
      id: 'm-1',
      date: '2027-07-15',
      kind: 'lunch',
      menu: 'Salade',
      notes: '',
      cookIds: ['acc-alice', 'acc-disabled'],
      headcount: 42,
    },
  ];
  return {
    config: {
      weddingDate: '2027-07-17',
      weddingPlace: 'Domaine',
      preparationStart: '2027-05-22',
      dailyStart: '2027-07-10',
      today: '2027-07-15',
      phase: 'daily',
    },
    summary: {
      currentlyPresent: 2,
      todayMeals: { breakfast: 0, lunch: 42, dinner: 0 },
      unfinished: 1,
      unassigned: 0,
      overdue: 0,
      completion: 0,
    },
    people,
    meals,
    tasks,
    accounts,
  };
}

describe('FinalWeeksComponent audit fixes', () => {
  let savePresence: ReturnType<typeof vi.fn>;
  let saveMeal: ReturnType<typeof vi.fn>;
  let updateTask: ReturnType<typeof vi.fn>;
  let createTask: ReturnType<typeof vi.fn>;
  let deleteTask: ReturnType<typeof vi.fn>;
  let toast: { success: ReturnType<typeof vi.fn>; error: ReturnType<typeof vi.fn> };
  let authMock: {
    isOrganizer: () => boolean;
    can: (section: string, level?: string) => boolean;
    account: () => { id: string; guestId: string | null } | null;
  };

  async function createComponent(overrides?: Partial<typeof authMock>): Promise<FinalWeeksComponent> {
    savePresence = vi.fn().mockResolvedValue(undefined);
    saveMeal = vi.fn().mockResolvedValue(undefined);
    updateTask = vi.fn().mockResolvedValue(undefined);
    createTask = vi.fn().mockResolvedValue(undefined);
    deleteTask = vi.fn().mockResolvedValue(undefined);
    toast = { success: vi.fn(), error: vi.fn() };
    authMock = {
      isOrganizer: () => true,
      can: () => true,
      account: () => ({ id: 'acc-org', guestId: null }),
      ...overrides,
    };

    TestBed.configureTestingModule({
      providers: [
        {
          provide: FinalWeeksApiService,
          useValue: {
            load: async () => structuredClone(createHub()),
            savePresence,
            saveMeal,
            updateTask,
            createTask,
            deleteTask,
          },
        },
        { provide: AuthService, useValue: authMock },
        { provide: ToastService, useValue: toast },
        { provide: ActivatedRoute, useValue: { snapshot: { data: { finalWeeksPage: 'gantt' } } } },
      ],
    });

    const component = TestBed.runInInjectionContext(() => new FinalWeeksComponent());
    await Promise.resolve();
    await Promise.resolve();
    return component;
  }

  it('C5: ignores empty/invalid dates in selectDay and guards date formatting and ganttRows', async () => {
    const component = await createComponent();
    expect(component.selectedDate()).toBe('2027-07-15');

    component.setGanttMode('day');
    component.selectDay('');
    expect(component.selectedDate()).toBe('2027-07-15');
    component.selectDay('not-a-date');
    expect(component.selectedDate()).toBe('2027-07-15');
    component.selectDay('2027-02-31');
    expect(component.selectedDate()).toBe('2027-07-15');
    expect(() => component.ganttRows()).not.toThrow();

    component.selectedDate.set('');
    expect(() => component.ganttRows()).not.toThrow();
    expect(component.ganttRows()).toEqual([]);

    expect(() => component.formatDate('')).not.toThrow();
    expect(component.formatDate('')).toBe('');
    expect(() => component.formatDate('invalid')).not.toThrow();
    expect(component.formatDate('invalid')).toBe('');
    expect(() => component.shortDate('')).not.toThrow();
    expect(component.shortDate('')).toBe('');
    expect(() => component.shortDate('2027-99-99')).not.toThrow();
    expect(component.shortDate('2027-99-99')).toBe('');
  });

  it('M38: filters disabled accounts from new selections, marks them as disabled when referenced, and strips them on save', async () => {
    const component = await createComponent();

    expect(component.activeAccounts().map(account => account.id)).toEqual(['acc-org', 'acc-alice']);

    component.openNewTask();
    expect(component.taskFormAccounts().map(account => account.id)).toEqual(['acc-org', 'acc-alice']);

    const task = component.hub()!.tasks[0];
    component.editTask(task);
    expect(component.taskFormAccounts().map(account => account.id)).toEqual(['acc-org', 'acc-alice', 'acc-disabled']);
    expect(component.accountName('acc-disabled')).toBe('Bob (désactivé)');

    await component.submitTask();
    expect(updateTask).toHaveBeenCalledWith('t-1', expect.objectContaining({
      assigneeIds: ['acc-alice'],
    }));

    component.editTask(task);
    component.toggleTaskAssignee('acc-disabled');
    expect(component.taskForm.assigneeIds).toEqual(['acc-alice']);

    const meal = component.mealFor('lunch');
    expect(component.mealCookAccounts(meal).map(account => account.id)).toEqual(['acc-org', 'acc-alice', 'acc-disabled']);
    expect(meal.headcount).toBe(42);
    await component.saveMeal(meal);
    expect(saveMeal).toHaveBeenCalledWith(expect.objectContaining({
      cookIds: ['acc-alice'],
    }));
  });

  it('M39: prevents read-only users from editing their own presence, assigned meals, or assigned tasks', async () => {
    const component = await createComponent({
      isOrganizer: () => false,
      can: () => false,
      account: () => ({ id: 'acc-alice', guestId: 'p-alice' }),
    });

    const alice = component.hub()!.people[0];
    const meal = component.mealFor('lunch');
    const task = component.hub()!.tasks[0];

    expect(component.canEditPerson(alice)).toBe(false);
    expect(component.canEditMeal(meal)).toBe(false);
    expect(component.canUpdateTask(task)).toBe(false);

    await component.togglePersonMeal(alice, 'dinner');
    await component.savePresence(alice);
    await component.saveMeal(meal);
    await component.updateTaskStatus(task, 'done');

    expect(savePresence).not.toHaveBeenCalled();
    expect(saveMeal).not.toHaveBeenCalled();
    expect(updateTask).not.toHaveBeenCalled();

    authMock.can = (_section, level) => level === 'edit';
    expect(component.canEditPerson(alice)).toBe(true);
    expect(component.canEditMeal(meal)).toBe(true);
    expect(component.canUpdateTask(task)).toBe(true);
  });

  it('M40: does not mutate mealSelections before savePresence, rolls back cleanly on error, and keeps other cards drafts', async () => {
    const component = await createComponent();
    const alice = component.hub()!.people[0];
    const bob = component.hub()!.people[1];

    // Unsaved draft on another person's card
    bob.arrivalAt = '2027-07-13T12:00:00.000Z';

    savePresence.mockRejectedValueOnce(new Error('Network error'));
    await component.togglePersonMeal(alice, 'dinner');

    expect(toast.error).toHaveBeenCalled();
    expect(alice.mealSelections['2027-07-15']).toEqual(['lunch']);
    expect(component.hub()!.people[0].mealSelections['2027-07-15']).toEqual(['lunch']);
    expect(component.hub()!.people[1].arrivalAt).toBe('2027-07-13T12:00:00.000Z');

    savePresence.mockResolvedValueOnce(undefined);
    await component.togglePersonMeal(alice, 'dinner');

    expect(component.hub()!.people[0].mealSelections['2027-07-15']).toEqual(['lunch', 'dinner']);
    expect(component.hub()!.people[1].arrivalAt).toBe('2027-07-13T12:00:00.000Z');
  });

  it('Mineur #25: keeps selectedDate in Gantt day mode when clicked task already intersects selectedDate', async () => {
    const component = await createComponent();
    component.setGanttMode('day');
    expect(component.selectedDate()).toBe('2027-07-15');

    const multiDayTask = component.hub()!.tasks[0];
    component.selectTask(multiDayTask);
    expect(component.selectedTaskId()).toBe('t-1');
    expect(component.selectedDate()).toBe('2027-07-15');
  });
});
