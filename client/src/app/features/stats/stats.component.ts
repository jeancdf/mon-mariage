import { Component, computed, inject } from '@angular/core';
import { CATS } from '../../data/seed';
import { WeddingStore } from '../../data/store';
import { Guest, GuestCategory, Rsvp } from '../../data/types';
import { GuestPerson, civilPeople, guestPeople } from '../../shared/wedding-utils';

type Side = 'elle' | 'moi';
type Group = 'famille' | 'temoins' | 'amis';
/** `person.rsvp` is the religious answer; `civilRsvp` is null for someone not invited to the civil wedding. */
interface Invited { person: GuestPerson; guest: Guest; side: Side | null; group: Group | null; religious: boolean; civilRsvp: Rsvp | null }

const SIDES: { key: Side; name: string }[] = [{ key: 'elle', name: 'Alice' }, { key: 'moi', name: 'Jean' }];
const GROUPS: { key: Group; label: string }[] = [
  { key: 'famille', label: 'Famille' },
  { key: 'temoins', label: 'Témoins' },
  { key: 'amis', label: 'Amis' },
];

const sideOf = (category: GuestCategory): Side | null =>
  category.endsWith('-elle') ? 'elle' : category.endsWith('-moi') ? 'moi' : null;
const groupOf = (category: GuestCategory): Group | null =>
  GROUPS.find(group => category.startsWith(group.key))?.key ?? null;
const plural = (count: number, word: string) => `${count} ${word}${count > 1 ? 's' : ''}`;
const percent = (value: number, total: number) => (total ? Math.round((value / total) * 100) : 0);

/** Everyone invited to at least one of the two weddings, each person once, the couple left out. */
function invitedPeople(guests: Guest[]): Invited[] {
  return guests.flatMap(guest => {
    const religious = guestPeople(guest);
    const civil = new Map(civilPeople(guest).map(person => [person.id, person.rsvp]));
    const people = religious.length ? religious : civilPeople(guest);
    return people
      // A kid has no side of their own: they count on their household's.
      .map(person => ({ person, category: person.isKid ? guest.category : person.category }))
      .filter(({ category }) => category !== 'maries')
      .map(({ person, category }) => ({
        person, guest, side: sideOf(category), group: groupOf(category),
        religious: religious.length > 0, civilRsvp: civil.get(person.id) ?? null,
      }));
  });
}

@Component({
  selector: 'app-stats',
  standalone: true,
  templateUrl: './stats.component.html',
})
export class StatsComponent {
  private readonly store = inject(WeddingStore);
  readonly percent = percent;

  readonly people = computed(() => invitedPeople(this.store.guests()));

  readonly sides = computed(() => {
    const people = this.people();
    return SIDES.map(side => {
      const mine = people.filter(entry => entry.side === side.key);
      const religious = mine.filter(entry => entry.religious);
      const civil = mine.filter(entry => entry.civilRsvp);
      return {
        ...side,
        total: mine.length,
        share: percent(mine.length, people.length),
        groups: GROUPS.map(group => ({ ...group, count: mine.filter(entry => entry.group === group.key).length })),
        religiousConfirmed: religious.filter(entry => entry.person.rsvp === 'confirmed').length,
        religiousTotal: religious.length,
        civilConfirmed: civil.filter(entry => entry.civilRsvp === 'confirmed').length,
        civilTotal: civil.length,
        answered: percent(religious.filter(entry => entry.person.rsvp !== 'pending').length, religious.length),
      };
    });
  });

  /** People whose label is « Ami / Témoin (côté à choisir) ». */
  readonly unsided = computed(() => this.people().filter(entry => entry.side === null).length);

  readonly verdict = computed(() => {
    const [alice, jean] = this.sides();
    if (alice.total === jean.total) return `Égalité parfaite : ${plural(alice.total, 'personne')} de chaque côté.`;
    const [more, less] = alice.total > jean.total ? [alice, jean] : [jean, alice];
    return `${more.name} a invité ${plural(more.total - less.total, 'personne')} de plus que ${less.name}.`;
  });

  /** Every label in use, biggest first. */
  readonly byCategory = computed(() => {
    const counts = new Map<GuestCategory, number>();
    for (const { person, guest } of this.people()) {
      const category = person.isKid ? guest.category : person.category;
      counts.set(category, (counts.get(category) ?? 0) + 1);
    }
    const rows = [...counts].map(([category, count]) => ({ category, label: CATS[category].label, count, side: sideOf(category) ?? 'none' }))
      .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label, 'fr'));
    const max = rows[0]?.count ?? 0;
    return rows.map(row => ({ ...row, width: percent(row.count, max) }));
  });

  readonly figures = computed(() => {
    const people = this.people();
    const guests = this.store.guests().filter(guest => guest.category !== 'maries');
    const both = people.filter(entry => entry.religious && entry.civilRsvp).length;
    const couples = guests.filter(guest => guest.hasPlusOne).length
      + guests.filter(guest => guest.partnerId).length / 2;
    const comingReligious = people.filter(entry => entry.religious && entry.person.rsvp !== 'declined');
    const sent = guests.filter(guest => guest.invitationSent).length;
    return [
      { label: 'Personnes invitées', value: String(people.length), note: `sur ${plural(guests.length, 'ligne')} de la liste` },
      { label: 'Couples', value: String(couples), note: `${percent(couples * 2, people.length)} % des invités viennent à deux` },
      { label: 'Aux deux mariages', value: String(both),
        note: `${people.filter(entry => entry.religious && !entry.civilRsvp).length} religieux seul · ${people.filter(entry => !entry.religious && entry.civilRsvp).length} civil seul` },
      { label: 'Besoin d’un couchage', value: String(comingReligious.filter(entry => entry.person.needsHousing).length), note: 'au religieux, hors déclinés' },
      { label: 'Régimes particuliers', value: String(guests.filter(guest => guest.dietary.trim()).length), note: 'lignes avec un régime noté' },
      { label: 'Invitations envoyées', value: `${sent}`, note: `sur ${guests.length} · ${percent(sent, guests.length)} %` },
    ];
  });

  /** The surnames that come back most, from three people up. */
  readonly bigFamilies = computed(() => {
    const counts = new Map<string, { name: string; count: number }>();
    for (const { person } of this.people()) {
      const name = person.lastName.trim();
      if (!name) continue;
      const key = name.toLocaleLowerCase('fr');
      const entry = counts.get(key) ?? { name, count: 0 };
      entry.count += 1;
      counts.set(key, entry);
    }
    return [...counts.values()].filter(entry => entry.count >= 3)
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'fr')).slice(0, 5);
  });
}
