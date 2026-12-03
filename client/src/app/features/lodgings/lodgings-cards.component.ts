import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { AuthService } from '../../auth/auth.service';
import { HousingApiService } from '../../data/housing-api.service';
import { WeddingStore } from '../../data/store';
import { House, HousePayment, HouseStatus } from '../../data/types';
import { apiError } from '../../shared/api-error';
import { IconComponent } from '../../shared/icon.component';
import { ToastService } from '../../shared/toast.service';
import {
  PAYMENT_LABELS, fmtDay, fmtMoney, fmtStay, houseBeds, houseWhere, isBooked, paymentState, pricePerPersonNight, stayNights,
} from './lodging-utils';

type Filter = 'all' | 'booked' | 'option';

interface Draft {
  name: string;
  status: HouseStatus;
  landlord: string;
  city: string;
  distance: string;
  mapsUrl: string;
  arrivalDate: string;
  departureDate: string;
  price: number | null;
  announcedBeds: number | null;
  notes: string;
  payments: HousePayment[];
}

const toDraft = (house: House): Draft => ({
  name: house.name,
  status: house.status ?? 'booked',
  landlord: house.landlord ?? '',
  city: house.city ?? '',
  distance: house.distance ?? '',
  mapsUrl: house.mapsUrl ?? '',
  arrivalDate: house.arrivalDate ?? '',
  departureDate: house.departureDate ?? '',
  price: house.price ?? null,
  announcedBeds: house.announcedBeds ?? null,
  notes: house.notes ?? '',
  payments: (house.payments ?? []).map(payment => ({ ...payment })),
});

@Component({
  selector: 'app-lodgings-cards',
  standalone: true,
  imports: [FormsModule, RouterLink, IconComponent],
  templateUrl: './lodgings-cards.component.html',
})
export class LodgingsCardsComponent {
  private readonly api = inject(HousingApiService);
  private readonly store = inject(WeddingStore);
  private readonly toast = inject(ToastService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  readonly auth = inject(AuthService);

  readonly houses = this.store.houses;
  readonly filter = signal<Filter>('all');
  readonly selectedId = signal<string | null>(this.route.snapshot.queryParamMap.get('logement'));
  readonly saving = signal(false);
  readonly adding = signal(false);
  readonly loading = signal(true);
  draft: Draft | null = null;
  newName = '';
  showAdd = false;

  readonly counts = computed(() => ({
    all: this.houses().length,
    booked: this.houses().filter(isBooked).length,
    option: this.houses().filter(house => !isBooked(house)).length,
  }));
  readonly shown = computed(() => this.houses().filter(house =>
    this.filter() === 'all' || (this.filter() === 'booked') === isBooked(house)));
  readonly selected = computed(() => this.houses().find(house => house.id === this.selectedId()) ?? null);

  readonly filters: { key: Filter; label: string }[] = [
    { key: 'all', label: 'Tous' },
    { key: 'booked', label: 'Réservés' },
    { key: 'option', label: 'À l’étude' },
  ];
  readonly paymentLabels = PAYMENT_LABELS;
  readonly fmtMoney = fmtMoney;
  readonly fmtDay = fmtDay;
  readonly fmtStay = fmtStay;
  readonly houseBeds = houseBeds;
  readonly houseWhere = houseWhere;
  readonly isBooked = isBooked;
  readonly paymentState = paymentState;

  constructor() {
    void this.load();
  }

  private async load(): Promise<void> {
    try {
      this.store.replaceHouses(await this.api.loadHousing());
    } catch (error) {
      this.toast.error(apiError(error, 'Impossible de charger les logements.'));
    } finally {
      this.loading.set(false);
    }
    const selected = this.selected() ?? this.houses()[0];
    if (selected) this.select(selected);
  }

  get canEdit(): boolean {
    return this.auth.can('housing', 'edit');
  }

  select(house: House): void {
    this.selectedId.set(house.id);
    this.draft = toDraft(house);
    void this.router.navigate([], { queryParams: { logement: house.id }, replaceUrl: true });
  }

  /** Nights of the stay being edited, for the strip under the dates. */
  draftNights(): string[] {
    return this.draft ? stayNights(this.draft.arrivalDate, this.draft.departureDate) : [];
  }

  draftBeds(): number {
    const house = this.selected();
    return house ? houseBeds({ ...house, announcedBeds: this.draft?.announcedBeds ?? null }) : 0;
  }

  draftPerPersonNight(): number | null {
    const house = this.selected();
    if (!house || !this.draft) return null;
    return pricePerPersonNight({ ...house, ...this.payload() });
  }

  draftPaid(): number {
    return (this.draft?.payments ?? []).filter(payment => payment.paid).reduce((sum, payment) => sum + (Number(payment.amount) || 0), 0);
  }

  addPayment(): void {
    this.draft?.payments.push({ id: '', label: this.draft.payments.length ? 'Solde' : 'Acompte', amount: 0, paid: false });
  }

  removePayment(index: number): void {
    this.draft?.payments.splice(index, 1);
  }

  dirty(): boolean {
    const house = this.selected();
    return Boolean(house && this.draft && JSON.stringify(toDraft(house)) !== JSON.stringify(this.draft));
  }

  private payload() {
    const draft = this.draft!;
    return {
      name: draft.name.trim(),
      status: draft.status,
      landlord: draft.landlord,
      city: draft.city,
      distance: draft.distance,
      mapsUrl: draft.mapsUrl.trim(),
      arrivalDate: draft.arrivalDate || null,
      departureDate: draft.departureDate || null,
      price: draft.price === null || (draft.price as unknown) === '' ? null : Number(draft.price),
      announcedBeds: draft.announcedBeds === null || (draft.announcedBeds as unknown) === '' ? null : Number(draft.announcedBeds),
      notes: draft.notes,
      payments: draft.payments.map(payment => ({ ...payment, label: payment.label.trim(), amount: Number(payment.amount) || 0 })),
    };
  }

  async save(): Promise<void> {
    const house = this.selected();
    if (!house || !this.draft || !this.canEdit || this.saving()) return;
    if (!this.draft.name.trim()) {
      this.toast.error('Donnez un nom au logement.');
      return;
    }
    this.saving.set(true);
    try {
      this.store.replaceHouses(await this.api.updateHouse(house.id, this.payload()));
      const saved = this.selected();
      if (saved) this.draft = toDraft(saved);
      this.toast.success('Fiche enregistrée.');
    } catch (error) {
      this.toast.error(apiError(error, 'Impossible d’enregistrer la fiche.'));
    } finally {
      this.saving.set(false);
    }
  }

  cancel(): void {
    const house = this.selected();
    if (house) this.draft = toDraft(house);
  }

  async add(): Promise<void> {
    const name = this.newName.trim();
    if (!name || !this.canEdit || this.adding()) return;
    this.adding.set(true);
    try {
      const before = new Set(this.houses().map(house => house.id));
      this.store.replaceHouses(await this.api.createHouse(name, { status: 'option' }));
      const created = this.houses().find(house => !before.has(house.id));
      this.newName = '';
      this.showAdd = false;
      this.filter.set('all');
      if (created) this.select(created);
    } catch (error) {
      this.toast.error(apiError(error, 'Impossible d’ajouter le logement.'));
    } finally {
      this.adding.set(false);
    }
  }
}
