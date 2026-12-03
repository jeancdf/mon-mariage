import { Component, OnInit, computed, inject, input, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { BudgetApiService } from '../../data/budget-api.service';
import { WeddingStore } from '../../data/store';
import { BudgetPayer } from '../../data/types';
import { AutofocusDirective } from '../../shared/autofocus.directive';
import { IconComponent } from '../../shared/icon.component';
import { ToastService } from '../../shared/toast.service';
import { fmtCurrency } from '../../shared/wedding-utils';
import { PAYERS, PAYER_LABELS, paidByItem } from './budget-split';

export interface PaymentDrawerRequest {
  kind: 'expense' | 'reimbursement';
  itemId?: string;
  payer?: BudgetPayer;
  recipient?: BudgetPayer;
  amount?: number;
}

const today = (): string => {
  const now = new Date();
  return `${now.getFullYear()}-${`${now.getMonth() + 1}`.padStart(2, '0')}-${`${now.getDate()}`.padStart(2, '0')}`;
};

@Component({
  selector: 'app-budget-payment-drawer',
  standalone: true,
  imports: [FormsModule, IconComponent, AutofocusDirective],
  template: `
    <div class="modal-backdrop vendor-drawer-backdrop" (click)="closed.emit()">
      <aside
        class="vendor-drawer budget-drawer"
        role="dialog"
        aria-modal="true"
        aria-labelledby="budget-payment-title"
        (click)="$event.stopPropagation()"
        (keydown.escape)="closed.emit()">
        <header class="vendor-drawer-header">
          <div>
            <h2 id="budget-payment-title">{{ isExpense ? 'Ajouter un paiement' : 'Marquer un remboursement' }}</h2>
            <p class="budget-drawer-lead">
              {{ isExpense
                ? 'Qui a réglé quoi, et combien. La dépense passe en acompte versé ou soldée.'
                : 'Argent versé directement à une autre partie pour rééquilibrer les parts.' }}
            </p>
          </div>
          <button class="icon-button" type="button" aria-label="Fermer le panneau" appAutofocus (click)="closed.emit()">
            <app-icon name="x" />
          </button>
        </header>

        <div class="vendor-drawer-body">
          @if (isExpense) {
            <label class="field">
              <span>Dépense payée</span>
              <select [(ngModel)]="form.itemId" (ngModelChange)="prefillRest()">
                <option value="" disabled>Choisir une dépense</option>
                @for (category of store.budget().categories; track category.id) {
                  @if (category.items.length) {
                    <optgroup [label]="category.name">
                      @for (item of category.items; track item.id) {
                        <option [value]="item.id">{{ item.label }} · reste {{ fmtCurrency(restFor(item.id)) }}</option>
                      }
                    </optgroup>
                  }
                }
              </select>
            </label>
          }
          <label class="field">
            <span>{{ isExpense ? 'Payé par' : 'Versé par' }}</span>
            <select [(ngModel)]="form.payer">
              @for (payer of payers; track payer) {
                <option [value]="payer">{{ labels[payer] }}</option>
              }
            </select>
          </label>
          @if (!isExpense) {
            <label class="field">
              <span>Reçu par</span>
              <select [(ngModel)]="form.recipient">
                @for (payer of payers; track payer) {
                  <option [value]="payer" [disabled]="payer === form.payer">{{ labels[payer] }}</option>
                }
              </select>
            </label>
          }
          <div class="form-grid">
            <label class="field">
              <span>Montant (€)</span>
              <input class="money-input" type="number" min="0" step="1" [(ngModel)]="form.amount" />
            </label>
            <label class="field">
              <span>Date</span>
              <input type="date" [(ngModel)]="form.date" />
            </label>
          </div>
        </div>

        <footer class="vendor-drawer-footer budget-drawer-footer">
          <button class="btn secondary small" type="button" (click)="closed.emit()">Annuler</button>
          <button class="btn primary small" type="button" [disabled]="saving()" (click)="save()">Enregistrer</button>
        </footer>
      </aside>
    </div>
  `,
})
export class BudgetPaymentDrawerComponent implements OnInit {
  readonly store = inject(WeddingStore);
  private readonly budgetApi = inject(BudgetApiService);
  private readonly toast = inject(ToastService);
  readonly request = input.required<PaymentDrawerRequest>();
  readonly closed = output<void>();
  readonly fmtCurrency = fmtCurrency;
  readonly payers = PAYERS;
  readonly labels = PAYER_LABELS;
  readonly saving = signal(false);
  private readonly paid = computed(() => paidByItem(this.store.budgetSharing().payments));

  form: { itemId: string; payer: BudgetPayer; recipient: BudgetPayer; amount: number | string; date: string } = {
    itemId: '', payer: 'couple', recipient: 'famille-moi', amount: '', date: today(),
  };

  get isExpense(): boolean {
    return this.request().kind === 'expense';
  }

  ngOnInit(): void {
    const request = this.request();
    this.form = {
      ...this.form,
      itemId: request.itemId ?? '',
      payer: request.payer ?? this.form.payer,
      recipient: request.recipient ?? (request.payer === 'famille-moi' ? 'famille-elle' : 'famille-moi'),
      amount: request.amount ?? '',
    };
    if (request.itemId && request.amount === undefined) this.prefillRest();
  }

  restFor(itemId: string): number {
    const item = this.store.budget().categories.flatMap(category => category.items).find(entry => entry.id === itemId);
    return Math.max((item?.amount ?? 0) - (this.paid().get(itemId) ?? 0), 0);
  }

  prefillRest(): void {
    if (this.form.itemId) this.form.amount = this.restFor(this.form.itemId) || '';
  }

  async save(): Promise<void> {
    if (this.saving()) return;
    const amount = Number(this.form.amount);
    if (!Number.isFinite(amount) || amount <= 0) {
      this.toast.error('Le montant doit être supérieur à zéro.');
      return;
    }
    if (this.isExpense && !this.form.itemId) {
      this.toast.error('Choisissez la dépense payée.');
      return;
    }
    if (!this.isExpense && this.form.recipient === this.form.payer) {
      this.toast.error('Le remboursement doit aller à une autre partie.');
      return;
    }
    this.saving.set(true);
    try {
      const sharing = await this.budgetApi.createPayment({
        kind: this.request().kind,
        payer: this.form.payer,
        recipient: this.isExpense ? null : this.form.recipient,
        itemId: this.isExpense ? this.form.itemId : null,
        amount,
        date: this.form.date,
      });
      this.store.replaceBudgetSharing(sharing);
      this.closed.emit();
    } catch {
      this.toast.error("Impossible d'enregistrer le paiement.");
    } finally {
      this.saving.set(false);
    }
  }
}
