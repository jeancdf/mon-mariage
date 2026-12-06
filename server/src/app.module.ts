import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { BudgetModule } from './budget/budget.module';
import { DashboardModule } from './dashboard/dashboard.module';
import { GuestsModule } from './guests/guests.module';
import { HousingModule } from './housing/housing.module';
import { CivilModule } from './civil/civil.module';
import { PlannerModule } from './planner/planner.module';
import { SeatingModule } from './seating/seating.module';
import { TodosModule } from './todos/todos.module';
import { VendorsModule } from './vendors/vendors.module';
import { AuthModule } from './auth/auth.module';
import { EventConfigModule } from './event-config/event-config.module';
import { FinalWeeksModule } from './final-weeks/final-weeks.module';
import { PublicModule } from './public/public.module';
import { IdeasModule } from './ideas/ideas.module';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: ['.env'],
    }),
    TypeOrmModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        type: 'postgres',
        host: config.get<string>('DB_HOST', 'localhost'),
        port: Number(config.get<string>('DB_PORT', '5432')),
        username: config.get<string>('DB_USER', 'mon_mariage'),
        password: config.get<string>('DB_PASSWORD', 'mon_mariage'),
        database: config.get<string>('DB_NAME', 'mon_mariage'),
        autoLoadEntities: true,
        synchronize: config.get<string>('DB_SYNCHRONIZE', 'true') === 'true',
        ssl: config.get<string>('DB_SSL', 'false') === 'true'
          ? { rejectUnauthorized: config.get<string>('DB_SSL_REJECT_UNAUTHORIZED', 'true') !== 'false' }
          : false,
      }),
    }),
    AuthModule,
    EventConfigModule,
    PublicModule,
    FinalWeeksModule,
    GuestsModule,
    HousingModule,
    CivilModule,
    SeatingModule,
    BudgetModule,
    TodosModule,
    VendorsModule,
    IdeasModule,
    DashboardModule,
    PlannerModule,
    // forFeature registers entities as soon as the module is evaluated.
    // Keep them out of TypeORM synchronization when the endpoint is disabled.
    ...(process.env.MCP_ENABLED === 'true'
      ? [import('./mcp/mcp.module.js').then(({ McpModule }) => ({ module: McpModule }))]
      : []),
  ],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}
