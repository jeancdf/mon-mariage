import { Component, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { PublicApiService, PublicCivilVenue, PublicSiteInfo } from '../../data/public-api.service';
import { stayDatesLabel } from '../../shared/wedding-utils';
import { PublicThemeService } from './public-theme.service';
import { PublicThemeToggleComponent } from './public-theme-toggle.component';

export interface CivilProgrammeDay {
  label: string;
  title: string;
  detail: string;
  main?: boolean;
}

const NIGHTS = ['', 'Une nuit', 'Deux nuits', 'Trois nuits', 'Quatre nuits'];

/** Public page of the civil wedding weekend, open to anyone with the link. */
@Component({
  selector: 'app-public-civil',
  standalone: true,
  imports: [RouterLink, PublicThemeToggleComponent],
  templateUrl: './public-civil.component.html',
})
export class PublicCivilComponent {
  private readonly api = inject(PublicApiService);
  readonly publicTheme = inject(PublicThemeService);
  readonly site = signal<PublicSiteInfo | null>(null);
  readonly venue = signal<PublicCivilVenue | null>(null);
  readonly error = signal('');
  readonly loading = signal(true);

  readonly coupleLabel = computed(() => {
    const names = this.site()?.coupleNames ?? [];
    return names.length >= 2 ? `${names[0]} & ${names[1]}` : (names[0] ?? 'Alice & Jean');
  });

  readonly datesLabel = computed(() => {
    const venue = this.venue();
    return venue ? stayDatesLabel(venue) : '';
  });

  /** Arrival on the first day, the town hall the next day, departures on the last day. */
  readonly programme = computed<CivilProgrammeDay[]>(() => {
    const venue = this.venue();
    if (!venue?.startsOn || !venue.endsOn) return [];
    const ceremony = this.shiftDay(venue.startsOn, 1);
    if (ceremony >= venue.endsOn) return [];
    return [
      { label: this.dayLabel(venue.startsOn), title: 'Arrivée et installation', detail: 'Installation sur place et dîner tous ensemble le soir.' },
      { label: this.dayLabel(ceremony), title: 'Cérémonie à la mairie', detail: 'Puis retour au domaine pour fêter ça.', main: true },
      { label: this.dayLabel(venue.endsOn), title: 'Brunch et départs', detail: 'On se dit au revoir après le brunch.' },
    ];
  });

  readonly nightsLabel = computed(() => {
    const venue = this.venue();
    if (!venue?.startsOn || !venue.endsOn) return '';
    const nights = Math.round((Date.parse(venue.endsOn) - Date.parse(venue.startsOn)) / 86_400_000);
    return `${NIGHTS[nights] ?? `${nights} nuits`} sur place`;
  });

  readonly mapsUrl = computed(() => {
    const venue = this.venue();
    const query = [venue?.name, venue?.address].filter(Boolean).join(', ');
    return query ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query)}` : '';
  });

  constructor() {
    void this.load();
  }

  hideBrokenPhoto(event: Event): void {
    const img = event.target as HTMLImageElement | null;
    if (img) img.hidden = true;
  }

  private shiftDay(day: string, days: number): string {
    const date = new Date(`${day}T12:00:00Z`);
    date.setUTCDate(date.getUTCDate() + days);
    return date.toISOString().slice(0, 10);
  }

  /** "Vendredi 23". */
  private dayLabel(day: string): string {
    const label = new Date(`${day}T12:00:00Z`).toLocaleDateString('fr-FR', { timeZone: 'UTC', weekday: 'long', day: 'numeric' });
    return label.charAt(0).toUpperCase() + label.slice(1);
  }

  private async load(): Promise<void> {
    const [site, venue] = await Promise.allSettled([this.api.loadSite(), this.api.loadCivilVenue()]);
    if (site.status === 'fulfilled') this.site.set(site.value);
    if (venue.status === 'fulfilled') this.venue.set(venue.value);
    else this.error.set('Impossible de charger les dates et le lieu du mariage civil.');
    this.loading.set(false);
  }
}
