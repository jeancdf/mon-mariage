import { Component, EventEmitter, HostListener, Input, Output } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { EventKey, Guest, Kid, Rsvp } from '../../data/types';
import type { Wedding } from './guests.component';

/** One line of the household in an invitation card: the guest, the plus-one or a child. */
interface HouseholdRow { id: string; label: string; kid?: Kid }
import { CATEGORY_OPTIONS, cloneGuest, emptyGuest, EVENT_OPTIONS, ORGANIZATION_ROLE_OPTIONS, RSVP_OPTIONS } from '../../shared/wedding-utils';
import { IconComponent } from '../../shared/icon.component';

@Component({
  selector: 'app-guest-modal',
  standalone: true,
  imports: [FormsModule, IconComponent],
  templateUrl: './guest-modal.component.html',
})
export class GuestModalComponent {
  @Output() closeModal = new EventEmitter<void>();
  @Output() saveGuest = new EventEmitter<Guest>();
  /** Asks the page to copy this household's invitation link, creating it the first time. */
  @Output() copyLink = new EventEmitter<Guest>();
  /** Same link, opening the civil wedding invitation (/i/:token/civil). */
  @Output() copyCivilLink = new EventEmitter<Guest>();
  /** Asks the page to replace this household's invitation link. */
  @Output() regenerateLink = new EventEmitter<Guest>();
  @Input() saving = false;

  readonly categoryOptions = CATEGORY_OPTIONS;
  readonly rsvpOptions = RSVP_OPTIONS;
  readonly eventOptions = EVENT_OPTIONS;
  readonly organizationRoleOptions = ORGANIZATION_ROLE_OPTIONS;
  readonly weddings = [
    { key: 'civil' as const, name: 'Mariage civil',
      note: 'Ces réponses servent au logement de la page Mariage civil.',
      offNote: 'Pas invité au mariage civil. Cochez pour l’ajouter à cette liste.' },
    { key: 'religieux' as const, name: 'Mariage religieux',
      note: 'Ces réponses servent au plan de table, à l’hébergement et à la part du budget. Un refus libère la chambre et le siège.',
      offNote: 'Pas invité au mariage religieux : le foyer sort du plan de table, de l’hébergement et du budget.' },
  ];
  form: Guest = emptyGuest();
  isEditing = false;
  /** The household being edited, as saved; null when adding one. */
  source: Guest | null = null;

  @Input() set guest(value: Guest | null) {
    this.isEditing = Boolean(value);
    this.source = value;
    this.form = value ? cloneGuest(value) : emptyGuest();
    this.form.plusOneRsvp ??= this.form.rsvp;
    this.form.invitedReligious ??= true;
    this.form.invitedCivil ??= false;
    this.form.civilRsvp ??= 'pending';
    this.form.civilPlusOneRsvp ??= 'pending';
    this.form.kids = this.form.kids.map(kid => ({
      ...kid, age: this.normalizeAge(kid.age), rsvp: kid.rsvp ?? this.form.rsvp, civilRsvp: kid.civilRsvp ?? 'pending',
    }));
  }

  invited(wedding: Wedding): boolean {
    return wedding === 'civil' ? Boolean(this.form.invitedCivil) : this.form.invitedReligious !== false;
  }

  setInvited(wedding: Wedding, invited: boolean): void {
    if (wedding === 'civil') this.form.invitedCivil = invited;
    else this.form.invitedReligious = invited;
  }

  householdRows(): HouseholdRow[] {
    return [
      { id: 'main', label: this.form.firstName.trim() || 'Invité principal' },
      ...(this.form.hasPlusOne ? [{ id: 'plus-one', label: this.form.plusOneName.trim() || 'Accompagnateur' }] : []),
      ...this.form.kids.map(kid => ({ id: kid.id, label: kid.name.trim() || 'Enfant', kid })),
    ];
  }

  rsvpOf(wedding: Wedding, row: HouseholdRow): Rsvp {
    const civil = wedding === 'civil';
    if (row.kid) return (civil ? row.kid.civilRsvp : row.kid.rsvp) ?? 'pending';
    if (row.id === 'plus-one') return (civil ? this.form.civilPlusOneRsvp : this.form.plusOneRsvp) ?? 'pending';
    return (civil ? this.form.civilRsvp : this.form.rsvp) ?? 'pending';
  }

  setRsvp(wedding: Wedding, row: HouseholdRow, rsvp: Rsvp): void {
    const civil = wedding === 'civil';
    if (row.kid) {
      if (civil) row.kid.civilRsvp = rsvp;
      else row.kid.rsvp = rsvp;
    } else if (row.id === 'plus-one') {
      if (civil) this.form.civilPlusOneRsvp = rsvp;
      else this.form.plusOneRsvp = rsvp;
    } else if (civil) this.form.civilRsvp = rsvp;
    else this.form.rsvp = rsvp;
  }

  toggleEvent(eventKey: EventKey): void {
    this.form.events = this.form.events.includes(eventKey)
      ? this.form.events.filter(key => key !== eventKey)
      : [...this.form.events, eventKey];
  }

  applyHouseholdRsvp(wedding: Wedding, rsvp: Rsvp): void {
    this.form = wedding === 'civil'
      ? { ...this.form, civilRsvp: rsvp, civilPlusOneRsvp: rsvp, kids: this.form.kids.map(kid => ({ ...kid, civilRsvp: rsvp })) }
      : { ...this.form, rsvp, plusOneRsvp: rsvp, kids: this.form.kids.map(kid => ({ ...kid, rsvp })) };
  }

  valid(): boolean {
    return Boolean(this.form.firstName.trim()) && (this.invited('civil') || this.invited('religieux')) && this.form.kids.every(kid => {
      const age = this.normalizeAge(kid.age);
      return Boolean(kid.name.trim())
        && (age === '' || (Number.isInteger(Number(age)) && Number(age) >= 0 && Number(age) <= 17));
    });
  }

  submit(): void {
    if (this.saving || !this.valid()) return;
    const payload = cloneGuest(this.form);
    payload.kids = payload.kids.map(kid => ({ ...kid, age: this.normalizeAge(kid.age) }));
    this.saveGuest.emit(payload);
  }

  private normalizeAge(age: number | string | null | undefined): number | string {
    return age === null || age === undefined ? '' : age;
  }

  @HostListener('document:keydown.escape')
  onEscape(): void {
    if (!this.saving) this.closeModal.emit();
  }
}
