import { Component, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { EventKey, Rsvp } from '../../data/types';
import { PublicApiService, PublicRsvpHousehold, PublicRsvpPerson } from '../../data/public-api.service';
import { EVENT_OPTIONS, stayDatesLabel } from '../../shared/wedding-utils';
import { PublicThemeService } from './public-theme.service';
import { PublicThemeToggleComponent } from './public-theme-toggle.component';

@Component({
  selector: 'app-rsvp',
  standalone: true,
  imports: [FormsModule, RouterLink, PublicThemeToggleComponent],
  templateUrl: './rsvp.component.html',
})
export class RsvpComponent {
  private readonly api = inject(PublicApiService);
  private readonly route = inject(ActivatedRoute);
  readonly publicTheme = inject(PublicThemeService);
  readonly eventOptions = EVENT_OPTIONS;
  readonly loading = signal(true);
  readonly saving = signal(false);
  readonly submitted = signal(false);
  readonly error = signal('');
  household: PublicRsvpHousehold | null = null;
  people: PublicRsvpPerson[] = [];
  events: EventKey[] = [];
  dietary = '';
  transport = '';
  needsHousing = false;
  arrivalDate = '';
  readonly arrivalOptions = signal<{ value: string; label: string }[]>([]);
  /** "Du vendredi 23 au dimanche 25 avril 2027 · La Tuilerie de Talouan". */
  readonly civilSummary = signal('');
  private currentToken = '';
  private loadSequence = 0;

  constructor() {
    void this.loadArrivalOptions();
    void this.loadCivilSummary();
    this.route.paramMap
      .pipe(takeUntilDestroyed())
      .subscribe(params => {
        this.currentToken = params.get('token') ?? '';
        this.submitted.set(false);
        this.error.set('');
        void this.load(this.currentToken);
      });
  }

  private async load(token: string): Promise<void> {
    const seq = ++this.loadSequence;
    this.loading.set(true);
    try {
      const household = await this.api.loadHousehold(token);
      if (seq !== this.loadSequence) return;
      this.applyHousehold(household);
      this.error.set('');
    } catch {
      if (seq !== this.loadSequence) return;
      this.household = null;
      this.error.set('Cette invitation est introuvable ou n’est plus valable.');
    } finally {
      if (seq === this.loadSequence) this.loading.set(false);
    }
  }

  /** The two days before the wedding and the wedding day itself. */
  private async loadArrivalOptions(): Promise<void> {
    try {
      const { weddingDate } = await this.api.loadSite();
      const format = new Intl.DateTimeFormat('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' });
      this.arrivalOptions.set([-2, -1, 0].map(offset => {
        const date = new Date(`${weddingDate}T12:00:00`);
        date.setDate(date.getDate() + offset);
        const label = format.format(date);
        const value = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
        return { value, label: label.charAt(0).toUpperCase() + label.slice(1) };
      }));
    } catch {
      // Without the wedding date, the "Autre jour" field still lets guests answer.
    }
  }

  private async loadCivilSummary(): Promise<void> {
    try {
      const venue = await this.api.loadCivilVenue();
      this.civilSummary.set([stayDatesLabel(venue), venue.name].filter(Boolean).join(' · '));
    } catch {
      // The civil answers work without the dates.
    }
  }

  setPersonRsvp(person: PublicRsvpPerson, answer: 'rsvp' | 'civilRsvp', rsvp: Rsvp): void {
    this.people = this.people.map(item => item.id === person.id ? { ...item, [answer]: rsvp } : item);
  }

  /** Someone still has no answer for a wedding the household is invited to. */
  hasPending(): boolean {
    const household = this.household;
    return !household || this.people.some(person =>
      (household.invitedReligious && person.rsvp === 'pending') || (household.invitedCivil && person.civilRsvp === 'pending'));
  }

  toggleEvent(eventKey: EventKey): void {
    this.events = this.events.includes(eventKey)
      ? this.events.filter(key => key !== eventKey)
      : [...this.events, eventKey];
  }

  async submit(): Promise<void> {
    if (!this.household || this.hasPending()) return;
    const invitedCivil = this.household.invitedCivil;
    this.submitted.set(false);
    this.saving.set(true);
    this.error.set('');
    try {
      const saved = await this.api.submitHousehold(this.currentToken, {
        people: this.people.map(person => ({ id: person.id, rsvp: person.rsvp, ...(invitedCivil ? { civilRsvp: person.civilRsvp } : {}) })),
        events: this.events,
        dietary: this.dietary,
        transport: this.transport,
        needsHousing: this.needsHousing,
        arrivalDate: this.arrivalDate,
      });
      this.applyHousehold(saved);
      this.submitted.set(true);
    } catch {
      this.error.set('Impossible d’enregistrer votre réponse. Réessayez.');
    } finally {
      this.saving.set(false);
    }
  }

  kindLabel(kind: PublicRsvpPerson['kind']): string {
    if (kind === 'plusOne') return 'Accompagnateur';
    if (kind === 'kid') return 'Enfant';
    return 'Invité';
  }

  private applyHousehold(household: PublicRsvpHousehold): void {
    this.household = household;
    this.people = household.people.map(person => ({ ...person }));
    this.events = [...household.events];
    this.dietary = household.dietary;
    this.transport = household.transport;
    this.needsHousing = household.needsHousing;
    this.arrivalDate = household.arrivalDate ?? '';
  }
}
