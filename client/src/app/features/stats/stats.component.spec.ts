import { TestBed } from '@angular/core/testing';
import { StatsComponent } from './stats.component';
import { WeddingStore } from '../../data/store';
import { emptyGuest } from '../../shared/wedding-utils';
import { Guest } from '../../data/types';

const guest = (id: string, patch: Partial<Guest>): Guest => ({ ...emptyGuest(), id, firstName: id, lastName: 'Martin', ...patch });

describe('StatsComponent', () => {
  const render = (guests: Guest[]) => {
    TestBed.inject(WeddingStore).guests.set(guests);
    const fixture = TestBed.createComponent(StatsComponent);
    fixture.detectChanges();
    return { component: fixture.componentInstance, text: (fixture.nativeElement as HTMLElement).textContent ?? '' };
  };

  it('counts each side by person, the +1 on their own label, and leaves the couple out', () => {
    const { component, text } = render([
      guest('m', { category: 'maries' }),
      guest('julie', { category: 'temoins-elle', rsvp: 'confirmed', hasPlusOne: true, plusOneName: 'Amine Djerba', plusOneCategory: 'amis-elle' }),
      guest('mere', { category: 'famille-elle', invitedCivil: true, civilRsvp: 'confirmed', civilPlusOneRsvp: 'confirmed', hasPlusOne: true, plusOneName: 'Père Martin' }),
      guest('ami', { category: 'amis-moi', rsvp: 'declined', lastName: 'Durand' }),
      guest('vince', { category: 'temoins-moi', partnerId: 'soeur', lastName: 'Durand' }),
      guest('soeur', { category: 'famille-moi', partnerId: 'vince', invitedReligious: false, invitedCivil: true, lastName: 'Durand' }),
      guest('flou', { category: 'amis' }),
    ]);

    const [alice, jean] = component.sides();
    expect(alice).toMatchObject({ name: 'Alice', total: 4, religiousConfirmed: 1, religiousTotal: 4, civilConfirmed: 2, civilTotal: 2, answered: 25 });
    expect(alice.groups.map(group => group.count)).toEqual([2, 1, 1]);
    expect(jean).toMatchObject({ name: 'Jean', total: 3, religiousTotal: 2, civilTotal: 1, answered: 50 });
    expect(component.unsided()).toBe(1);
    expect(component.verdict()).toBe('Alice a invité 1 personne de plus que Jean.');
    expect(component.byCategory()[0]).toMatchObject({ label: 'Famille Alice', count: 2, side: 'elle' });

    const figures = Object.fromEntries(component.figures().map(figure => [figure.label, figure]));
    expect(figures['Personnes invitées']).toMatchObject({ value: '8', note: 'sur 6 lignes de la liste' });
    expect(figures['Couples'].value).toBe('3');
    expect(figures['Aux deux mariages']).toMatchObject({ value: '2', note: '5 religieux seul · 1 civil seul' });
    expect(component.bigFamilies()).toEqual([{ name: 'Martin', count: 4 }, { name: 'Durand', count: 3 }]);
    expect(text).toContain('Alice a invité 1 personne de plus que Jean.');
    expect(text).toContain('Côté à choisir · 1');
  });

  it('says so when both sides are level, and when the list is empty', () => {
    expect(render([]).text).toContain('Aucun invité pour l’instant.');
    TestBed.resetTestingModule();
    const { component } = render([guest('a', { category: 'amis-elle' }), guest('b', { category: 'famille-moi' })]);
    expect(component.verdict()).toBe('Égalité parfaite : 1 personne de chaque côté.');
  });
});
