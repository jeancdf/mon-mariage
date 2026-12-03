import { Component, computed, inject, output, signal } from '@angular/core';
import { AuthService } from '../../auth/auth.service';
import { BudgetApiService } from '../../data/budget-api.service';
import { WeddingStore } from '../../data/store';
import { BudgetPayer, BudgetPayment } from '../../data/types';
import { CATS } from '../../data/seed';
import { AutofocusDirective } from '../../shared/autofocus.directive';
import { IconComponent } from '../../shared/icon.component';
import { ToastService } from '../../shared/toast.service';
import { fmtCurrency, fmtDate } from '../../shared/wedding-utils';
import { PaymentDrawerRequest } from './budget-payment-drawer.component';
import { PAYERS, PAYER_LABELS, contributions, expensesPaid, headcount, settle, shareRatios } from './budget-split';

type PayerFilter = 'all' | BudgetPayer;

@Component({
  selector: 'app-budget-sharing',
  standalone: true,
  imports: [IconComponent, AutofocusDirective],
  templateUrl: './budget-sharing.component.html',
})
export class BudgetSharingComponent {
  readonly store = inject(WeddingStore);
  readonly auth = inject(AuthService);
  private readonly budgetApi = inject(BudgetApiService);
  private readonly toast = inject(ToastService);
  readonly openPayment = output<PaymentDrawerRequest>();
  readonly fmtCurrency = fmtCurrency;
  readonly fmtDate = fmtDate;
  readonly labels = PAYER_LABELS;

  readonly rulesOpen = signal(false);
  readonly filter = signal<PayerFilter>('all');
  readonly savingShare = signal(false);
  readonly filters: { key: PayerFilter; label: string }[] = [
    { key: 'all', label: 'Tous' },
    ...PAYERS.map(payer => ({ key: payer, label: PAYER_LABELS[payer] })),
  ];

  readonly coupleShare = computed(() => this.store.budgetSharing().coupleShare);
  readonly count = computed(() => headcount(this.store.guests()));
  readonly ratios = computed(() => shareRatios(this.coupleShare(), this.count()));
  readonly total = computed(() => this.store.budget().categories
    .reduce((sum, category) => sum + category.items.reduce((itemSum, item) => itemSum + item.amount, 0), 0));
  readonly paid = computed(() => expensesPaid(this.store.budgetSharing().payments));

  readonly parties = computed(() => {
    const ratios = this.ratios();
    const contributed = contributions(this.store.budgetSharing().payments);
    const count = this.count();
    return PAYERS.map(payer => {
      const due = this.total() * ratios[payer];
      const put = contributed[payer];
      const families = payer === 'famille-moi' ? count.groom : count.bride;
      return {
        payer,
        label: PAYER_LABELS[payer],
        percent: ratios[payer] * 100,
        due,
        contributed: put,
        rest: due - put,
        progress: due > 0 ? Math.min(Math.max((put / due) * 100, 0), 100) : 0,
        basis: payer === 'couple' ? `${this.coupleShare()} % du total` : `${this.formatCount(families)} invités`,
      };
    });
  });

  readonly transfers = computed(() => settle(this.store.budgetSharing().payments, this.ratios()));

  readonly rules = computed(() => {
    const byCategory = this.count().byCategory;
    return (Object.keys(CATS) as (keyof typeof byCategory)[]).map(category => ({
      label: CATS[category].label,
      count: byCategory[category],
      side: category === 'famille-moi'
        ? PAYER_LABELS['famille-moi']
        : category === 'famille-elle' ? PAYER_LABELS['famille-elle'] : 'Moitié chacune',
    }));
  });

  readonly journal = computed(() => {
    const filter = this.filter();
    const items = new Map(this.store.budget().categories
      .flatMap(category => category.items.map(item => [item.id, { label: item.label, category: category.name }] as const)));
    return [...this.store.budgetSharing().payments]
      .sort((a, b) => b.date.localeCompare(a.date))
      .filter(payment => filter === 'all' || payment.payer === filter || payment.recipient === filter)
      .map(payment => {
        const item = payment.itemId ? items.get(payment.itemId) : undefined;
        return {
          payment,
          label: payment.kind === 'reimbursement' ? 'Remboursement' : item?.label ?? 'Dépense supprimée',
          detail: payment.kind === 'reimbursement' && payment.recipient
            ? `à ${PAYER_LABELS[payment.recipient]}`
            : item?.category ?? '',
        };
      });
  });

  formatCount(value: number): string {
    return Number.isInteger(value) ? `${value}` : value.toLocaleString('fr-FR', { maximumFractionDigits: 1 });
  }

  addPayment(): void {
    this.openPayment.emit({ kind: 'expense' });
  }

  markReimbursement(): void {
    const first = this.transfers()[0];
    this.openPayment.emit(first
      ? { kind: 'reimbursement', payer: first.from, recipient: first.to, amount: first.amount }
      : { kind: 'reimbursement' });
  }

  async changeShare(delta: number): Promise<void> {
    if (!this.auth.can('budget', 'edit') || this.savingShare()) return;
    const next = Math.min(Math.max(this.coupleShare() + delta, 0), 100);
    if (next === this.coupleShare()) return;
    this.savingShare.set(true);
    try {
      this.store.replaceBudgetSharing(await this.budgetApi.updateBudgetSettings({ coupleShare: next }));
    } catch {
      this.toast.error('Impossible de modifier la part des mariés.');
    } finally {
      this.savingShare.set(false);
    }
  }

  async deletePayment(payment: BudgetPayment): Promise<void> {
    if (!this.auth.can('budget', 'edit')) return;
    try {
      this.store.replaceBudgetSharing(await this.budgetApi.deletePayment(payment.id));
    } catch {
      this.toast.error('Impossible de supprimer le paiement.');
    }
  }
}
