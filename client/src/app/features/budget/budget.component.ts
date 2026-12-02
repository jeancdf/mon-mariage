import { Component, computed, inject, signal } from '@angular/core';
import { DecimalPipe } from '@angular/common';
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

@Component({
  selector: 'app-budget',
  standalone: true,
  imports: [DecimalPipe, FormsModule, IconComponent, ConfirmDialogComponent, AutofocusDirective],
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
  private savingEstimate = false;

  readonly totals = computed(() => {
    const categories = this.store.budget().categories;
    const estimated = categories.reduce((sum, category) => sum + category.estimated, 0);
    const spent = categories.reduce((sum, category) => sum + this.spentFor(category), 0);
    const percent = estimated > 0
      ? Math.max(0, Math.round((spent / estimated) * 100))
      : (spent > 0 ? 100 : 0);
    const barPercent = estimated > 0
      ? Math.min(Math.max(percent, 0), 100)
      : (spent > 0 ? 100 : 0);
    const over = (estimated > 0 && spent > estimated) || (estimated === 0 && spent > 0);
    return { estimated, spent, remaining: estimated - spent, percent, barPercent, over };
  });

  spentFor(category: BudgetCategory): number {
    return category.items.reduce((sum, item) => sum + item.amount, 0);
  }

  percentFor(category: BudgetCategory): number {
    const spent = this.spentFor(category);
    if (category.estimated <= 0) return spent > 0 ? 100 : 0;
    return Math.max(0, Math.round((spent / category.estimated) * 100));
  }

  barPercentFor(category: BudgetCategory): number {
    return Math.min(Math.max(this.percentFor(category), 0), 100);
  }

  isCategoryOver(category: BudgetCategory): boolean {
    const spent = this.spentFor(category);
    return (category.estimated > 0 && spent > category.estimated) || (category.estimated === 0 && spent > 0);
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
    } catch {
      this.toast.error('Impossible de supprimer la dépense.');
    }
  }

  private parseNonNegativeAmount(raw: number | string, allowEmptyAsZero: boolean): number | null {
    if (raw === '' || raw === null || raw === undefined) return allowEmptyAsZero ? 0 : null;
    const value = Number(raw);
    if (!Number.isFinite(value) || value < 0) return null;
    return value;
  }
}
