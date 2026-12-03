import { Body, Controller, Delete, Get, Param, Patch, Post } from '@nestjs/common';
import { RequirePermission } from '../auth/auth.decorators';
import { BudgetPaymentInput, BudgetSharing, BudgetSharingService } from './budget-sharing.service';

@Controller('budget/sharing')
@RequirePermission('budget')
export class BudgetSharingController {
  constructor(private readonly sharingService: BudgetSharingService) {}

  @Get()
  find(): Promise<BudgetSharing> {
    return this.sharingService.find();
  }

  @Patch('settings')
  @RequirePermission('budget', 'edit')
  updateSettings(@Body() body: { coupleShare?: unknown; targetBudget?: unknown }): Promise<BudgetSharing> {
    return this.sharingService.updateSettings(body);
  }

  @Post('payments')
  @RequirePermission('budget', 'edit')
  createPayment(@Body() body: BudgetPaymentInput): Promise<BudgetSharing> {
    return this.sharingService.createPayment(body);
  }

  @Patch('payments/:id')
  @RequirePermission('budget', 'edit')
  updatePayment(@Param('id') id: string, @Body() body: BudgetPaymentInput): Promise<BudgetSharing> {
    return this.sharingService.updatePayment(id, body);
  }

  @Delete('payments/:id')
  @RequirePermission('budget', 'edit')
  deletePayment(@Param('id') id: string): Promise<BudgetSharing> {
    return this.sharingService.deletePayment(id);
  }
}
