import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, RouterLink, RouterLinkActive } from '@angular/router';
import { AuthService } from '../../auth/auth.service';
import {
  FinalWeeksApiService,
  FinalWeeksHub,
  FinalWeeksMeal,
  FinalWeeksPerson,
  FinalWeeksTask,
  MealKind,
  TaskCategory,
  TaskPayload,
  TaskStatus,
} from '../../data/final-weeks-api.service';
import { ConfirmDialogComponent } from '../../shared/confirm-dialog.component';
import { IconComponent } from '../../shared/icon.component';
import { ToastService } from '../../shared/toast.service';

interface GanttDay {
  date: string;
  label: string;
  detail: string;
}

interface GanttTaskItem {
  task: FinalWeeksTask;
  left: number;
  width: number;
  lane: number;
}

interface GanttRange {
  left: number;
  width: number;
}

interface GanttRow {
  id: string;
  name: string;
  subtitle: string;
  person: FinalWeeksPerson | null;
  tasks: GanttTaskItem[];
  presence: GanttRange | null;
  trackHeight: number;
}

type FinalWeeksPage = 'gantt' | 'tasks' | 'presence' | 'meals';
type GanttMode = 'week' | 'day';
type FinalWeeksAccount = FinalWeeksHub['accounts'][number] & { disabled?: boolean };

const DEFAULT_TASK_DURATION = 2 * 60 * 60 * 1000;

const MEALS: Array<{ value: MealKind; label: string }> = [
  { value: 'breakfast', label: 'Petit-déjeuner' },
  { value: 'lunch', label: 'Déjeuner' },
  { value: 'dinner', label: 'Dîner' },
];

const CATEGORIES: Array<{ value: TaskCategory; label: string }> = [
  { value: 'groceries', label: 'Courses' },
  { value: 'errands', label: 'Trajets / commissions' },
  { value: 'cooking', label: 'Cuisine' },
  { value: 'cleaning', label: 'Ménage' },
  { value: 'wedding', label: 'Mariage' },
  { value: 'other', label: 'Autre' },
];

@Component({
  selector: 'app-final-weeks',
  standalone: true,
  imports: [FormsModule, RouterLink, RouterLinkActive, IconComponent, ConfirmDialogComponent],
  templateUrl: './final-weeks.component.html',
})
export class FinalWeeksComponent {
  private readonly api = inject(FinalWeeksApiService);
  private readonly toast = inject(ToastService);
  private readonly route = inject(ActivatedRoute);
  readonly auth = inject(AuthService);
  readonly page = (this.route.snapshot.data['finalWeeksPage'] ?? 'gantt') as FinalWeeksPage;

  readonly hub = signal<FinalWeeksHub | null>(null);
  readonly loading = signal(true);
  readonly saving = signal(false);
  readonly selectedDate = signal('');
  readonly selectedTaskId = signal<string | null>(null);
  readonly showTaskForm = signal(false);
  readonly ganttMode = signal<GanttMode>('week');
  readonly meals = MEALS;
  readonly categories = CATEGORIES;
  readonly ganttHours = [0, 3, 6, 9, 12, 15, 18, 21];
  readonly weekdays = [
    { value: 1, label: 'Lun' }, { value: 2, label: 'Mar' }, { value: 3, label: 'Mer' },
    { value: 4, label: 'Jeu' }, { value: 5, label: 'Ven' }, { value: 6, label: 'Sam' },
    { value: 0, label: 'Dim' },
  ];
  taskPendingDeletion: FinalWeeksTask | null = null;
  editingTaskId: string | null = null;
  taskForm = this.emptyTaskForm();
  private readonly mealDrafts = new Map<string, FinalWeeksMeal>();

  readonly activeAccounts = computed<FinalWeeksAccount[]>(() =>
    ((this.hub()?.accounts ?? []) as FinalWeeksAccount[]).filter(account => !this.isDisabledAccount(account)),
  );

  readonly ganttDays = computed<GanttDay[]>(() => {
    const hub = this.hub();
    if (!hub || !this.isIsoDate(hub.config.dailyStart)) return [];
    const days: GanttDay[] = [];
    for (let offset = 0; offset <= 7; offset += 1) {
      const date = this.addDays(hub.config.dailyStart, offset);
      if (!date) continue;
      days.push({
        date,
        label: offset === 7 ? 'Jour J' : `J−${7 - offset}`,
        detail: this.shortDate(date),
      });
    }
    return days;
  });

  readonly ganttRows = computed<GanttRow[]>(() => {
    const hub = this.hub();
    if (!hub) return [];
    const dayMode = this.ganttMode() === 'day';
    const rangeStart = dayMode ? this.selectedDate() : hub.config.dailyStart;
    if (!this.isIsoDate(rangeStart)) return [];
    const rangeEnd = dayMode ? this.addDays(rangeStart, 1) : this.addDays(hub.config.weddingDate, 1);
    if (!this.isIsoDate(rangeEnd)) return [];
    const start = this.zonedTimeToEpoch(rangeStart, 0);
    const end = this.zonedTimeToEpoch(rangeEnd, 0);
    if (Number.isNaN(start) || Number.isNaN(end) || end <= start) return [];
    const visibleTasks = hub.tasks
      .filter(task => {
        const taskStart = new Date(task.scheduledAt).getTime();
        const taskEnd = task.endsAt ? new Date(task.endsAt).getTime() : taskStart + DEFAULT_TASK_DURATION;
        return taskStart < end && taskEnd > start;
      })
      .sort((left, right) => left.scheduledAt.localeCompare(right.scheduledAt));

    const createRow = (
      id: string,
      name: string,
      subtitle: string,
      person: FinalWeeksPerson | null,
      tasks: FinalWeeksTask[],
    ): GanttRow => {
      const laneEnds: number[] = [];
      const items = tasks.map(task => {
        const taskStart = new Date(task.scheduledAt).getTime();
        const taskEnd = task.endsAt ? new Date(task.endsAt).getTime() : taskStart + DEFAULT_TASK_DURATION;
        let lane = laneEnds.findIndex(laneEnd => laneEnd <= taskStart);
        if (lane === -1) lane = laneEnds.length;
        laneEnds[lane] = taskEnd;
        const clippedStart = Math.max(start, taskStart);
        const clippedEnd = Math.min(end, taskEnd);
        return {
          task,
          left: ((clippedStart - start) / (end - start)) * 100,
          width: ((clippedEnd - clippedStart) / (end - start)) * 100,
          lane,
        };
      });
      return {
        id,
        name,
        subtitle,
        person,
        tasks: items,
        presence: person ? this.ganttPresence(person, start, end) : null,
        trackHeight: Math.max(54, 34 + laneEnds.length * 24),
      };
    };

    const rows: GanttRow[] = [];
    const unassigned = visibleTasks.filter(task => task.assigneeIds.length === 0);
    if (unassigned.length) {
      rows.push(createRow('unassigned', 'Non affecté', 'À répartir', null, unassigned));
    }

    const representedAccountIds = new Set<string>();
    for (const person of hub.people) {
      const accountId = person.account?.id ?? null;
      if (accountId) representedAccountIds.add(accountId);
      rows.push(createRow(
        `person-${person.id}`,
        `${person.firstName} ${person.lastName}`.trim(),
        person.room ? `${person.room.houseName} · ${person.room.name}` : person.account ? 'Aucun lit attribué' : 'Sans compte',
        person,
        accountId ? visibleTasks.filter(task => task.assigneeIds.includes(accountId)) : [],
      ));
    }

    for (const account of (hub.accounts as FinalWeeksAccount[]).filter(item => !representedAccountIds.has(item.id))) {
      const accountTasks = visibleTasks.filter(task => task.assigneeIds.includes(account.id));
      if (this.isDisabledAccount(account) && accountTasks.length === 0) continue;
      rows.push(createRow(
        `account-${account.id}`,
        this.isDisabledAccount(account) ? `${account.name} (désactivé)` : account.name,
        this.isDisabledAccount(account) ? 'Compte désactivé' : 'Compte organisateur',
        null,
        accountTasks,
      ));
    }
    return rows;
  });

  readonly selectedTask = computed(() => this.hub()?.tasks.find(task => task.id === this.selectedTaskId()) ?? null);
  readonly taskList = computed(() => [...(this.hub()?.tasks ?? [])]
    .sort((left, right) => left.scheduledAt.localeCompare(right.scheduledAt)));

  constructor() {
    void this.reload();
  }

  async reload(): Promise<void> {
    try {
      const hub = await this.api.load();
      this.mealDrafts.clear();
      this.hub.set(hub);
      const minimumDate = this.page === 'tasks' ? hub.config.preparationStart : hub.config.dailyStart;
      this.selectedDate.set(this.clampDate(this.selectedDate() || hub.config.today, minimumDate, hub.config.weddingDate));
      if (this.selectedTaskId() && !hub.tasks.some(task => task.id === this.selectedTaskId())) {
        this.selectedTaskId.set(null);
      }
    } catch {
      this.toast.error("Impossible de charger le centre d'opérations.");
    } finally {
      this.loading.set(false);
    }
  }

  formatDate(date: string, withTime = false): string {
    if (!date) return '';
    const isPureDate = /^\d{4}-\d{2}-\d{2}$/.test(date);
    if (isPureDate && !this.isIsoDate(date)) return '';
    const value = new Date(isPureDate ? `${date}T12:00:00Z` : date);
    if (Number.isNaN(value.getTime())) return '';
    const timeZone = isPureDate ? 'UTC' : this.timeZone();
    return new Intl.DateTimeFormat('fr-FR', withTime
      ? { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone }
      : { weekday: 'short', day: 'numeric', month: 'short', timeZone }).format(value);
  }

  shortDate(date: string): string {
    if (!this.isIsoDate(date)) return '';
    const value = new Date(`${date}T12:00:00Z`);
    if (Number.isNaN(value.getTime())) return '';
    return new Intl.DateTimeFormat('fr-FR', { weekday: 'short', day: 'numeric', timeZone: 'UTC' }).format(value);
  }

  taskTime(task: FinalWeeksTask): string {
    const start = new Date(task.scheduledAt);
    if (Number.isNaN(start.getTime())) return '';
    const parsedEnd = task.endsAt ? new Date(task.endsAt) : null;
    const end = parsedEnd && !Number.isNaN(parsedEnd.getTime())
      ? parsedEnd
      : new Date(start.getTime() + DEFAULT_TASK_DURATION);
    const formatter = new Intl.DateTimeFormat('fr-FR', { hour: '2-digit', minute: '2-digit', timeZone: this.timeZone() });
    return `${formatter.format(start)}–${formatter.format(end)}`;
  }

  toInputDateTime(value: string | null): string {
    if (!value) return '';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '';
    const parts = this.zonedParts(date, this.timeZone());
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${parts.year}-${pad(parts.month)}-${pad(parts.day)}T${pad(parts.hour)}:${pad(parts.minute)}`;
  }

  selectDay(date: string): void {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !this.isIsoDate(date)) return;
    this.selectedDate.set(date);
  }

  openGanttDay(date: string): void {
    if (!this.isIsoDate(date)) return;
    this.selectedDate.set(date);
    this.ganttMode.set('day');
  }

  setGanttMode(mode: GanttMode): void {
    this.ganttMode.set(mode);
  }

  ganttRangeLabel(): string {
    const hub = this.hub();
    if (!hub) return '';
    return this.ganttMode() === 'week'
      ? `${this.formatDate(hub.config.dailyStart)} → ${this.formatDate(hub.config.weddingDate)}`
      : this.formatDate(this.selectedDate());
  }

  selectTask(task: FinalWeeksTask): void {
    this.selectedTaskId.set(task.id);
    this.showTaskForm.set(false);
    const hub = this.hub();
    if (!hub) return;
    if (this.ganttMode() === 'day') {
      const current = this.selectedDate();
      if (this.isIsoDate(current)) {
        const dayStart = this.zonedTimeToEpoch(current, 0);
        const dayEnd = this.zonedTimeToEpoch(this.addDays(current, 1), 0);
        const taskStart = new Date(task.scheduledAt).getTime();
        const taskEnd = task.endsAt ? new Date(task.endsAt).getTime() : taskStart + DEFAULT_TASK_DURATION;
        if (!Number.isNaN(dayStart) && !Number.isNaN(dayEnd) && taskStart < dayEnd && taskEnd > dayStart) {
          return;
        }
      }
    }
    const date = this.toInputDateTime(task.scheduledAt).slice(0, 10);
    if (this.isIsoDate(date) && date >= hub.config.dailyStart && date <= hub.config.weddingDate) {
      this.selectedDate.set(date);
    }
  }

  updateDateTime(person: FinalWeeksPerson, field: 'arrivalAt' | 'departureAt', value: string): void {
    person[field] = this.inputDateTimeToIso(value);
  }

  canEditPerson(person: FinalWeeksPerson): boolean {
    if (this.auth.isOrganizer()) return true;
    return this.auth.can('final_weeks', 'edit') && this.auth.account()?.guestId === person.id;
  }

  isPresentOnSelectedDate(person: FinalWeeksPerson): boolean {
    return this.presentOnDate(person, this.selectedDate());
  }

  mealSelected(person: FinalWeeksPerson, kind: MealKind): boolean {
    return (person.mealSelections[this.selectedDate()] ?? []).includes(kind);
  }

  async togglePersonMeal(person: FinalWeeksPerson, kind: MealKind): Promise<void> {
    if (!this.canEditPerson(person)) return;
    const date = this.selectedDate();
    if (!this.isIsoDate(date)) return;
    const values = person.mealSelections[date] ?? [];
    const nextPerson: FinalWeeksPerson = {
      ...person,
      mealSelections: {
        ...person.mealSelections,
        [date]: values.includes(kind) ? values.filter(value => value !== kind) : [...values, kind],
      },
    };
    await this.savePresence(nextPerson, false);
  }

  async savePresence(person: FinalWeeksPerson, notify = true): Promise<void> {
    if (!this.canEditPerson(person)) return;
    this.saving.set(true);
    try {
      await this.api.savePresence(person);
      this.hub.update(current => {
        if (!current) return current;
        return {
          ...current,
          people: current.people.map(item => (item.id === person.id
            ? { ...item, arrivalAt: person.arrivalAt, departureAt: person.departureAt, mealSelections: { ...person.mealSelections } }
            : item)),
        };
      });
      if (notify) this.toast.success(`Présence de ${person.firstName} enregistrée.`);
    } catch {
      this.toast.error("Impossible d'enregistrer cette présence.");
    } finally {
      this.saving.set(false);
    }
  }

  mealFor(kind: MealKind): FinalWeeksMeal {
    const hub = this.hub()!;
    const date = this.selectedDate();
    const existing = hub.meals.find(item => item.date === date && item.kind === kind);
    if (existing) return existing;
    const draftKey = `${date}:${kind}`;
    let draft = this.mealDrafts.get(draftKey);
    if (!draft) {
      draft = { date, kind, menu: '', notes: '', cookIds: [], headcount: this.mealHeadcount(kind) };
      this.mealDrafts.set(draftKey, draft);
    } else {
      draft.headcount = this.mealHeadcount(kind);
    }
    return draft;
  }

  mealHeadcount(kind: MealKind): number {
    const date = this.selectedDate();
    if (!this.isIsoDate(date)) return 0;
    return (this.hub()?.people ?? []).filter(person => this.mealSelected(person, kind)
      && this.presentOnDate(person, date, kind)).length;
  }

  canEditMeal(meal: FinalWeeksMeal): boolean {
    if (this.auth.isOrganizer()) return true;
    return this.auth.can('final_weeks', 'edit') && meal.cookIds.includes(this.auth.account()?.id ?? '');
  }

  mealCookAccounts(meal: FinalWeeksMeal): FinalWeeksAccount[] {
    const accounts = (this.hub()?.accounts ?? []) as FinalWeeksAccount[];
    return accounts.filter(account => !this.isDisabledAccount(account) || meal.cookIds.includes(account.id));
  }

  toggleCook(meal: FinalWeeksMeal, accountId: string): void {
    if (!this.auth.isOrganizer()) return;
    if (meal.cookIds.includes(accountId)) {
      meal.cookIds = meal.cookIds.filter(id => id !== accountId);
      return;
    }
    if (!this.activeAccounts().some(account => account.id === accountId)) return;
    meal.cookIds = [...meal.cookIds, accountId];
  }

  async saveMeal(meal: FinalWeeksMeal): Promise<void> {
    if (!this.canEditMeal(meal)) return;
    const activeIds = new Set(this.activeAccounts().map(account => account.id));
    const cleanedMeal: FinalWeeksMeal = {
      ...meal,
      cookIds: meal.cookIds.filter(id => activeIds.has(id)),
    };
    this.saving.set(true);
    try {
      await this.api.saveMeal(cleanedMeal);
      this.toast.success('Repas enregistré.');
      await this.reload();
    } catch {
      this.toast.error("Impossible d'enregistrer ce repas.");
    } finally {
      this.saving.set(false);
    }
  }

  openNewTask(): void {
    const hub = this.hub();
    if (!hub) return;
    this.editingTaskId = null;
    const start = `${this.selectedDate() || hub.config.dailyStart}T09:00`;
    this.taskForm = {
      ...this.emptyTaskForm(),
      scheduledAt: start,
      endsAt: this.addHoursToInput(start, 2),
      untilDate: hub.config.weddingDate,
    };
    this.selectedTaskId.set(null);
    this.showTaskForm.set(true);
  }

  taskFormAccounts(): FinalWeeksAccount[] {
    const accounts = (this.hub()?.accounts ?? []) as FinalWeeksAccount[];
    return accounts.filter(account => !this.isDisabledAccount(account) || this.taskForm.assigneeIds.includes(account.id));
  }

  isDisabledAccount(account: FinalWeeksAccount): boolean {
    return Boolean(account.disabled) || account.status === 'disabled';
  }

  toggleTaskAssignee(accountId: string): void {
    if (this.taskForm.assigneeIds.includes(accountId)) {
      this.taskForm.assigneeIds = this.taskForm.assigneeIds.filter(id => id !== accountId);
      return;
    }
    if (!this.activeAccounts().some(account => account.id === accountId)) return;
    this.taskForm.assigneeIds = [...this.taskForm.assigneeIds, accountId];
  }

  toggleWeekday(day: number): void {
    this.taskForm.weekdays = this.taskForm.weekdays.includes(day)
      ? this.taskForm.weekdays.filter(value => value !== day)
      : [...this.taskForm.weekdays, day];
  }

  editTask(task: FinalWeeksTask): void {
    this.editingTaskId = task.id;
    const scheduledAt = this.toInputDateTime(task.scheduledAt);
    this.taskForm = {
      title: task.title,
      notes: task.notes,
      category: task.category,
      scheduledAt,
      endsAt: this.toInputDateTime(task.endsAt) || this.addHoursToInput(scheduledAt, 2),
      assigneeIds: [...task.assigneeIds],
      recurrenceType: 'none',
      weekdays: [],
      untilDate: this.hub()?.config.weddingDate ?? '',
    };
    this.showTaskForm.set(true);
  }

  cancelTaskEdit(): void {
    this.editingTaskId = null;
    this.taskForm = this.emptyTaskForm();
    this.showTaskForm.set(false);
  }

  taskFormValid(): boolean {
    return Boolean(
      this.taskForm.title.trim()
      && this.taskTimesValid(),
    );
  }

  taskTimesValid(): boolean {
    const startIso = this.inputDateTimeToIso(this.taskForm.scheduledAt);
    const endIso = this.inputDateTimeToIso(this.taskForm.endsAt);
    return Boolean(
      startIso
      && endIso
      && new Date(endIso).getTime() > new Date(startIso).getTime(),
    );
  }

  async submitTask(): Promise<void> {
    if (!this.auth.isOrganizer() || !this.taskFormValid()) return;
    const scheduledAt = this.inputDateTimeToIso(this.taskForm.scheduledAt);
    const endsAt = this.inputDateTimeToIso(this.taskForm.endsAt);
    if (!scheduledAt || !endsAt) return;
    const activeIds = new Set(this.activeAccounts().map(account => account.id));
    const payload: TaskPayload = {
      title: this.taskForm.title,
      notes: this.taskForm.notes,
      category: this.taskForm.category,
      scheduledAt,
      endsAt,
      assigneeIds: this.taskForm.assigneeIds.filter(id => activeIds.has(id)),
    };
    if (!this.editingTaskId) {
      payload.recurrence = {
        type: this.taskForm.recurrenceType,
        weekdays: this.taskForm.weekdays,
        untilDate: this.taskForm.untilDate,
      };
    }
    this.saving.set(true);
    try {
      if (this.editingTaskId) await this.api.updateTask(this.editingTaskId, payload);
      else await this.api.createTask(payload);
      this.toast.success(this.editingTaskId ? 'Responsabilité modifiée.' : 'Responsabilité créée.');
      this.cancelTaskEdit();
      await this.reload();
    } catch (error: unknown) {
      const response = error as { error?: { message?: string } };
      this.toast.error(response.error?.message ?? "Impossible d'enregistrer cette responsabilité.");
    } finally {
      this.saving.set(false);
    }
  }

  canUpdateTask(task: FinalWeeksTask): boolean {
    if (this.auth.isOrganizer()) return true;
    return this.auth.can('final_weeks', 'edit') && task.assigneeIds.includes(this.auth.account()?.id ?? '');
  }

  async updateTaskStatus(task: FinalWeeksTask, status: TaskStatus): Promise<void> {
    if (!this.canUpdateTask(task)) return;
    try {
      await this.api.updateTask(task.id, { status });
      await this.reload();
    } catch {
      this.toast.error('Impossible de modifier le statut.');
    }
  }

  requestDeleteTask(task: FinalWeeksTask): void {
    this.taskPendingDeletion = task;
  }

  async confirmDeleteTask(): Promise<void> {
    const task = this.taskPendingDeletion;
    this.taskPendingDeletion = null;
    if (!task || !this.auth.isOrganizer()) return;
    try {
      await this.api.deleteTask(task.id);
      this.selectedTaskId.set(null);
      this.cancelTaskEdit();
      await this.reload();
    } catch {
      this.toast.error('Impossible de supprimer cette responsabilité.');
    }
  }

  accountName(accountId: string): string {
    const account = (this.hub()?.accounts as FinalWeeksAccount[] | undefined)?.find(item => item.id === accountId);
    if (!account) return 'Compte inconnu';
    return this.isDisabledAccount(account) ? `${account.name} (désactivé)` : account.name;
  }

  assigneeNames(task: FinalWeeksTask): string {
    return task.assigneeIds.map(accountId => this.accountName(accountId)).join(', ');
  }

  categoryLabel(category: TaskCategory): string {
    return CATEGORIES.find(item => item.value === category)?.label ?? category;
  }

  accountStatusLabel(status: string | undefined): string {
    if (status === 'active') return 'Actif';
    if (status === 'pending') return 'Invitation en attente';
    if (status === 'disabled') return 'Désactivé';
    return 'Sans compte';
  }

  statusLabel(status: TaskStatus): string {
    return ({ todo: 'À faire', in_progress: 'En cours', done: 'Terminée', cancelled: 'Annulée' })[status];
  }

  private ganttPresence(person: FinalWeeksPerson, start: number, end: number): GanttRange | null {
    if (!person.arrivalAt && !person.departureAt) return null;
    const arrival = person.arrivalAt ? new Date(person.arrivalAt).getTime() : start;
    const departure = person.departureAt ? new Date(person.departureAt).getTime() : end;
    const clippedStart = Math.max(start, arrival);
    const clippedEnd = Math.min(end, departure);
    if (clippedEnd <= clippedStart) return null;
    return {
      left: ((clippedStart - start) / (end - start)) * 100,
      width: ((clippedEnd - clippedStart) / (end - start)) * 100,
    };
  }

  private presentOnDate(person: FinalWeeksPerson, date: string, kind: MealKind = 'lunch'): boolean {
    if (!this.isIsoDate(date)) return false;
    const hour = kind === 'breakfast' ? 8 : kind === 'lunch' ? 13 : 20;
    const atMs = this.zonedTimeToEpoch(date, hour);
    if (Number.isNaN(atMs)) return false;
    const arrivalMs = person.arrivalAt ? new Date(person.arrivalAt).getTime() : null;
    const departureMs = person.departureAt ? new Date(person.departureAt).getTime() : null;
    return Boolean(arrivalMs !== null || departureMs !== null)
      && (arrivalMs === null || arrivalMs <= atMs)
      && (departureMs === null || departureMs >= atMs);
  }

  private clampDate(date: string, min: string, max: string): string {
    if (!this.isIsoDate(date)) return min;
    if (date < min) return min;
    if (date > max) return max;
    return date;
  }

  private addDays(date: string, amount: number): string {
    if (!this.isIsoDate(date)) return '';
    const value = new Date(`${date}T12:00:00Z`);
    if (Number.isNaN(value.getTime())) return '';
    value.setUTCDate(value.getUTCDate() + amount);
    return value.toISOString().slice(0, 10);
  }

  private addHoursToInput(value: string, hours: number): string {
    const iso = this.inputDateTimeToIso(value);
    if (!iso) return '';
    return this.toInputDateTime(new Date(new Date(iso).getTime() + hours * 3_600_000).toISOString());
  }

  private isIsoDate(date: string): boolean {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
    const [year, month, day] = date.split('-').map(Number);
    const utc = new Date(Date.UTC(year, month - 1, day));
    return utc.getUTCFullYear() === year && utc.getUTCMonth() === month - 1 && utc.getUTCDate() === day;
  }

  private timeZone(): string {
    return (this.hub()?.config as { timeZone?: string } | undefined)?.timeZone || 'Europe/Paris';
  }

  private zonedParts(date: Date, timeZone: string): { year: number; month: number; day: number; hour: number; minute: number; second: number } {
    let formatter: Intl.DateTimeFormat;
    try {
      formatter = new Intl.DateTimeFormat('en-US', {
        timeZone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false,
      });
    } catch {
      formatter = new Intl.DateTimeFormat('en-US', {
        timeZone: 'UTC',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false,
      });
    }
    const map: Record<string, string> = {};
    for (const part of formatter.formatToParts(date)) {
      if (part.type !== 'literal') map[part.type] = part.value;
    }
    return {
      year: Number(map['year']),
      month: Number(map['month']),
      day: Number(map['day']),
      hour: Number(map['hour']) % 24,
      minute: Number(map['minute']),
      second: Number(map['second']),
    };
  }

  private zonedTimeToEpoch(date: string, hour: number, minute = 0): number {
    if (!this.isIsoDate(date)) return Number.NaN;
    const [year, month, day] = date.split('-').map(Number);
    const tz = this.timeZone();
    const targetUtc = Date.UTC(year, month - 1, day, hour, minute, 0, 0);
    const pass1 = this.zonedParts(new Date(targetUtc), tz);
    const obs1 = Date.UTC(pass1.year, pass1.month - 1, pass1.day, pass1.hour, pass1.minute, pass1.second, 0);
    const candidate = targetUtc - (obs1 - targetUtc);
    const pass2 = this.zonedParts(new Date(candidate), tz);
    const obs2 = Date.UTC(pass2.year, pass2.month - 1, pass2.day, pass2.hour, pass2.minute, pass2.second, 0);
    return targetUtc - (obs2 - candidate);
  }

  private inputDateTimeToIso(value: string): string | null {
    if (!value) return null;
    const match = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})/.exec(value);
    if (match) {
      const epoch = this.zonedTimeToEpoch(match[1], Number(match[2]), Number(match[3]));
      if (!Number.isNaN(epoch)) return new Date(epoch).toISOString();
    }
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
  }

  private emptyTaskForm() {
    return {
      title: '', notes: '', category: 'other' as TaskCategory, scheduledAt: '', endsAt: '', assigneeIds: [] as string[],
      recurrenceType: 'none' as 'none' | 'daily' | 'weekdays', weekdays: [] as number[], untilDate: '',
    };
  }
}
