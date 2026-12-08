import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';
import { of } from 'rxjs';
import { PublicApiService, PublicRsvpHousehold, PublicRsvpPayload } from '../../data/public-api.service';
import { RsvpComponent } from './rsvp.component';

describe('Guest RSVP form', () => {
  const household = (overrides: Partial<PublicRsvpHousehold> = {}): PublicRsvpHousehold => ({
    guestId: 'g1', invitedReligious: true, invitedCivil: true,
    people: [{ id: 'g1', name: 'Paul Martin', firstName: 'Paul', kind: 'guest', rsvp: 'pending', civilRsvp: 'pending' }],
    events: [], dietary: '', transport: '', needsHousing: false, arrivalDate: '',
    ...overrides,
  });

  async function render(start: PublicRsvpHousehold) {
    const sent: PublicRsvpPayload[] = [];
    TestBed.configureTestingModule({ providers: [
      provideRouter([]),
      { provide: ActivatedRoute, useValue: { paramMap: of(convertToParamMap({ token: 'tok' })) } },
      { provide: PublicApiService, useValue: {
        loadSite: async () => ({ coupleNames: [], weddingDate: '2027-07-16', weddingPlace: '', timeZone: 'Europe/Paris', daysRemaining: 1, events: [] }),
        loadCivilVenue: async () => ({
          name: 'La Tuilerie de Talouan', address: '', startsOn: '2027-04-23', endsOn: '2027-04-25',
          townHall: '', ceremonyTime: '', cocktailTime: '', rsvpDeadline: '',
        }),
        loadHousehold: async () => start,
        submitHousehold: async (_token: string, payload: PublicRsvpPayload) => { sent.push(payload); return start; },
      } },
    ] });
    const fixture = TestBed.createComponent(RsvpComponent);
    await fixture.whenStable();
    fixture.detectChanges();
    return { fixture, component: fixture.componentInstance, html: fixture.nativeElement as HTMLElement, sent };
  }

  const eyebrows = (html: HTMLElement) => [...html.querySelectorAll('.eyebrow')].map(item => item.textContent?.trim());

  it('asks for the civil and the July answers and sends both', async () => {
    const { fixture, component, html, sent } = await render(household());
    expect(eyebrows(html)).toEqual(['Mariage civil', 'Mariage de juillet', 'Arrivée en juillet', 'Événements']);
    expect(html.textContent).toContain('Du vendredi 23 au dimanche 25 avril 2027 · La Tuilerie de Talouan');

    const person = component.people[0];
    component.setPersonRsvp(person, 'rsvp', 'confirmed');
    expect(component.hasPending()).toBe(true);
    component.setPersonRsvp(component.people[0], 'civilRsvp', 'declined');
    expect(component.hasPending()).toBe(false);

    await component.submit();
    fixture.detectChanges();
    expect(sent[0].people).toEqual([{ id: 'g1', rsvp: 'confirmed', civilRsvp: 'declined' }]);
  });

  it('only asks a civil-only household about the civil wedding', async () => {
    const { component, html } = await render(household({ invitedReligious: false }));
    expect(eyebrows(html)).toEqual(['Mariage civil']);
    expect(html.textContent).not.toContain('couchage');
    component.setPersonRsvp(component.people[0], 'civilRsvp', 'confirmed');
    expect(component.hasPending()).toBe(false);
  });

  it('keeps the July-only form unchanged and sends no civil answer', async () => {
    const { component, html, sent } = await render(household({ invitedCivil: false }));
    expect(eyebrows(html)).toEqual(['Présence', 'Arrivée en juillet', 'Événements']);
    component.setPersonRsvp(component.people[0], 'rsvp', 'confirmed');
    await component.submit();
    expect(sent[0].people).toEqual([{ id: 'g1', rsvp: 'confirmed' }]);
  });
});
