import { HttpClient, provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { EventConfigService, EventConfiguration } from '../data/event-config.service';
import { WeddingStore } from '../data/store';
import { DemoBackendService } from '../demo/demo-backend.service';
import { DemoModeService } from '../demo/demo-mode.service';
import { demoInterceptor } from '../demo/demo.interceptor';
import { emptyGuest, fmtDate, fmtShortDate } from '../shared/wedding-utils';
import { firstAllowedRoute } from './auth.guards';
import { authInterceptor } from './auth.interceptor';
import { AuthService } from './auth.service';
import { AuthAccount, AuthResponse, SectionKey } from './auth.types';

const makeAccount = (overrides: Partial<AuthAccount> = {}): AuthAccount => {
  const sections: SectionKey[] = [
    'dashboard', 'guests', 'vendors', 'housing', 'seating', 'budget', 'todos', 'final_weeks', 'ideas',
  ];
  const permissions = Object.fromEntries(
    sections.map(section => [section, { canView: true, canEdit: true }]),
  ) as AuthAccount['permissions'];
  return {
    id: 'acc-1',
    guestId: null,
    email: 'marie@exemple.fr',
    profileKey: 'organizer',
    isOrganizer: true,
    permissions,
    ...overrides,
  };
};

const sampleConfig = (): EventConfiguration => ({
  weddingDate: '2027-07-16',
  weddingPlace: 'Domaine',
  preparationStart: '2027-05-21',
  dailyStart: '2027-07-09',
  timeZone: 'Europe/Paris',
  coupleNames: ['Camille', 'Alexandre'],
});

describe('Auth, demo, store and date audit fixes', () => {
  let http: HttpClient;
  let httpMock: HttpTestingController;
  let auth: AuthService;
  let demo: DemoModeService;
  let store: WeddingStore;
  let eventConfig: EventConfigService;
  let router: Router;

  beforeEach(() => {
    sessionStorage.clear();
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(withInterceptors([demoInterceptor, authInterceptor])),
        provideHttpClientTesting(),
        provideRouter([]),
      ],
    });
    http = TestBed.inject(HttpClient);
    httpMock = TestBed.inject(HttpTestingController);
    auth = TestBed.inject(AuthService);
    demo = TestBed.inject(DemoModeService);
    store = TestBed.inject(WeddingStore);
    eventConfig = TestBed.inject(EventConfigService);
    router = TestBed.inject(Router);
  });

  afterEach(() => {
    httpMock.verify();
    demo.deactivate();
    sessionStorage.clear();
  });

  it('C3: deactivates demo mode before calling real login, verifyInvitation and acceptInvitation', async () => {
    demo.activate();
    store.addGuest({ ...emptyGuest(), id: 'stale-g', firstName: 'Demo' });
    expect(demo.active()).toBe(true);

    const loginPromise = auth.login('real@exemple.fr', 'secret-password-12');
    expect(demo.active()).toBe(false);

    const loginReq = httpMock.expectOne('/api/auth/login');
    expect(loginReq.request.method).toBe('POST');
    const response: AuthResponse = { account: makeAccount({ email: 'real@exemple.fr' }), csrfToken: 'real-csrf' };
    loginReq.flush(response);
    await loginPromise;

    expect(auth.account()?.email).toBe('real@exemple.fr');
    expect(store.guests()).toEqual([]);

    demo.activate();
    const verifyPromise = auth.verifyInvitation('real-invite-token');
    expect(demo.active()).toBe(false);
    httpMock.expectOne('/api/auth/invitation/verify').flush({ valid: true });
    await verifyPromise;

    demo.activate();
    const acceptPromise = auth.acceptInvitation('real-invite-token', 'new-password-12');
    expect(demo.active()).toBe(false);
    httpMock.expectOne('/api/auth/invitation/accept').flush({ success: true });
    await acceptPromise;
  });

  it('C3: passes through non-demo RSVP tokens to the real API even when demo mode is active', async () => {
    demo.activate();
    const backend = TestBed.inject(DemoBackendService);
    expect(backend.hasRsvpToken('real-guest-token')).toBe(false);

    const reqPromise = firstValueFrom(http.get('/api/public/rsvp/real-guest-token'));
    const req = httpMock.expectOne('/api/public/rsvp/real-guest-token');
    req.flush({ guestId: 'real-1', people: [], events: [], dietary: '', transport: '', needsHousing: false });

    const payload = await reqPromise as { guestId: string };
    expect(payload.guestId).toBe('real-1');
  });

  it('C4 & M32: keeps session intact on 401 from /api/auth/password, but clears session, store and eventConfig on other 401s', async () => {
    const navigateSpy = vi.spyOn(router, 'navigateByUrl').mockResolvedValue(true);

    // Log in and populate store + eventConfig
    const loginPromise = auth.login('user@exemple.fr', 'password-1234');
    httpMock.expectOne('/api/auth/login').flush({ account: makeAccount(), csrfToken: 'csrf-1' });
    await loginPromise;

    store.addGuest({ ...emptyGuest(), id: 'g1', firstName: 'Alice' });
    const configPromise = eventConfig.load();
    httpMock.expectOne('/api/event-config').flush(sampleConfig());
    await configPromise;

    // 401 on wrong current password must NOT clear session or redirect
    let passwordErrorStatus = 0;
    const passwordPromise = auth.changePassword('wrong-password', 'new-password-123').catch(err => {
      passwordErrorStatus = err.status;
    });
    httpMock.expectOne('/api/auth/password').flush({ message: 'Mot de passe actuel incorrect.' }, { status: 401, statusText: 'Unauthorized' });
    await passwordPromise;
    await Promise.resolve();

    expect(passwordErrorStatus).toBe(401);
    expect(auth.authenticated()).toBe(true);
    expect(store.guests()).toHaveLength(1);
    expect(eventConfig.configuration()).not.toBeNull();
    expect(navigateSpy).not.toHaveBeenCalled();

    // 401 on a protected endpoint MUST clear session, store and eventConfig and redirect
    const protectedPromise = firstValueFrom(http.get('/api/guests')).catch(() => undefined);
    httpMock.expectOne('/api/guests').flush({}, { status: 401, statusText: 'Unauthorized' });
    await protectedPromise;
    await Promise.resolve();

    expect(auth.authenticated()).toBe(false);
    expect(store.guests()).toEqual([]);
    expect(eventConfig.configuration()).toBeNull();
    expect(navigateSpy).toHaveBeenCalledWith('/connexion');
  });

  it('M31 & M32: resets EventConfigService and WeddingStore on reset() and enterDemo()', async () => {
    const firstLoad = eventConfig.load();
    httpMock.expectOne('/api/event-config').flush(sampleConfig());
    await firstLoad;
    expect(eventConfig.configuration()?.weddingDate).toBe('2027-07-16');

    eventConfig.reset();
    expect(eventConfig.configuration()).toBeNull();

    const secondLoad = eventConfig.load();
    httpMock.expectOne('/api/event-config').flush({ ...sampleConfig(), weddingPlace: 'Nouveau lieu' });
    await secondLoad;
    expect(eventConfig.configuration()?.weddingPlace).toBe('Nouveau lieu');

    store.addGuest({ ...emptyGuest(), id: 'stale', firstName: 'Stale' });
    await auth.enterDemo();
    expect(store.guests()).toEqual([]);
    expect(eventConfig.configuration()).toBeNull();
    expect(auth.isDemo()).toBe(true);
    expect(auth.authenticated()).toBe(true);
  });

  it('M33: logout() completes cleanup and resolves even when HTTP logout fails', async () => {
    await auth.enterDemo();
    store.addGuest({ ...emptyGuest(), id: 'g1', firstName: 'Camille' });
    expect(auth.authenticated()).toBe(true);

    // Turn off demo just before calling logout so the HTTP POST hits HttpTestingController and fails
    demo.deactivate();
    const logoutPromise = auth.logout();
    httpMock.expectOne('/api/auth/logout').flush({}, { status: 500, statusText: 'Server Error' });
    await expect(logoutPromise).resolves.toBeUndefined();

    expect(auth.authenticated()).toBe(false);
    expect(store.guests()).toEqual([]);
    expect(demo.active()).toBe(false);
  });

  it('M34: firstAllowedRoute routes a guests-only user to /invites and handles organizer/empty permissions', () => {
    expect(firstAllowedRoute({
      can: section => section === 'guests',
      isOrganizer: signal(false),
    })).toBe('/invites');

    expect(firstAllowedRoute({
      can: () => false,
      isOrganizer: signal(true),
    })).toBe('/administration');

    expect(firstAllowedRoute({
      can: () => false,
      isOrganizer: signal(false),
    })).toBe('/aucun-acces');
  });

  it('Mineur #19: fmtDate and fmtShortDate keep YYYY-MM-DD calendar day exact without UTC shift', () => {
    expect(fmtDate('2027-07-16')).toContain('16');
    expect(fmtDate('2027-07-16')).toContain('2027');
    expect(fmtShortDate('2027-07-16')).toContain('16');
    expect(fmtDate('')).toBe('');
    expect(fmtShortDate('')).toBe('');
  });
});
