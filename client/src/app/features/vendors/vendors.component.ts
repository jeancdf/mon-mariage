import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Vendor, VendorCategoryKey, VendorStatus } from '../../data/types';
import {
  VENDOR_CATEGORIES,
  VENDOR_STATUS_OPTIONS,
  VendorCategoryDef,
  defaultDetailsFor,
  emptyVendor,
  getVendorCategory,
  mergeDetails,
} from '../../data/vendor-categories';
import { VendorsApiService } from '../../data/vendors-api.service';
import { WeddingStore } from '../../data/store';
import { fmtCurrency, fmtDate } from '../../shared/wedding-utils';
import { IconComponent } from '../../shared/icon.component';
import { ConfirmDialogComponent } from '../../shared/confirm-dialog.component';
import { ToastService } from '../../shared/toast.service';
import { AutofocusDirective } from '../../shared/autofocus.directive';
import { AuthService } from '../../auth/auth.service';
import { VendorStep, isFinal, localNow, stepDone, toggleStep, vendorDeadlines, vendorMoney } from './vendor-progress';

type ContactLinkKind = 'phone' | 'email' | 'website' | 'instagram';

const categoryOrder = (key: VendorCategoryKey) => VENDOR_CATEGORIES.findIndex(category => category.key === key);
const byCategoryThenName = (a: Vendor, b: Vendor) =>
  categoryOrder(a.category) - categoryOrder(b.category) || a.name.localeCompare(b.name, 'fr');

/**
 * The final vendors, one card each with where things stand (contract, deposit, balance, money, next meeting),
 * then the categories still to choose and, folded away, the quotes that were not kept.
 */
@Component({
  selector: 'app-vendors',
  standalone: true,
  imports: [FormsModule, IconComponent, ConfirmDialogComponent, AutofocusDirective],
  templateUrl: './vendors.component.html',
})
export class VendorsComponent {
  readonly store = inject(WeddingStore);
  private readonly api = inject(VendorsApiService);
  private readonly toast = inject(ToastService);
  readonly auth = inject(AuthService);

  readonly categories = VENDOR_CATEGORIES;
  readonly statusOptions = VENDOR_STATUS_OPTIONS;
  readonly fmtCurrency = fmtCurrency;
  readonly fmtDate = fmtDate;
  readonly stepDone = stepDone;
  readonly money = vendorMoney;
  readonly now = localNow();
  readonly today = this.now.slice(0, 10);
  /** Short labels keep the three steps on one line; the full wording is the accessible name. */
  readonly steps: { key: VendorStep; label: string; name: string }[] = [
    { key: 'contract', label: 'Contrat', name: 'Contrat signé' },
    { key: 'deposit', label: 'Acompte', name: 'Acompte versé' },
    { key: 'balance', label: 'Solde', name: 'Solde payé' },
  ];

  readonly editing = signal<Vendor | null>(null);
  readonly addingFor = signal<VendorCategoryKey | null>(null);
  readonly vendorPendingDeletion = signal<Vendor | null>(null);
  readonly savingVendor = signal(false);
  /** Vendors with a quick update being saved; updates are sent one after the other. */
  readonly savingIds = signal<readonly string[]>([]);
  private queue: Promise<void> = Promise.resolve();

  readonly finalVendors = computed(() => this.store.vendors().filter(isFinal).sort(byCategoryThenName));

  private readonly finalCategories = computed(() => new Set(this.finalVendors().map(vendor => vendor.category)));

  /** Categories with no final vendor yet but with quotes still in play. */
  readonly pendingGroups = computed(() => VENDOR_CATEGORIES
    .filter(category => !this.finalCategories().has(category.key))
    .map(category => ({
      category,
      vendors: this.store.vendors().filter(vendor => vendor.category === category.key && vendor.status !== 'ecarte')
        .sort(byCategoryThenName),
    }))
    .filter(group => group.vendors.length));

  readonly emptyCategories = computed(() => {
    const pending = new Set(this.pendingGroups().map(group => group.category.key));
    return VENDOR_CATEGORIES.filter(category => !this.finalCategories().has(category.key) && !pending.has(category.key));
  });

  /** Quotes set aside, and candidates left in a category that already has its vendor. */
  readonly setAside = computed(() => this.store.vendors()
    .filter(vendor => !isFinal(vendor) && (vendor.status === 'ecarte' || this.finalCategories().has(vendor.category)))
    .sort(byCategoryThenName));

  readonly deadlines = computed(() => vendorDeadlines(this.store.vendors(), this.now));

  readonly summary = computed(() => {
    const amounts = this.finalVendors().map(vendorMoney);
    const sum = (key: 'price' | 'paid' | 'remaining') => amounts.reduce((total, item) => total + item[key], 0);
    return { chosen: amounts.length, committed: sum('price'), paid: sum('paid'), remaining: sum('remaining') };
  });

  statusLabel(status: VendorStatus): string {
    return this.statusOptions.find(o => o.value === status)?.label ?? status;
  }

  statusTone(status: VendorStatus): string {
    return this.statusOptions.find(o => o.value === status)?.tone ?? 'neutral';
  }

  categoryLabel(key: VendorCategoryKey): string {
    return getVendorCategory(key).label;
  }

  /** "mardi 12 janvier à 14 h 30" from a datetime-local value, or the day alone from a date. */
  dayTimeLabel(at: string): string {
    const label = new Date(`${at.slice(0, 10)}T12:00:00Z`).toLocaleDateString('fr-FR', { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long' });
    const time = this.timeLabel(at);
    return time ? `${label} à ${time}` : label;
  }

  /** "14 h 30" from a datetime-local value, empty for a date alone. */
  timeLabel(at: string): string {
    return at.length > 10 ? `${Number(at.slice(11, 13))} h ${at.slice(14, 16)}` : '';
  }

  shortDay(at: string): string {
    return new Date(`${at.slice(0, 10)}T12:00:00Z`).toLocaleDateString('fr-FR', { timeZone: 'UTC', day: 'numeric', month: 'short' });
  }

  isUpcoming(at: string): boolean {
    return Boolean(at) && at >= this.now.slice(0, at.length);
  }

  // ── Quick updates from the cards ─────────────────────────────────
  async toggle(vendor: Vendor, step: VendorStep): Promise<void> {
    await this.persist(toggleStep(vendor, step), 'Impossible de mettre à jour le suivi.');
  }

  async retain(vendor: Vendor): Promise<void> {
    await this.persist({ ...vendor, status: 'reserve' }, 'Impossible de retenir ce prestataire.');
  }

  isSaving(id: string): boolean {
    return this.savingIds().includes(id);
  }

  /** Queued so that each response, a full list, includes the updates sent before it. */
  private persist(vendor: Vendor, error: string): Promise<void> {
    if (!this.auth.can('vendors', 'edit') || this.isSaving(vendor.id)) return this.queue;
    this.savingIds.update(ids => [...ids, vendor.id]);
    this.queue = this.queue.then(async () => {
      try {
        this.store.replaceVendors(await this.api.updateVendor(vendor));
      } catch {
        this.toast.error(error);
      } finally {
        this.savingIds.update(ids => ids.filter(id => id !== vendor.id));
      }
    });
    return this.queue;
  }

  // ── Editor ───────────────────────────────────────────────────────
  startAdding(key: VendorCategoryKey | ''): void {
    if (!key || !this.auth.can('vendors', 'edit')) return;
    this.editing.set(emptyVendor(key));
    this.addingFor.set(key);
  }

  startEditing(vendor: Vendor): void {
    if (!this.auth.can('vendors', 'edit')) return;
    this.editing.set({
      ...vendor,
      details: mergeDetails(vendor.category, vendor.details),
    });
    this.addingFor.set(null);
  }

  cancelEdit(): void {
    this.editing.set(null);
    this.addingFor.set(null);
  }

  fieldsFor(key: VendorCategoryKey): VendorCategoryDef['fields'] {
    return getVendorCategory(key).fields;
  }

  detailFieldsFor(key: VendorCategoryKey): VendorCategoryDef['fields'] {
    return this.fieldsFor(key).filter(field => field.type !== 'boolean');
  }

  booleanFieldsFor(key: VendorCategoryKey): VendorCategoryDef['fields'] {
    return this.fieldsFor(key).filter(field => field.type === 'boolean');
  }

  updateField(key: string, value: string | number | boolean): void {
    const current = this.editing();
    if (!current) return;
    this.editing.set({ ...current, [key]: value });
  }

  updateDetail(key: string, value: string | number | boolean): void {
    const current = this.editing();
    if (!current) return;
    this.editing.set({ ...current, details: { ...current.details, [key]: value } });
  }

  detailValue(key: string): string | number | boolean {
    const current = this.editing();
    if (!current) return '';
    const value = current.details?.[key];
    return value === undefined || value === null ? '' : value;
  }

  detailString(key: string): string {
    const v = this.detailValue(key);
    return typeof v === 'string' ? v : String(v ?? '');
  }

  detailNumber(key: string): number {
    const v = this.detailValue(key);
    return typeof v === 'number' ? v : Number(v) || 0;
  }

  detailBool(key: string): boolean {
    const v = this.detailValue(key);
    return typeof v === 'boolean' ? v : Boolean(v);
  }

  async save(): Promise<void> {
    if (!this.auth.can('vendors', 'edit') || this.savingVendor()) return;
    const vendor = this.editing();
    if (!vendor || !vendor.name.trim()) return;
    const payload: Vendor = {
      ...vendor,
      name: vendor.name.trim(),
      rating: Math.min(5, Math.max(0, Math.round(Number(vendor.rating) || 0))),
      details: { ...defaultDetailsFor(vendor.category), ...vendor.details },
    };
    this.savingVendor.set(true);
    try {
      const list = this.addingFor()
        ? await this.api.createVendor(payload)
        : await this.api.updateVendor(payload);
      this.store.replaceVendors(list);
      this.cancelEdit();
    } catch {
      this.toast.error("Impossible d'enregistrer le prestataire.");
    } finally {
      this.savingVendor.set(false);
    }
  }

  requestDeleteVendor(vendor: Vendor): void {
    if (!this.auth.can('vendors', 'edit')) return;
    this.vendorPendingDeletion.set(vendor);
  }

  cancelDeleteVendor(): void {
    this.vendorPendingDeletion.set(null);
  }

  async confirmDeleteVendor(): Promise<void> {
    const vendor = this.vendorPendingDeletion();
    if (!vendor) return;
    this.vendorPendingDeletion.set(null);
    await this.deleteVendor(vendor);
  }

  private async deleteVendor(vendor: Vendor): Promise<void> {
    try {
      const list = await this.api.deleteVendor(vendor.id);
      this.store.replaceVendors(list);
      if (this.editing()?.id === vendor.id) this.cancelEdit();
    } catch {
      this.toast.error('Impossible de supprimer le prestataire.');
    }
  }

  contactHref(vendor: Vendor, kind: ContactLinkKind): string {
    if (kind === 'phone') return `tel:${vendor.phone}`;
    if (kind === 'email') return `mailto:${vendor.email}`;
    if (kind === 'instagram') {
      const handle = vendor.instagram.trim();
      return /^https?:\/\//i.test(handle) ? handle : `https://instagram.com/${handle.replace(/^@/, '')}`;
    }
    const site = vendor.website.trim();
    return /^https?:\/\//i.test(site) ? site : `https://${site}`;
  }
}
