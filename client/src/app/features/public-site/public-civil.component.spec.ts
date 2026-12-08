import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { PublicApiService, PublicCivilVenue } from '../../data/public-api.service';
import { PublicCivilComponent } from './public-civil.component';

describe('Public civil wedding page', () => {
  const venue: PublicCivilVenue = { name: 'La Tuilerie de Talouan', address: 'La Fosse Rouge, 89500 Villeneuve-sur-Yonne', startsOn: '2027-04-23', endsOn: '2027-04-25',
    townHall: '', ceremonyTime: '', cocktailTime: '', rsvpDeadline: '' };

  async function render(civil: PublicCivilVenue) {
    TestBed.configureTestingModule({ providers: [
      provideRouter([]),
      { provide: PublicApiService, useValue: {
        loadSite: async () => ({ coupleNames: ['Alice', 'Jean'], weddingDate: '2027-07-16', weddingPlace: '', timeZone: 'Europe/Paris', daysRemaining: 1, events: [] }),
        loadCivilVenue: async () => civil,
      } },
    ] });
    const fixture = TestBed.createComponent(PublicCivilComponent);
    await fixture.whenStable();
    fixture.detectChanges();
    return { component: fixture.componentInstance, html: fixture.nativeElement as HTMLElement };
  }

  it('shows the couple, the stay dates and a three-day programme with the town hall on the second day', async () => {
    const { component, html } = await render(venue);
    expect(html.querySelector('h1')?.textContent).toBe('Alice & Jean');
    expect(html.textContent).toContain('Du vendredi 23 au dimanche 25 avril 2027');
    expect(component.nightsLabel()).toBe('Deux nuits sur place');
    expect(component.programme().map(day => `${day.label} ${day.title}`)).toEqual([
      'Vendredi 23 Arrivée et installation', 'Samedi 24 Cérémonie à la mairie', 'Dimanche 25 Brunch et départs',
    ]);
    expect(html.querySelector<HTMLAnchorElement>('.pc-address a')?.href).toContain('La%20Tuilerie%20de%20Talouan');
  });

  it('hides the programme while the stay dates are unknown', async () => {
    const { component, html } = await render({ ...venue, startsOn: '', endsOn: '' });
    expect(component.programme()).toEqual([]);
    expect(html.querySelector('.pc-programme')).toBeNull();
    expect(html.querySelector('.pc-dates')).toBeNull();
  });
});
