import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { AuthService } from '../../auth/auth.service';
import { DashboardApiService, DashboardSummary } from '../../data/dashboard-api.service';
import { EventConfigService, EventConfiguration } from '../../data/event-config.service';
import { ToastService } from '../../shared/toast.service';
import { DashboardComponent } from './dashboard.component';

const summaryFixture = (overrides: Partial<DashboardSummary> = {}): DashboardSummary => ({
  guests: { total: 10, confirmed: 6, pending: 2, declined: 2 },
  housing: { occupiedBeds: 4, totalBeds: 6 },
  seating: { seated: 5, totalSeats: 10 },
  budget: {
    totalEstimated: 1000,
    totalSpent: 500,
    categories: [{ id: 'c1', name: 'Traiteur', estimated: 0, spent: 250 }],
  },
  todos: { total: 4, done: 2 },
  vendors: { count: 2, reserved: 1, totalCommitted: 500 },
  daysRemaining: 10,
  finalWeeks: { currentlyPresent: 0, todayMeals: { breakfast: 0, lunch: 0, dinner: 0 }, unfinished: 0, unassigned: 0, overdue: 0, completion: 100 },
  ...overrides,
});

describe('DashboardComponent', () => {
  let loadSummary: ReturnType<typeof vi.fn>;
  let configSignal: ReturnType<typeof signal<EventConfiguration | null>>;
  let dateLabel: ReturnType<typeof vi.fn>;
  let toast: { error: ReturnType<typeof vi.fn>; success: ReturnType<typeof vi.fn> };

  beforeEach(() => {
    loadSummary = vi.fn().mockResolvedValue(summaryFixture());
    configSignal = signal<EventConfiguration | null>({
      weddingDate: '2027-07-16',
      weddingPlace: 'Château',
      preparationStart: '2027-07-14',
      dailyStart: '09:00',
      timeZone: 'Europe/Paris',
      coupleNames: ['A', 'B'],
    });
    dateLabel = vi.fn(() => '16 juillet 2027');
    toast = { error: vi.fn(), success: vi.fn() };

    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        { provide: DashboardApiService, useValue: { loadSummary } },
        { provide: EventConfigService, useValue: { configuration: configSignal, dateLabel, load: async () => configSignal() } },
        { provide: AuthService, useValue: { can: () => true } },
        { provide: ToastService, useValue: toast },
      ],
    });
  });

  it('renders an error card with a retry button when loading fails and recovers on retry', async () => {
    loadSummary.mockRejectedValueOnce(new Error('Network down'));
    const fixture = TestBed.createComponent(DashboardComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    const alert = fixture.nativeElement.querySelector('[role="alert"]');
    expect(alert).toBeTruthy();
    expect(fixture.nativeElement.querySelector('[aria-busy="true"]')).toBeNull();
    expect(fixture.componentInstance.loadError()).toBeTruthy();

    loadSummary.mockResolvedValueOnce(summaryFixture());
    const retryBtn = alert.querySelector('button') as HTMLButtonElement;
    retryBtn.click();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(fixture.componentInstance.loadError()).toBeNull();
    expect(fixture.nativeElement.querySelector('[role="alert"]')).toBeNull();
    expect(fixture.componentInstance.summary()).toBeTruthy();
  });

  it('treats zero estimated budget with positive spend as over budget at 100%', () => {
    const component = TestBed.runInInjectionContext(() => new DashboardComponent());
    expect(component.isOverBudget({ estimated: 0, spent: 250 })).toBe(true);
    expect(component.budgetCategoryPercent({ estimated: 0, spent: 250 })).toBe(100);
    expect(component.isOverBudget({ estimated: 0, spent: 0 })).toBe(false);
    expect(component.budgetCategoryPercent({ estimated: 0, spent: 0 })).toBe(0);
  });

  it('formats subtitle for zero, negative days and missing date or place without a leading comma', async () => {
    const component = TestBed.runInInjectionContext(() => new DashboardComponent());
    await Promise.resolve();

    configSignal.set({
      weddingDate: '',
      weddingPlace: '',
      preparationStart: '',
      dailyStart: '09:00',
      timeZone: 'Europe/Paris',
      coupleNames: [],
    });
    dateLabel.mockReturnValue('');

    component.summary.set(summaryFixture({ daysRemaining: 0 }));
    expect(component.subtitle()).toBe("aujourd'hui.");

    component.summary.set(summaryFixture({ daysRemaining: -3 }));
    expect(component.subtitle()).toBe('il y a 3 jours.');

    component.summary.set(summaryFixture({ daysRemaining: -1 }));
    expect(component.subtitle()).toBe('il y a 1 jour.');
  });

  it('uses seatedConfirmed when computing unseated confirmed guests in nextSteps', async () => {
    const component = TestBed.runInInjectionContext(() => new DashboardComponent());
    await Promise.resolve();

    component.summary.set(summaryFixture({
      guests: { total: 10, confirmed: 6, pending: 0, declined: 0 },
      seating: { seated: 6, seatedConfirmed: 4, totalSeats: 10 },
    }));
    expect(component.nextSteps().some(step => step.label.startsWith('2 invités confirmés sans place à table'))).toBe(true);
  });
});
