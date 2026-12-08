import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { Rsvp } from '../../data/types';
import {
  PublicApiService,
  PublicCivilRoom,
  PublicCivilVenue,
  PublicRsvpHousehold,
  PublicRsvpPerson,
  PublicSiteInfo,
} from '../../data/public-api.service';
import { frenchDate, frenchTime } from '../../shared/wedding-utils';
import { PublicThemeService } from './public-theme.service';
import { PublicThemeToggleComponent } from './public-theme-toggle.component';

interface WeekendDay { label: string; text: string; main?: boolean }

const shiftDay = (day: string, days: number): string => {
  const date = new Date(`${day}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
};

const weekday = (day: string): string =>
  new Date(`${day}T12:00:00Z`).toLocaleDateString('fr-FR', { timeZone: 'UTC', weekday: 'long' });

/** "Vendredi 23". */
const dayLabel = (day: string): string => {
  const label = new Date(`${day}T12:00:00Z`).toLocaleDateString('fr-FR', { timeZone: 'UTC', weekday: 'long', day: 'numeric' });
  return label.charAt(0).toUpperCase() + label.slice(1);
};

/** "Camille", "Camille et Louis", "Camille, Louis et Jules". */
const joinNames = (names: string[]): string =>
  names.length > 1 ? `${names.slice(0, -1).join(', ')} et ${names[names.length - 1]}` : (names[0] ?? '');

/** The civil wedding invitation a household opens from its personal link (/i/:token/civil). */
@Component({
  selector: 'app-civil-invitation',
  standalone: true,
  imports: [FormsModule, RouterLink, PublicThemeToggleComponent],
  templateUrl: './civil-invitation.component.html',
})
export class CivilInvitationComponent {
  private readonly api = inject(PublicApiService);
  readonly publicTheme = inject(PublicThemeService);
  readonly token = inject(ActivatedRoute).snapshot.paramMap.get('token') ?? '';
  readonly loading = signal(true);
  readonly error = signal('');
  readonly saving = signal(false);
  readonly saveError = signal('');
  /** The thanks note replaces the form once every person has a civil answer. */
  readonly answered = signal(false);
  readonly site = signal<PublicSiteInfo | null>(null);
  readonly venue = signal<PublicCivilVenue | null>(null);
  readonly household = signal<PublicRsvpHousehold | null>(null);
  readonly rooms = signal<PublicCivilRoom[]>([]);
  readonly people = signal<PublicRsvpPerson[]>([]);
  dietary = '';

  readonly couple = computed(() => {
    const names = this.site()?.coupleNames ?? [];
    return names.length >= 2 ? [names[0], names[1]] : ['Alice', 'Jean'];
  });

  readonly initials = computed(() => this.couple().map(name => name.charAt(0).toUpperCase()));

  readonly salutation = computed(() => joinNames(this.people().map(person => person.firstName).filter(Boolean)));

  /** The town hall is the day after arrival, as on the public civil page. */
  readonly ceremonyDay = computed(() => {
    const startsOn = this.venue()?.startsOn;
    return startsOn ? shiftDay(startsOn, 1) : '';
  });

  readonly ceremonyDate = computed(() => (this.ceremonyDay() ? frenchDate(this.ceremonyDay(), true) : ''));

  /** "Mairie de Villeneuve-sur-Yonne, à 15 h". */
  readonly ceremonyPlace = computed(() => {
    const venue = this.venue();
    const time = frenchTime(venue?.ceremonyTime ?? '');
    return [venue?.townHall || (time ? 'À la mairie' : ''), time ? `à ${time}` : ''].filter(Boolean).join(', ');
  });

  readonly stayText = computed(() => {
    const venue = this.venue();
    const days = venue?.startsOn && venue.endsOn ? `, du ${weekday(venue.startsOn)} soir au ${weekday(venue.endsOn)}` : '';
    return 'Pour l’occasion, nous avons loué une ancienne tuilerie au milieu des pommiers, près de Villeneuve-sur-Yonne. '
      + `Nous aimerions y passer le week-end avec vous${days}.`;
  });

  readonly weekend = computed<WeekendDay[]>(() => {
    const venue = this.venue();
    const ceremony = this.ceremonyDay();
    if (!venue?.startsOn || !venue.endsOn || ceremony >= venue.endsOn) return [];
    const time = frenchTime(venue.ceremonyTime);
    const cocktail = frenchTime(venue.cocktailTime);
    const after = cocktail ? `puis cocktail à la Tuilerie à partir de ${cocktail}` : 'puis la fête à la Tuilerie';
    return [
      { label: dayLabel(venue.startsOn), text: 'Installation, puis dîner tous ensemble le soir.' },
      { label: dayLabel(ceremony), text: `Mariage à la mairie${time ? ` à ${time}` : ''}, ${after}.`, main: true },
      { label: dayLabel(venue.endsOn), text: 'Brunch, puis départs.' },
    ];
  });

  readonly deadline = computed(() => {
    const day = this.venue()?.rsvpDeadline;
    return day ? frenchDate(day) : '';
  });

  readonly pending = computed(() => this.people().some(person => person.civilRsvp === 'pending'));

  readonly comingCount = computed(() => this.people().filter(person => person.civilRsvp === 'confirmed').length);

  readonly mapsUrl = computed(() => {
    const venue = this.venue();
    const query = [venue?.name, venue?.address].filter(Boolean).join(', ');
    return query ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query)}` : '';
  });

  constructor() {
    void this.load();
  }

  displayName(person: PublicRsvpPerson): string {
    return person.firstName || person.name;
  }

  /** "Maison de la Prairie · 2e étage". */
  roomPlace(room: PublicCivilRoom): string {
    return [room.building, room.floor].filter(Boolean).join(' · ');
  }

  setAnswer(person: PublicRsvpPerson, civilRsvp: Rsvp): void {
    this.people.update(people => people.map(item => (item.id === person.id ? { ...item, civilRsvp } : item)));
  }

  async submit(): Promise<void> {
    if (this.pending() || this.saving()) return;
    this.saving.set(true);
    this.saveError.set('');
    try {
      // The religious answers are sent back unchanged: the server needs one per person.
      const saved = await this.api.submitHousehold(this.token, {
        people: this.people().map(person => ({ id: person.id, rsvp: person.rsvp, civilRsvp: person.civilRsvp })),
        dietary: this.dietary,
      });
      this.applyHousehold(saved);
    } catch {
      this.saveError.set('Impossible d’enregistrer votre réponse. Réessayez.');
    } finally {
      this.saving.set(false);
    }
  }

  hideBrokenPhoto(event: Event): void {
    const img = event.target as HTMLImageElement | null;
    if (img) img.hidden = true;
  }

  private applyHousehold(household: PublicRsvpHousehold): void {
    this.household.set(household);
    this.people.set(household.people.map(person => ({ ...person })));
    this.dietary = household.dietary;
    this.answered.set(!this.pending());
  }

  private async load(): Promise<void> {
    const [household, site, venue, invitation] = await Promise.allSettled([
      this.api.loadHousehold(this.token),
      this.api.loadSite(),
      this.api.loadCivilVenue(),
      this.api.loadCivilInvitation(this.token),
    ]);
    if (household.status === 'fulfilled') this.applyHousehold(household.value);
    else this.error.set('Cette invitation est introuvable ou n’est plus valable.');
    if (site.status === 'fulfilled') this.site.set(site.value);
    if (venue.status === 'fulfilled') this.venue.set(venue.value);
    if (invitation.status === 'fulfilled') this.rooms.set(invitation.value.rooms);
    this.loading.set(false);
  }
}
