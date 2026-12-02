import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { PlannerState, PlannerStateEntity } from './planner-state.entity';

const DEFAULT_PLANNER_ID = 'default';

@Injectable()
export class PlannerService {
  constructor(
    @InjectRepository(PlannerStateEntity)
    private readonly plannerRepository: Repository<PlannerStateEntity>,
  ) {}

  async find(): Promise<PlannerState | null> {
    const row = await this.plannerRepository.findOne({
      where: { id: DEFAULT_PLANNER_ID },
    });

    return row?.state ?? null;
  }

  async save(state: PlannerState): Promise<PlannerState> {
    if (!state || typeof state !== 'object' || Array.isArray(state)) {
      throw new BadRequestException('État du planificateur invalide.');
    }
    const normalizedState = this.normalizeState(state);

    await this.plannerRepository.upsert(
      { id: DEFAULT_PLANNER_ID, state: normalizedState },
      ['id'],
    );

    return normalizedState;
  }

  private normalizeState(state: PlannerState): PlannerState {
    const safeState = state && typeof state === 'object' ? state : ({} as Partial<PlannerState>);
    return {
      guests: Array.isArray(safeState.guests) ? safeState.guests : [],
      houses: Array.isArray(safeState.houses) ? safeState.houses : [],
      tables: Array.isArray(safeState.tables) ? safeState.tables : [],
      budget: safeState.budget && Array.isArray(safeState.budget.categories) ? safeState.budget : { categories: [] },
      todos: Array.isArray(safeState.todos) ? safeState.todos : [],
      theme: safeState.theme ?? 'blanc',
      vendors: Array.isArray(safeState.vendors) ? safeState.vendors : [],
    };
  }
}
