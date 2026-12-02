import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { AssigneeId, Task, TodoGroup } from '../planner/planner-state.entity';
import { TodoGroupEntity } from './todo-group.entity';
import { TodoTaskEntity } from './todo-task.entity';

export interface TodoItemInput {
  groupTitle: string;
  label: string;
  assignee?: AssigneeId;
  dueDate?: string;
}

export interface TodoItemsResult {
  created: { id: string; groupId: string; groupTitle: string; label: string; assignee: AssigneeId; dueDate: string }[];
  skipped: { index: number; groupTitle: string; label: string; reason: 'already_exists' | 'duplicate_in_batch' }[];
  createdGroups: { id: string; title: string }[];
}

class DryRunRollback extends Error {
  constructor(readonly result: TodoItemsResult) {
    super('dry run');
  }
}

const VALID_ASSIGNEES: AssigneeId[] = ['marie', 'elle', 'famille', 'prestataire'];
const TODOS_LOCK_KEY = 728_431_004;

/** Trim, lowercase, collapse spaces and strip accents: the identity used to dedupe titles and labels. */
export const normalizeTodoText = (value: string): string =>
  String(value ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();

@Injectable()
export class TodosService {
  constructor(
    @InjectRepository(TodoGroupEntity)
    private readonly groupsRepository: Repository<TodoGroupEntity>,
    @InjectRepository(TodoTaskEntity)
    private readonly tasksRepository: Repository<TodoTaskEntity>,
  ) {}

  private requireText(value: unknown, message: string): string {
    if (typeof value !== 'string' || !value.trim()) {
      throw new BadRequestException(message);
    }
    return value.trim();
  }

  private validateAssignee(value: unknown): AssigneeId {
    if (typeof value !== 'string' || !VALID_ASSIGNEES.includes(value as AssigneeId)) {
      throw new BadRequestException('Responsable invalide.');
    }
    return value as AssigneeId;
  }

  async findAll(): Promise<TodoGroup[]> {
    const groups = await this.groupsRepository.find({
      relations: { tasks: true },
      order: { title: 'ASC', tasks: { dueDate: 'ASC' } },
    });
    return groups.map(group => this.mapGroup(group));
  }

  async createGroup(input: { title: string }): Promise<TodoGroup[]> {
    const title = this.requireText(input?.title, 'Le titre du groupe est obligatoire.');
    await this.groupsRepository.save(this.groupsRepository.create({ title }));
    return this.findAll();
  }

  async updateGroup(id: string, input: Partial<TodoGroup>): Promise<TodoGroup[]> {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw new BadRequestException('Données du groupe invalides.');
    }
    const group = await this.groupsRepository.findOne({ where: { id } });
    if (!group) throw new NotFoundException('Todo group not found');
    if (input.title !== undefined) {
      group.title = this.requireText(input.title, 'Le titre du groupe est obligatoire.');
    }
    await this.groupsRepository.save(group);
    return this.findAll();
  }

  async deleteGroup(id: string): Promise<TodoGroup[]> {
    const result = await this.groupsRepository.delete(id);
    if (!result.affected) throw new NotFoundException('Todo group not found');
    return this.findAll();
  }

  async createTask(groupId: string, input: Omit<Task, 'id'>): Promise<TodoGroup[]> {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw new BadRequestException('Données de tâche invalides.');
    }
    const label = this.requireText(input.label, 'Le libellé de la tâche est obligatoire.');
    if (input.done !== undefined && typeof input.done !== 'boolean') {
      throw new BadRequestException('Statut invalide.');
    }
    const assignee = input.assignee !== undefined ? this.validateAssignee(input.assignee) : 'marie';
    const group = await this.groupsRepository.findOne({ where: { id: groupId } });
    if (!group) throw new NotFoundException('Todo group not found');
    await this.tasksRepository.save(this.tasksRepository.create({
      groupId,
      label,
      done: Boolean(input.done),
      assignee,
      dueDate: String(input.dueDate ?? ''),
    }));
    return this.findAll();
  }

  async updateTask(id: string, input: Partial<Task>): Promise<TodoGroup[]> {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw new BadRequestException('Données de tâche invalides.');
    }
    const task = await this.tasksRepository.findOne({ where: { id } });
    if (!task) throw new NotFoundException('Todo task not found');
    if (input.label !== undefined) {
      task.label = this.requireText(input.label, 'Le libellé de la tâche est obligatoire.');
    }
    if (input.done !== undefined) {
      if (typeof input.done !== 'boolean') {
        throw new BadRequestException('Statut invalide.');
      }
      task.done = input.done;
    }
    if (input.assignee !== undefined) {
      task.assignee = this.validateAssignee(input.assignee);
    }
    if (input.dueDate !== undefined) {
      task.dueDate = String(input.dueDate ?? '');
    }
    await this.tasksRepository.save(task);
    return this.findAll();
  }

  async moveTask(id: string, groupId: string): Promise<TodoGroup[]> {
    const task = await this.tasksRepository.findOne({ where: { id } });
    if (!task) throw new NotFoundException('Todo task not found');
    const group = await this.groupsRepository.findOne({ where: { id: groupId } });
    if (!group) throw new NotFoundException('Todo group not found');
    task.groupId = groupId;
    await this.tasksRepository.save(task);
    return this.findAll();
  }

  /**
   * Adds tasks in one transaction, creating missing groups. Tasks whose normalized
   * label already exists in the group (or earlier in the batch) are skipped.
   * With dryRun the transaction is rolled back and the would-be result returned.
   */
  async addItems(items: TodoItemInput[], dryRun = false): Promise<TodoItemsResult> {
    try {
      return await this.groupsRepository.manager.transaction(async manager => {
        if (manager.query) {
          await manager.query('SELECT pg_advisory_xact_lock($1)', [TODOS_LOCK_KEY]);
        }
        const groupsRepository = manager.getRepository(TodoGroupEntity);
        const tasksRepository = manager.getRepository(TodoTaskEntity);
        const groups = await groupsRepository.find({ relations: { tasks: true } });
        const byTitle = new Map<string, { id: string; title: string; labels: Set<string> }>();
        for (const group of groups) {
          const key = normalizeTodoText(group.title);
          const known = byTitle.get(key) ?? { id: group.id, title: group.title, labels: new Set<string>() };
          for (const task of group.tasks ?? []) known.labels.add(normalizeTodoText(task.label));
          byTitle.set(key, known);
        }
        const result: TodoItemsResult = { created: [], skipped: [], createdGroups: [] };
        for (const [index, item] of items.entries()) {
          const title = String(item.groupTitle ?? '').trim();
          const label = String(item.label ?? '').trim();
          if (!title || !label) throw new BadRequestException(`Élément ${index + 1} : le titre du groupe et le libellé sont obligatoires.`);
          const assignee = item.assignee !== undefined ? this.validateAssignee(item.assignee) : 'marie';
          let group = byTitle.get(normalizeTodoText(title));
          if (!group) {
            const saved = await groupsRepository.save(groupsRepository.create({ title }));
            group = { id: saved.id, title, labels: new Set<string>() };
            byTitle.set(normalizeTodoText(title), group);
            result.createdGroups.push({ id: saved.id, title });
          }
          const labelKey = normalizeTodoText(label);
          if (group.labels.has(labelKey)) {
            const inBatch = result.created.some(task => task.groupId === group!.id && normalizeTodoText(task.label) === labelKey);
            result.skipped.push({ index, groupTitle: group.title, label, reason: inBatch ? 'duplicate_in_batch' : 'already_exists' });
            continue;
          }
          const saved = await tasksRepository.save(tasksRepository.create({
            groupId: group.id,
            label,
            done: false,
            assignee,
            dueDate: String(item.dueDate ?? ''),
          }));
          group.labels.add(labelKey);
          result.created.push({ id: saved.id, groupId: group.id, groupTitle: group.title, label, assignee: saved.assignee, dueDate: saved.dueDate });
        }
        if (dryRun) throw new DryRunRollback(result);
        return result;
      });
    } catch (error) {
      if (error instanceof DryRunRollback) return error.result;
      throw error;
    }
  }

  async deleteTask(id: string): Promise<TodoGroup[]> {
    const result = await this.tasksRepository.delete(id);
    if (!result.affected) throw new NotFoundException('Todo task not found');
    return this.findAll();
  }

  private mapGroup(group: TodoGroupEntity): TodoGroup {
    return {
      id: group.id,
      title: group.title,
      tasks: (group.tasks ?? []).map(task => ({
        id: task.id,
        label: task.label,
        done: task.done,
        assignee: task.assignee,
        dueDate: task.dueDate,
      })),
    };
  }
}
