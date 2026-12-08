import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';
import { PublicApiService, PublicCivilRoom, PublicRsvpHousehold, PublicRsvpPayload } from '../../data/public-api.service';
import { CivilInvitationComponent } from './civil-invitation.component';

describe('Civil wedding invitation', () => {
  const household = (overrides: Partial<PublicRsvpHousehold> = {}): PublicRsvpHousehold => ({
    guestId: 'g1', invitedReligious: true, invitedCivil: true,
    people: [
      { id: 'g1', name: 'Camille Martin', firstName: 'Camille', kind: 'guest', rsvp: 'confirmed', civilRsvp: 'pending' },
      { id: 'g1__plus_one', name: 'Louis Durand', firstName: 'Louis', kind: 'plusOne', rsvp: 'pending', civilRsvp: 'pending' },
      { id: 'k1', name: 'Jules', firstName: 'Jules', kind: 'kid', rsvp: 'pending', civilRsvp: 'pending' },
    ],
    events: [], dietary: '', transport: '', needsHousing: false, arrivalDate: '',
    ...overrides,
  });
  const salamandre: PublicCivilRoom = { name: 'Salamandre', building: 'Maison de la Prairie', floor: '2e étage', photoUrl: '/photo.jpg' };

  async function render(start: PublicRsvpHousehold | null, rooms: PublicCivilRoom[] = [salamandre]) {
    const sent: PublicRsvpPayload[] = [];
    TestBed.configureTestingModule({ providers: [
      provideRouter([]),
      { provide: ActivatedRoute, useValue: { snapshot: { paramMap: convertToParamMap({ token: 'tok' }) } } },
      { provide: PublicApiService, useValue: {
        loadSite: async () => ({ coupleNames: ['Alice', 'Jean'], weddingDate: '2027-07-16', weddingPlace: '', timeZone: 'Europe/Paris', daysRemaining: 1, events: [] }),
        loadCivilVenue: async () => ({
          name: 'La Tuilerie de Talouan', address: 'La Fosse Rouge', startsOn: '2027-04-23', endsOn: '2027-04-25',
          townHall: 'Mairie de Villeneuve-sur-Yonne', ceremonyTime: '15:30', cocktailTime: '17:30', rsvpDeadline: '2027-03-01',
        }),
        loadCivilInvitation: async () => ({ rooms }),
        loadHousehold: async () => {
          if (!start) throw new Error('404');
          return start;
        },
        submitHousehold: async (_token: string, payload: PublicRsvpPayload) => {
          sent.push(payload);
          const answers = new Map(payload.people.map(person => [person.id, person.civilRsvp]));
          return { ...start!, dietary: payload.dietary ?? '', people: start!.people.map(person => ({ ...person, civilRsvp: answers.get(person.id)! })) };
        },
      } },
    ] });
    const fixture = TestBed.createComponent(CivilInvitationComponent);
    await fixture.whenStable();
    fixture.detectChanges();
    return { fixture, component: fixture.componentInstance, html: fixture.nativeElement as HTMLElement, sent };
  }

  it('greets the household by first name and shows the day, the town hall and their room', async () => {
    const { html } = await render(household());
    const text = html.textContent ?? '';
    expect(html.querySelector('.ci-keystone')?.textContent?.replace(/\s/g, '')).toBe('AJ');
    expect(text).toContain('samedi 24 avril 2027');
    expect(text).toContain('Mairie de Villeneuve-sur-Yonne, à 15 h 30');
    expect(text).toContain('Camille, Louis et Jules,');
    expect(text).toContain('Nous nous marierons deux fois.');
    expect(text).toContain('du vendredi soir au dimanche.');
    expect([...html.querySelectorAll('.ci-days li')].map(day => [...day.children].map(cell => cell.textContent?.trim()))).toEqual([
      ['Vendredi 23', 'Installation, puis dîner tous ensemble le soir.'],
      ['Samedi 24', 'Mariage à la mairie à 15 h 30, puis cocktail à la Tuilerie à partir de 17 h 30.'],
      ['Dimanche 25', 'Brunch, puis départs.'],
    ]);
    expect(text).toContain('Maison de la Prairie · 2e étage');
    expect(html.querySelector<HTMLImageElement>('.ci-room img')?.getAttribute('src')).toBe('/photo.jpg');
    expect(text).toContain('avant le 1er mars 2027');
  });

  it('sends the civil answers with the July answers unchanged, then thanks', async () => {
    const { fixture, component, html, sent } = await render(household());
    const send = () => html.querySelector<HTMLButtonElement>('.ci-send')!;
    expect(send().disabled).toBe(true);
    const [camille, louis, jules] = component.people();
    component.setAnswer(camille, 'confirmed');
    component.setAnswer(louis, 'confirmed');
    component.setAnswer(jules, 'declined');
    component.dietary = 'Sans gluten';
    fixture.detectChanges();
    expect(send().disabled).toBe(false);

    await component.submit();
    fixture.detectChanges();
    expect(sent[0]).toEqual({
      people: [
        { id: 'g1', rsvp: 'confirmed', civilRsvp: 'confirmed' },
        { id: 'g1__plus_one', rsvp: 'pending', civilRsvp: 'confirmed' },
        { id: 'k1', rsvp: 'pending', civilRsvp: 'declined' },
      ],
      dietary: 'Sans gluten',
    });
    expect(html.textContent).toContain('Merci, c’est noté.');
    expect(html.textContent).toContain('Nous avons hâte de vous retrouver à la Tuilerie.');
  });

  it('opens on the thanks note when everyone has already answered', async () => {
    const answered = household();
    answered.people = answered.people.map(person => ({ ...person, civilRsvp: 'declined' }));
    const { html } = await render(answered);
    expect(html.textContent).toContain('Vous nous manquerez.');
    expect(html.querySelector('.ci-send')).toBeNull();
  });

  it('skips unnamed people in the greeting, the room when there is none, and the July wording for civil-only guests', async () => {
    const start = household({ invitedReligious: false });
    start.people = [start.people[0], { ...start.people[1], name: 'Accompagnateur', firstName: '' }];
    const { html } = await render(start, []);
    const text = html.textContent ?? '';
    expect(text).toContain('Camille,');
    expect(text).not.toContain('Camille et');
    expect(text).toContain('Accompagnateur');
    expect(text).toContain('à la mairie, en petit comité');
    expect(text).not.toContain('mariage de juillet');
    expect(html.querySelector('.ci-room')).toBeNull();
  });

  it('explains when the link is not for the civil wedding or does not work', async () => {
    expect((await render(household({ invitedCivil: false }))).html.textContent).toContain('ne concerne pas le mariage civil');
    TestBed.resetTestingModule();
    expect((await render(null)).html.textContent).toContain('introuvable');
  });
});
