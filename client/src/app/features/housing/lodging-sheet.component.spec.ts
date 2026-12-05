import { TestBed } from '@angular/core/testing';
import { LodgingSheetComponent } from './lodging-sheet.component';
import { HousingApiService } from '../../data/housing-api.service';
import { AuthService } from '../../auth/auth.service';
import { ToastService } from '../../shared/toast.service';
import { House } from '../../data/types';

describe('Lodging sheet', () => {
  const rented: House = { id: 'mas', name: 'Mas', status: 'booked', price: 1900, landlord: 'Mme Faure', payments: [], rooms: [] };
  let updateHouse: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    updateHouse = vi.fn().mockResolvedValue([{ ...rented, status: 'owned' }]);
    TestBed.configureTestingModule({ providers: [
      { provide: HousingApiService, useValue: { updateHouse } },
      { provide: AuthService, useValue: { can: () => true } },
      { provide: ToastService, useValue: { success: vi.fn(), error: vi.fn() } },
    ] });
  });

  const render = async (house: House) => {
    const fixture = TestBed.createComponent(LodgingSheetComponent);
    fixture.componentRef.setInput('house', house);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    return fixture;
  };

  it('shows price and payments for a rented logement', async () => {
    const text = (await render(rented)).nativeElement.textContent;
    expect(text).toContain('Prix et paiements');
    expect(text).toContain('Loueur');
    expect(text).not.toContain('Frais éventuels');
  });

  it('shows no price to pay for an owned logement and saves the new type', async () => {
    const fixture = await render(rented);
    const owned = [...fixture.nativeElement.querySelectorAll('[role="radio"]')].find((button: HTMLElement) => button.textContent?.trim() === 'À nous') as HTMLButtonElement;
    owned.click();
    fixture.detectChanges();
    const text = fixture.nativeElement.textContent;
    expect(text).toContain('rien à payer');
    expect(text).toContain('Frais éventuels');
    expect(text).toContain('Contact (clés)');
    expect(text).not.toContain('Prix et paiements');

    await fixture.componentInstance.save();
    expect(updateHouse).toHaveBeenCalledWith('mas', expect.objectContaining({ status: 'owned' }));
  });
});
