import { Component, OnInit, effect, inject, input, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { AuthService } from '../../auth/auth.service';
import { HousingApiService } from '../../data/housing-api.service';
import { House, HousePayment, HouseStatus } from '../../data/types';
import { apiError } from '../../shared/api-error';
import { IconComponent } from '../../shared/icon.component';
import { ToastService } from '../../shared/toast.service';
import { HOUSE_STATUS_LABELS, fmtDay, fmtMoney, houseBeds, pricePerPersonNight, stayNights } from '../lodgings/lodging-utils';

interface Draft {
  name: string;
  status: HouseStatus;
  site: string;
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
  site: house.site ?? '',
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

/** The sheet of one logement (type, dates, price, payments, practical info), opened under its header on Hébergement. */
@Component({
  selector: 'app-lodging-sheet',
  standalone: true,
  imports: [FormsModule, IconComponent],
  templateUrl: './lodging-sheet.component.html',
})
export class LodgingSheetComponent implements OnInit {
  private readonly api = inject(HousingApiService);
  private readonly toast = inject(ToastService);
  private readonly auth = inject(AuthService);

  readonly house = input.required<House>();
  /** The full list returned by the API after a save. */
  readonly saved = output<House[]>();
  readonly saving = signal(false);
  readonly statusOptions = (['booked', 'owned', 'option'] as const).map(value => ({ value, label: HOUSE_STATUS_LABELS[value] }));
  readonly fmtMoney = fmtMoney;
  readonly fmtDay = fmtDay;
  draft!: Draft;
  private sourceKey = '';

  constructor() {
    // The page rebuilds its houses on every night change: only reset the form when the saved details really change.
    effect(() => this.sync(this.house()));
  }

  ngOnInit(): void {
    this.sync(this.house());
  }

  private sync(house: House): void {
    const source = toDraft(house);
    const key = JSON.stringify(source);
    if (key === this.sourceKey) return;
    this.sourceKey = key;
    this.draft = source;
  }

  get canEdit(): boolean {
    return this.auth.can('housing', 'edit');
  }

  draftNights(): string[] {
    return stayNights(this.draft.arrivalDate, this.draft.departureDate);
  }

  draftBeds(): number {
    return houseBeds({ ...this.house(), announcedBeds: this.draft.announcedBeds ?? null });
  }

  draftPerPersonNight(): number | null {
    return pricePerPersonNight({ ...this.house(), ...this.payload() });
  }

  draftPaid(): number {
    return this.draft.payments.filter(payment => payment.paid).reduce((sum, payment) => sum + (Number(payment.amount) || 0), 0);
  }

  /** Owned logements only show payments once there are fees to pay. */
  showPayments(): boolean {
    return this.draft.status !== 'owned' || Boolean(this.draft.price) || this.draft.payments.length > 0;
  }

  addPayment(): void {
    this.draft.payments.push({ id: '', label: this.draft.payments.length ? 'Solde' : 'Acompte', amount: 0, paid: false });
  }

  removePayment(index: number): void {
    this.draft.payments.splice(index, 1);
  }

  dirty(): boolean {
    return JSON.stringify(toDraft(this.house())) !== JSON.stringify(this.draft);
  }

  private payload() {
    const draft = this.draft;
    return {
      name: draft.name.trim(),
      status: draft.status,
      site: draft.site.trim(),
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
    if (!this.canEdit || this.saving()) return;
    if (!this.draft.name.trim()) {
      this.toast.error('Donnez un nom au logement.');
      return;
    }
    this.saving.set(true);
    try {
      this.saved.emit(await this.api.updateHouse(this.house().id, this.payload()));
      this.toast.success('Fiche enregistrée.');
    } catch (error) {
      this.toast.error(apiError(error, 'Impossible d’enregistrer la fiche.'));
    } finally {
      this.saving.set(false);
    }
  }

  cancel(): void {
    this.draft = toDraft(this.house());
  }
}
