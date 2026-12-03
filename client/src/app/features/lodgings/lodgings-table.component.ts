import { Component, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { HousingApiService, HousingCalendar } from '../../data/housing-api.service';
import { House } from '../../data/types';
import { apiError } from '../../shared/api-error';
import { IconComponent } from '../../shared/icon.component';
import {
  PAYMENT_LABELS, bedNeedsByNight, bookedBedsByNight, coversNight, fmtDay, fmtMoney, fmtNight, fmtStay, houseBeds, houseWhere,
  isBooked, occupancyByHouse, paidAmount, paymentState, pricePerPersonNight, remainingAmount,
} from './lodging-utils';

@Component({
  selector: 'app-lodgings-table',
  standalone: true,
  imports: [RouterLink, IconComponent],
  templateUrl: './lodgings-table.component.html',
})
export class LodgingsTableComponent {
  private readonly api = inject(HousingApiService);

  readonly calendar = signal<HousingCalendar | null>(null);
  readonly loading = signal(true);
  readonly error = signal('');
  readonly openId = signal<string | null>(null);

  readonly nights = computed(() => this.calendar()?.nights ?? []);
  readonly booked = computed(() => (this.calendar()?.houses ?? []).filter(isBooked));
  readonly options = computed(() => (this.calendar()?.houses ?? []).filter(house => !isBooked(house)));
  readonly occupancy = computed(() => {
    const calendar = this.calendar();
    return calendar ? occupancyByHouse(calendar) : new Map<string, Map<string, number>>();
  });
  readonly bedsByNight = computed(() => {
    const calendar = this.calendar();
    return calendar ? bookedBedsByNight(calendar) : new Map<string, number>();
  });
  readonly needsByNight = computed(() => {
    const calendar = this.calendar();
    return calendar ? bedNeedsByNight(calendar) : new Map<string, number>();
  });
  readonly totals = computed(() => {
    const houses = this.booked();
    const shortNights = this.nights().filter(night => (this.needsByNight().get(night) ?? 0) > (this.bedsByNight().get(night) ?? 0));
    return {
      count: houses.length,
      beds: houses.reduce((sum, house) => sum + houseBeds(house), 0),
      price: houses.reduce((sum, house) => sum + (house.price ?? 0), 0),
      paid: houses.reduce((sum, house) => sum + paidAmount(house), 0),
      rest: houses.reduce((sum, house) => sum + remainingAmount(house), 0),
      shortNights,
    };
  });

  readonly paymentLabels = PAYMENT_LABELS;
  readonly fmtMoney = fmtMoney;
  readonly fmtNight = fmtNight;
  readonly fmtDay = fmtDay;
  readonly fmtStay = fmtStay;
  readonly houseBeds = houseBeds;
  readonly houseWhere = houseWhere;
  readonly paymentState = paymentState;
  readonly pricePerPersonNight = pricePerPersonNight;
  readonly remainingAmount = remainingAmount;
  readonly coversNight = coversNight;

  constructor() {
    void this.load();
  }

  async load(): Promise<void> {
    this.loading.set(true);
    this.error.set('');
    try {
      this.calendar.set(await this.api.loadCalendar());
    } catch (error) {
      this.error.set(apiError(error, 'Impossible de charger les logements.'));
    } finally {
      this.loading.set(false);
    }
  }

  toggle(house: House): void {
    this.openId.update(id => id === house.id ? null : house.id);
  }

  placed(house: House, night: string): number {
    return this.occupancy().get(house.id)?.get(night) ?? 0;
  }

  isShort(night: string): boolean {
    return (this.needsByNight().get(night) ?? 0) > (this.bedsByNight().get(night) ?? 0);
  }
}
