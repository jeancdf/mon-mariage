import { TestBed } from '@angular/core/testing';
import { BudgetComponent } from './budget.component';
import { BudgetApiService } from '../../data/budget-api.service';
import { WeddingStore } from '../../data/store';
import { AuthService } from '../../auth/auth.service';
import { ToastService } from '../../shared/toast.service';

const item = (id: string, amount: number) => ({ id, label: id, amount, date: '' });

describe('Budget page', () => {
  it('shows the biggest postes first, and the biggest expenses first inside each poste', () => {
    TestBed.configureTestingModule({ providers: [
      { provide: BudgetApiService, useValue: {} },
      { provide: AuthService, useValue: { can: () => true } },
      { provide: ToastService, useValue: { success: vi.fn(), error: vi.fn() } },
    ] });
    TestBed.inject(WeddingStore).replaceBudget({ categories: [
      { id: 'deco', name: 'Déco', estimated: 500, items: [item('fleurs', 300)] },
      { id: 'traiteur', name: 'Traiteur', estimated: 6000, items: [item('acompte', 1500), item('solde', 4000)] },
      { id: 'robe', name: 'Robe', estimated: 2000, items: [] },
      { id: 'musique', name: 'Musique', estimated: 800, items: [] },
    ] });
    const component = TestBed.runInInjectionContext(() => new BudgetComponent());

    expect(component.groups().map(group => group.category.id)).toEqual(['traiteur', 'deco', 'robe', 'musique']);
    expect(component.groups()[0].items.map(entry => entry.item.id)).toEqual(['solde', 'acompte']);
  });
});
