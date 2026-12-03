import type { z } from 'zod';
import type { AccountsService } from '../../auth/accounts.service';
import type { PermissionLevel, SectionKey } from '../../auth/auth.types';
import type { AccountEntity } from '../../auth/entities/account.entity';
import type { BudgetService } from '../../budget/budget.service';
import type { BudgetSharingService } from '../../budget/budget-sharing.service';
import type { CivilService } from '../../civil/civil.service';
import type { DashboardService } from '../../dashboard/dashboard.service';
import type { EventConfigService } from '../../event-config/event-config.service';
import type { FinalWeeksService } from '../../final-weeks/final-weeks.service';
import type { GuestsService } from '../../guests/guests.service';
import type { HousingService } from '../../housing/housing.service';
import type { SeatingService } from '../../seating/seating.service';
import type { TodosService } from '../../todos/todos.service';
import type { VendorsService } from '../../vendors/vendors.service';
import type { McpScopes } from '../mcp-scopes';

export type McpToolset = 'meta' | 'overview' | 'todos' | 'guests' | 'housing' | 'civil' | 'seating' | 'budget' | 'vendors' | 'final_weeks' | 'admin';
export type McpToolMode = 'R' | 'W' | 'D';
export type McpAccess = { section: SectionKey; level: PermissionLevel } | 'admin_read';

export interface McpTokenContext {
  id: string;
  label: string;
  scopes: McpScopes;
  expiresAt: Date | null;
  accountId: string;
}

export interface McpCallContext {
  token: McpTokenContext;
  account: AccountEntity;
  ip: string;
  can(section: SectionKey, level: PermissionLevel): boolean;
  canAdminRead(): boolean;
  quota: { remaining: number; resetInSeconds: number };
  audit: { entityIds: string[]; before?: unknown; after?: unknown };
}

export interface McpToolDefinition<T = any> {
  name: string;
  title: string;
  description: string;
  toolset: McpToolset;
  mode: McpToolMode;
  access: McpAccess[];
  input: z.ZodObject<any>;
  idempotent?: boolean;
  idempotencyKey?: boolean;
  needsConfirmation?: (args: T) => boolean | Promise<boolean>;
  preview?: (args: T, ctx: McpCallContext) => Promise<{ summary: string; impact: Record<string, unknown> }>;
  handler: (args: T, ctx: McpCallContext) => Promise<unknown>;
}

export interface McpToolDeps {
  guests: GuestsService;
  housing: HousingService;
  civil: CivilService;
  seating: SeatingService;
  budget: BudgetService;
  budgetSharing: BudgetSharingService;
  vendors: VendorsService;
  todos: TodosService;
  finalWeeks: FinalWeeksService;
  dashboard: DashboardService;
  eventConfig: EventConfigService;
  accounts: AccountsService;
}
