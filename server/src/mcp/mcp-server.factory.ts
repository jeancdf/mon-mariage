import { Injectable, Logger } from '@nestjs/common';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { AccountsService } from '../auth/accounts.service';
import { BudgetService } from '../budget/budget.service';
import { BudgetSharingService } from '../budget/budget-sharing.service';
import { CivilService } from '../civil/civil.service';
import { DashboardService } from '../dashboard/dashboard.service';
import { EventConfigService } from '../event-config/event-config.service';
import { FinalWeeksService } from '../final-weeks/final-weeks.service';
import { GuestsService } from '../guests/guests.service';
import { HousingService } from '../housing/housing.service';
import { SeatingService } from '../seating/seating.service';
import { TodosService } from '../todos/todos.service';
import { VendorsService } from '../vendors/vendors.service';
import { McpAuditService } from './mcp-audit.service';
import { McpIdempotencyService } from './mcp-idempotency.service';
import { McpRateLimitService } from './mcp-rate-limit.service';
import { hasScope } from './mcp-scopes';
import type { McpRequestContext } from './mcp-token.guard';
import { McpToolRunner } from './mcp-tool-runner';
import { McpConfigService } from './mcp.config';
import { buildTools } from './tools';
import type { McpCallContext } from './tools/tool.types';

export const MCP_INSTRUCTIONS = [
  'Serveur MCP de « Mon Mariage », le planificateur de mariage privé de l\'organisateur.',
  'Il donne accès aux invités, à l\'hébergement, au mariage civil, au plan de table, au budget, aux tâches, aux prestataires et aux dernières semaines.',
  'Les outils qui suppriment ou écrasent des données fonctionnent en deux étapes : un premier appel renvoie un aperçu et un confirmation_token, puis il faut rappeler l\'outil avec les mêmes paramètres et ce jeton (valable 5 minutes).',
  'Les identifiants sont des chaînes renvoyées par les outils de lecture ; les dates s\'écrivent AAAA-MM-JJ et les heures sont en heure de Paris (Europe/Paris).',
].join(' ');

@Injectable()
export class McpServerFactory {
  private readonly logger = new Logger(McpServerFactory.name);
  private runner?: McpToolRunner;

  constructor(
    private readonly config: McpConfigService,
    private readonly audit: McpAuditService,
    private readonly idempotency: McpIdempotencyService,
    private readonly limits: McpRateLimitService,
    private readonly guests: GuestsService,
    private readonly housing: HousingService,
    private readonly seating: SeatingService,
    private readonly budget: BudgetService,
    private readonly vendors: VendorsService,
    private readonly todos: TodosService,
    private readonly finalWeeks: FinalWeeksService,
    private readonly dashboard: DashboardService,
    private readonly eventConfig: EventConfigService,
    private readonly accounts: AccountsService,
    private readonly civil: CivilService,
    private readonly budgetSharing: BudgetSharingService,
  ) {}

  create(request: McpRequestContext): Server {
    const runner = this.getRunner();
    const server = new Server(
      { name: 'mon-mariage', version: '1.0.0' },
      { capabilities: { tools: {} }, instructions: MCP_INSTRUCTIONS },
    );
    server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: runner.listTools(this.callContext(request)) }));
    server.setRequestHandler(CallToolRequestSchema, async call => {
      return runner.callTool(this.callContext(request), call.params.name, call.params.arguments);
    });
    return server;
  }

  private getRunner(): McpToolRunner {
    this.runner ??= new McpToolRunner({
      tools: buildTools({
        guests: this.guests, housing: this.housing, seating: this.seating, budget: this.budget,
        vendors: this.vendors, todos: this.todos, finalWeeks: this.finalWeeks, dashboard: this.dashboard,
        eventConfig: this.eventConfig, accounts: this.accounts, civil: this.civil, budgetSharing: this.budgetSharing,
      }),
      config: { toolsets: this.config.toolsets, readOnly: this.config.readOnly, pepper: this.config.pepper },
      audit: this.audit,
      idempotency: this.idempotency,
      logger: this.logger,
    });
    return this.runner;
  }

  private callContext({ token, account, ip }: McpRequestContext): McpCallContext {
    const minute = this.limits.perToken.peek(token.id);
    return {
      token, account, ip,
      can: (section, level) => hasScope(token.scopes, section, level),
      canAdminRead: () => token.scopes.admin_read === true,
      quota: { remaining: minute.remaining, resetInSeconds: 60 },
      audit: { entityIds: [] },
    };
  }
}
