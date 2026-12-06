import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { BudgetCategory, BudgetItem } from '../../data/types';
import { BudgetApiService } from '../../data/budget-api.service';
import { WeddingStore } from '../../data/store';
import { fmtCurrency, fmtDate } from '../../shared/wedding-utils';
import { IconComponent } from '../../shared/icon.component';
import { ConfirmDialogComponent } from '../../shared/confirm-dialog.component';
import { ToastService } from '../../shared/toast.service';
import { AutofocusDirective } from '../../shared/autofocus.directive';
import { AuthService } from '../../auth/auth.service';
import { BudgetPaymentDrawerComponent, PaymentDrawerRequest } from './budget-payment-drawer.component';
import { BudgetSharingComponent } from './budget-sharing.component';
import { paidByItem } from './budget-split';

type BudgetView = 'postes' | 'partage';
type ItemFilter = 'all' | 'topay' | 'soon' | 'over';

/** Days before a due date when an unpaid expense is flagged. */
const SOON_DAYS = 45;

const localToday = (): string => {
  const now = new Date();
  return `${now.getFullYear()}-${`${now.getMonth() + 1}`.padStart(2, '0')}-${`${now.getDate()}`.padStart(2, '0')}`;
};

const daysBetween = (from: string, to: string): number =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

type BudgetGroup = ReturnType<BudgetComponent['groups']>[number];

@Component({
  selector: 'app-budget',
  standalone: true,
  imports: [FormsModule, IconComponent, ConfirmDialogComponent, AutofocusDirective, BudgetSharingComponent, BudgetPaymentDrawerComponent],
  templateUrl: './budget.component.html',
})
export class BudgetComponent {
  readonly store = inject(WeddingStore);
  private readonly budgetApi = inject(BudgetApiService);
  private readonly toast = inject(ToastService);
  readonly auth = inject(AuthService);
  readonly fmtCurrency = fmtCurrency;
  readonly fmtDate = fmtDate;

  addingCategory = false;
  categoryForm: { name: string; estimated: number | string } = { name: '', estimated: '' };
  expanded: Record<string, boolean> = {};
  addingItemFor: string | null = null;
  itemForm: { label: string; amount: number | string; date: string } = { label: '', amount: '', date: '' };
  editingEstimateFor: string | null = null;
  editingCategoryNameFor: string | null = null;
  categoryNameDraft = '';
  editingItemId: string | null = null;
  itemEditForm: { label: string; amount: number | string; date: string } = { label: '', amount: '', date: '' };
  categoryPendingDeletion: BudgetCategory | null = null;
  readonly savingCategory = signal(false);
  readonly savingItem = signal(false);
  readonly editingTarget = signal(false);
  private savingEstimate = false;

  readonly view = signal<BudgetView>('postes');
  readonly search = signal('');
  readonly filter = signal<ItemFilter>('all');
  readonly paymentRequest = signal<PaymentDrawerRequest | null>(null);
  readonly filters: { key: ItemFilter; label: string }[] = [
    { key: 'all', label: 'Tout' },
    { key: 'topay', label: 'À payer' },
    { key: 'soon', label: 'Échéance proche' },
    { key: 'over', label: 'Dépassements' },
  ];
  private readonly today = localToday();

  /** Every category with its expenses, payments and due dates worked out; biggest spending first. */
  private readonly categoryRows = computed(() => {
    const paid = paidByItem(this.store.budgetSharing().payments);
    return this.store.budget().categories.map(category => {
      const items = [...category.items].sort((a, b) => b.amount - a.amount).map(item => {
        const itemPaid = paid.get(item.id) ?? 0;
        const rest = Math.max(item.amount - itemPaid, 0);
        const days = item.date ? daysBetween(this.today, item.date) : null;
        const soon = days !== null && days <= SOON_DAYS && rest > 0;
        const status = rest === 0 && item.amount > 0 ? 'paid' : itemPaid > 0 ? 'deposit' : 'due';
        return { item, paid: itemPaid, rest, days, soon, status: status as 'paid' | 'deposit' | 'due' };
      });
      const engaged = items.reduce((sum, row) => sum + row.item.amount, 0);
      const paidTotal = items.reduce((sum, row) => sum + row.paid, 0);
      const over = engaged - category.estimated;
      const barPercent = category.estimated > 0
        ? Math.min(Math.max((engaged / category.estimated) * 100, 0), 100)
        : (engaged > 0 ? 100 : 0);
      return { category, items, engaged, paid: paidTotal, rest: items.reduce((sum, row) => sum + row.rest, 0), over, barPercent };
    }).sort((a, b) => b.engaged - a.engaged || b.category.estimated - a.category.estimated);
  });

  readonly summary = computed(() => {
    const rows = this.categoryRows();
    const estimated = rows.reduce((sum, row) => sum + row.category.estimated, 0);
    const engaged = rows.reduce((sum, row) => sum + row.engaged, 0);
    const paid = rows.reduce((sum, row) => sum + row.paid, 0);
    const rest = rows.reduce((sum, row) => sum + row.rest, 0);
    const soon = rows.reduce((sum, row) => sum + row.items.filter(item => item.soon).length, 0);
    const target = this.store.budgetSharing().targetBudget;
    return {
      target, estimated, engaged, paid, rest, soon,
      /** Room left between the target and the estimate; negative when the estimate is over. */
      targetGap: target - estimated,
      paidPercent: engaged > 0 ? Math.round((paid / engaged) * 100) : 0,
    };
  });

  readonly groups = computed(() => {
    const query = this.search().trim().toLocaleLowerCase('fr');
    const filter = this.filter();
    return this.categoryRows()
      .map(row => {
        const nameMatches = !query || row.category.name.toLocaleLowerCase('fr').includes(query);
        const visible = row.items.filter(entry => {
          if (query && !nameMatches && !entry.item.label.toLocaleLowerCase('fr').includes(query)) return false;
          if (filter === 'topay') return entry.rest > 0;
          if (filter === 'soon') return entry.soon;
          return true;
        });
        return { ...row, visible };
      })
      .filter(row => {
        if (filter === 'over') return row.over > 0 && (!query || row.visible.length > 0);
        if (filter === 'all' && !query) return true;
        return row.visible.length > 0;
      });
  });

  /** Bottom sheet opened on phones by tapping an expense or a poste's « ⋯ ». */
  readonly sheet = signal<{ group: BudgetGroup; entry?: BudgetGroup['items'][number] } | null>(null);

  readonly statusLabels ={ paid: 'Soldé', deposit: 'Acompte versé', due: 'À payer' } as const;

  /** Short countdown shown under the due date of an unpaid expense that is close. */
  dueHint(days: number | null, rest: number): string {
    if (rest <= 0 || days === null || days > SOON_DAYS) return '';
    if (days < 0) return 'En retard';
    return days === 0 ? 'Aujourd’hui' : `J-${days}`;
  }

  async saveTarget(raw: string): Promise<void> {
    if (!this.auth.can('budget', 'edit') || !this.editingTarget()) return;
    this.editingTarget.set(false);
    const targetBudget = this.parseNonNegativeAmount(raw, true);
    if (targetBudget === null) {
      this.toast.error('Le budget cible doit être positif ou nul.');
      return;
    }
    if (targetBudget === this.store.budgetSharing().targetBudget) return;
    try {
      this.store.replaceBudgetSharing(await this.budgetApi.updateBudgetSettings({ targetBudget }));
    } catch {
      this.toast.error('Impossible de modifier le budget cible.');
    }
  }

  openPayment(request: PaymentDrawerRequest): void {
    if (!this.auth.can('budget', 'edit')) return;
    this.paymentRequest.set(request);
  }

  toggleCategory(categoryId: string): void {
    this.expanded = { ...this.expanded, [categoryId]: this.expanded[categoryId] === false };
  }

  async addCategory(): Promise<void> {
    if (!this.auth.can('budget', 'edit') || this.savingCategory()) return;
    const name = this.categoryForm.name.trim();
    if (!name) return;
    const estimated = this.parseNonNegativeAmount(this.categoryForm.estimated, true);
    if (estimated === null) {
      this.toast.error('Le budget estimé doit être positif ou nul.');
      return;
    }
    this.savingCategory.set(true);
    try {
      const budget = await this.budgetApi.createCategory({ name, estimated });
      this.store.replaceBudget(budget);
      this.categoryForm = { name: '', estimated: '' };
      this.addingCategory = false;
    } catch {
      this.toast.error("Impossible d'ajouter la catégorie.");
    } finally {
      this.savingCategory.set(false);
    }
  }

  cancelEstimateEdit(): void {
    this.editingEstimateFor = null;
  }

  async updateEstimate(category: BudgetCategory, value: number | string): Promise<void> {
    if (!this.auth.can('budget', 'edit') || this.editingEstimateFor !== category.id || this.savingEstimate) return;
    const estimated = this.parseNonNegativeAmount(value, true);
    if (estimated === null) {
      this.toast.error('Le budget estimé doit être positif ou nul.');
      this.editingEstimateFor = null;
      return;
    }
    this.savingEstimate = true;
    try {
      const budget = await this.budgetApi.updateCategory({ ...category, estimated });
      this.store.replaceBudget(budget);
    } catch {
      this.toast.error('Impossible de modifier le budget estimé.');
    } finally {
      this.editingEstimateFor = null;
      this.savingEstimate = false;
    }
  }

  startRenamingCategory(category: BudgetCategory): void {
    if (!this.auth.can('budget', 'edit')) return;
    this.editingCategoryNameFor = category.id;
    this.categoryNameDraft = category.name;
  }

  async renameCategory(category: BudgetCategory): Promise<void> {
    if (!this.auth.can('budget', 'edit')) return;
    const name = this.categoryNameDraft.trim();
    if (!name) return;
    try {
      const budget = await this.budgetApi.updateCategory({ ...category, name });
      this.store.replaceBudget(budget);
      this.editingCategoryNameFor = null;
      this.categoryNameDraft = '';
    } catch {
      this.toast.error('Impossible de renommer le poste.');
    }
  }

  requestDeleteCategory(category: BudgetCategory): void {
    if (!this.auth.can('budget', 'edit')) return;
    this.categoryPendingDeletion = category;
  }

  cancelDeleteCategory(): void {
    this.categoryPendingDeletion = null;
  }

  async confirmDeleteCategory(): Promise<void> {
    const category = this.categoryPendingDeletion;
    if (!category) return;
    this.categoryPendingDeletion = null;
    await this.deleteCategory(category.id);
  }

  private async deleteCategory(id: string): Promise<void> {
    try {
      const budget = await this.budgetApi.deleteCategory(id);
      this.store.replaceBudget(budget);
      await this.reloadSharing();
    } catch {
      this.toast.error('Impossible de supprimer la catégorie.');
    }
  }

  async addItem(categoryId: string): Promise<void> {
    if (!this.auth.can('budget', 'edit') || this.savingItem()) return;
    const label = this.itemForm.label.trim();
    if (!label || this.itemForm.amount === '' || this.itemForm.amount === null || this.itemForm.amount === undefined) return;
    const amount = this.parseNonNegativeAmount(this.itemForm.amount, false);
    if (amount === null) {
      this.toast.error('Le montant doit être positif ou nul.');
      return;
    }
    this.savingItem.set(true);
    try {
      const budget = await this.budgetApi.createItem(categoryId, {
        label,
        amount,
        date: this.itemForm.date,
      });
      this.store.replaceBudget(budget);
      this.itemForm = { label: '', amount: '', date: '' };
      this.addingItemFor = null;
    } catch {
      this.toast.error("Impossible d'ajouter la dépense.");
    } finally {
      this.savingItem.set(false);
    }
  }

  startAddingItem(categoryId: string): void {
    if (!this.auth.can('budget', 'edit')) return;
    this.expanded = { ...this.expanded, [categoryId]: true };
    this.itemForm = { label: '', amount: '', date: '' };
    this.addingItemFor = this.addingItemFor === categoryId ? null : categoryId;
  }

  startEditingItem(item: BudgetItem): void {
    if (!this.auth.can('budget', 'edit')) return;
    this.editingItemId = item.id;
    this.itemEditForm = { label: item.label, amount: item.amount, date: item.date };
  }

  cancelEditingItem(): void {
    this.editingItemId = null;
    this.itemEditForm = { label: '', amount: '', date: '' };
  }

  async saveItem(item: BudgetItem): Promise<void> {
    if (!this.auth.can('budget', 'edit')) return;
    const label = this.itemEditForm.label.trim();
    if (!label) return;
    const amount = this.parseNonNegativeAmount(this.itemEditForm.amount, true);
    if (amount === null) {
      this.toast.error('Le montant doit être positif ou nul.');
      return;
    }
    try {
      const budget = await this.budgetApi.updateItem({
        ...item,
        label,
        amount,
        date: this.itemEditForm.date,
      });
      this.store.replaceBudget(budget);
      this.cancelEditingItem();
    } catch {
      this.toast.error('Impossible de modifier la dépense.');
    }
  }

  async deleteItem(id: string): Promise<void> {
    if (!this.auth.can('budget', 'edit')) return;
    try {
      const budget = await this.budgetApi.deleteItem(id);
      this.store.replaceBudget(budget);
      await this.reloadSharing();
    } catch {
      this.toast.error('Impossible de supprimer la dépense.');
    }
  }

  /** Deleting an expense deletes its payments on the server too. */
  private async reloadSharing(): Promise<void> {
    try {
      this.store.replaceBudgetSharing(await this.budgetApi.loadSharing());
    } catch {
      // The payments list catches up on the next page load.
    }
  }

  private parseNonNegativeAmount(raw: number | string, allowEmptyAsZero: boolean): number | null {
    if (raw === '' || raw === null || raw === undefined) return allowEmptyAsZero ? 0 : null;
    const value = Number(raw);
    if (!Number.isFinite(value) || value < 0) return null;
    return value;
  }
}
