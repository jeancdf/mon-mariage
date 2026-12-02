import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthModule } from '../auth/auth.module';
import { AccountEntity } from '../auth/entities/account.entity';
import { BudgetModule } from '../budget/budget.module';
import { CivilModule } from '../civil/civil.module';
import { DashboardModule } from '../dashboard/dashboard.module';
import { EventConfigModule } from '../event-config/event-config.module';
import { FinalWeeksModule } from '../final-weeks/final-weeks.module';
import { GuestsModule } from '../guests/guests.module';
import { HousingModule } from '../housing/housing.module';
import { SeatingModule } from '../seating/seating.module';
import { TodosModule } from '../todos/todos.module';
import { VendorsModule } from '../vendors/vendors.module';
import { McpAuditLogEntity } from './entities/mcp-audit-log.entity';
import { McpIdempotencyEntity } from './entities/mcp-idempotency.entity';
import { McpTokenEntity } from './entities/mcp-token.entity';
import { McpAuditService } from './mcp-audit.service';
import { McpIdempotencyService } from './mcp-idempotency.service';
import { McpRateLimitService } from './mcp-rate-limit.service';
import { McpServerFactory } from './mcp-server.factory';
import { McpTokenGuard } from './mcp-token.guard';
import { McpTokensAdminController } from './mcp-tokens-admin.controller';
import { McpTokensService } from './mcp-tokens.service';
import { McpConfigService } from './mcp.config';
import { McpController } from './mcp.controller';

@Module({
  imports: [
    TypeOrmModule.forFeature([McpTokenEntity, McpAuditLogEntity, McpIdempotencyEntity, AccountEntity]),
    AuthModule,
    EventConfigModule,
    GuestsModule,
    HousingModule,
    CivilModule,
    SeatingModule,
    BudgetModule,
    TodosModule,
    VendorsModule,
    FinalWeeksModule,
    DashboardModule,
  ],
  controllers: [McpController, McpTokensAdminController],
  providers: [
    McpConfigService,
    McpTokensService,
    McpAuditService,
    McpIdempotencyService,
    McpRateLimitService,
    McpServerFactory,
    McpTokenGuard,
  ],
})
export class McpModule {}
