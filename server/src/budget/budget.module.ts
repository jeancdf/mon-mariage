import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { BudgetCategoryEntity } from './budget-category.entity';
import { BudgetController } from './budget.controller';
import { BudgetItemEntity } from './budget-item.entity';
import { BudgetPaymentEntity } from './budget-payment.entity';
import { BudgetService } from './budget.service';
import { BudgetSettingsEntity } from './budget-settings.entity';
import { BudgetSharingController } from './budget-sharing.controller';
import { BudgetSharingService } from './budget-sharing.service';

@Module({
  imports: [TypeOrmModule.forFeature([BudgetCategoryEntity, BudgetItemEntity, BudgetPaymentEntity, BudgetSettingsEntity])],
  controllers: [BudgetController, BudgetSharingController],
  providers: [BudgetService, BudgetSharingService],
  exports: [BudgetService, BudgetSharingService],
})
export class BudgetModule {}
