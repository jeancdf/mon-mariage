import { TestBed } from '@angular/core/testing';
import { VendorsComponent } from './vendors.component';
import { Vendor } from '../../data/types';
import { emptyVendor } from '../../data/vendor-categories';
import { VendorsApiService } from '../../data/vendors-api.service';
import { WeddingStore } from '../../data/store';
import { AuthService } from '../../auth/auth.service';
import { ToastService } from '../../shared/toast.service';

const vendor = (id: string, overrides: Partial<Vendor>): Vendor => ({ ...emptyVendor('traiteur'), id, name: id, ...overrides });

describe('Vendors page', () => {
  const vendors: Vendor[] = [
    vendor('Traiteur retenu', { status: 'acompte-paye', priceFinal: 1000, depositAmount: 300 }),
    vendor('Traiteur non retenu', { status: 'devis-recu' }),
    vendor('Photographe A', { category: 'photographe', status: 'devis-recu' }),
    vendor('Photographe écarté', { category: 'photographe', status: 'ecarte' }),
    vendor('DJ écarté', { category: 'dj', status: 'ecarte' }),
    vendor('Fleuriste', { category: 'fleuriste', status: 'solde-paye', priceFinal: 500 }),
  ];
  let component: VendorsComponent;
  let store: WeddingStore;
  let updateVendor: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    updateVendor = vi.fn(async (changed: Vendor) => store.vendors().map(item => item.id === changed.id ? changed : item));
    TestBed.configureTestingModule({ providers: [
      { provide: VendorsApiService, useValue: { updateVendor } },
      { provide: AuthService, useValue: { can: () => true } },
      { provide: ToastService, useValue: { success: vi.fn(), error: vi.fn() } },
    ] });
    store = TestBed.inject(WeddingStore);
    store.replaceVendors(structuredClone(vendors));
    component = TestBed.runInInjectionContext(() => new VendorsComponent());
  });

  it('shows the final vendors first, then what is left to choose, and folds away the rest', () => {
    expect(component.finalVendors().map(item => item.id)).toEqual(['Traiteur retenu', 'Fleuriste']);
    expect(component.pendingGroups().map(group => [group.category.key, group.vendors.map(item => item.id)]))
      .toEqual([['photographe', ['Photographe A']]]);
    expect(component.emptyCategories().map(category => category.key)).toContain('dj');
    expect(component.emptyCategories().map(category => category.key)).not.toContain('photographe');
    expect(component.setAside().map(item => item.id)).toEqual(['Traiteur non retenu', 'Photographe écarté', 'DJ écarté']);
    expect(component.summary()).toEqual({ chosen: 2, committed: 1500, paid: 800, remaining: 700 });
  });

  it('retains a quote and ticks a step, sending quick updates one after the other', async () => {
    const photographer = store.vendors().find(item => item.id === 'Photographe A')!;
    const caterer = store.vendors().find(item => item.id === 'Traiteur retenu')!;
    const first = component.retain(photographer);
    const second = component.toggle(caterer, 'balance');
    expect(component.isSaving('Photographe A')).toBe(true);
    await Promise.all([first, second]);

    expect(updateVendor).toHaveBeenCalledTimes(2);
    expect(store.vendors().find(item => item.id === 'Photographe A')?.status).toBe('reserve');
    expect(store.vendors().find(item => item.id === 'Traiteur retenu')?.status).toBe('solde-paye');
    expect(component.pendingGroups()).toEqual([]);
    expect(component.savingIds()).toEqual([]);
  });

  it('opens a vendor in the drawer, follows its quick updates and closes', async () => {
    const caterer = store.vendors().find(item => item.id === 'Traiteur retenu')!;
    component.openDrawer(caterer, 'inclus');
    expect(component.drawerVendor()?.id).toBe('Traiteur retenu');
    expect(component.drawerTab()).toBe('inclus');

    await component.toggle(caterer, 'balance');
    expect(component.drawerVendor()?.status).toBe('solde-paye');

    component.closeDrawer();
    expect(component.drawerVendor()).toBeNull();
  });

  it('lists what is included, skipping empty details', () => {
    const caterer = vendor('Traiteur', { details: { cocktailIncluded: true, brunchIncluded: false, cuisineStyle: 'Provençale', pricePerGuest: 1200, minGuests: 0 } });
    expect(component.inclusions(caterer)).toEqual({
      included: ['Cocktail inclus'],
      facts: [
        { label: 'Style de cuisine', value: 'Provençale' },
        { label: 'Prix par invité (€)', value: (1200).toLocaleString('fr-FR') },
      ],
    });
  });

  it('opens the editor side panel on a section and closes it when leaving the editor', () => {
    component.startEditing(store.vendors()[0]);
    component.openEditorPanel('contact');
    expect(component.editorPanelOpen()).toBe(true);
    expect(component.drawerTab()).toBe('contact');

    component.closeDrawer();
    expect(component.editorPanelOpen()).toBe(false);

    component.openEditorPanel('inclus');
    component.cancelEdit();
    expect(component.editorPanelOpen()).toBe(false);
  });

  it('sums up each editor panel in one line', () => {
    const caterer = vendor('Traiteur', {
      contactName: 'Sébastien', phone: '0102', notes: 'Dégustation ok', contractUrl: 'https://contrat',
      details: { cocktailIncluded: true, cuisineStyle: 'Provençale', pricePerGuest: 95 },
    });
    expect(component.editorPanelHint(caterer, 'contact')).toBe('Sébastien · 0102');
    expect(component.editorPanelHint(caterer, 'inclus')).toBe('1 inclus · 2 détails');
    expect(component.editorPanelHint(caterer, 'suivi')).toBe('Contrat lié · Dégustation ok');
    expect(component.editorPanelHint(vendor('Vide', {}), 'contact')).toBe('À renseigner');
    expect(component.editorPanelHint(vendor('Vide', {}), 'suivi')).toBe('Lien du contrat, notes');
  });

  it('labels meetings by day and time', () => {
    expect(component.dayTimeLabel('2027-04-24T14:30')).toBe('samedi 24 avril à 14 h 30');
    expect(component.dayTimeLabel('2027-04-24')).toBe('samedi 24 avril');
  });
});
