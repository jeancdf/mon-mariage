import { BudgetPayment, Guest } from '../../data/types';
import { contributions, headcount, paidByItem, settle, shareRatios } from './budget-split';

const guest = (category: Guest['category'], extra: Partial<Guest> = {}): Guest => ({
  id: Math.random().toString(36), firstName: 'A', lastName: 'B', email: '', organizationRole: 'other',
  category, rsvp: 'confirmed', hasPlusOne: false, plusOneName: '', kids: [], dietary: '', events: [],
  transport: '', notes: '', ...extra,
});

const pay = (payment: Partial<BudgetPayment>): BudgetPayment => ({
  id: Math.random().toString(36), kind: 'expense', payer: 'couple', recipient: null, itemId: 'i1', amount: 0, date: '', ...payment,
});

describe('budget split', () => {
  it('counts plus-ones and children, skips declined people and halves shared categories', () => {
    const count = headcount([
      guest('famille-moi', { hasPlusOne: true, kids: [{ id: 'k', name: 'K', age: 4 }, { id: 'k2', name: 'L', age: 6, rsvp: 'declined' }] }),
      guest('famille-moi', { rsvp: 'declined', hasPlusOne: true }),
      guest('famille-elle'),
      guest('amis', { hasPlusOne: true }),
    ]);
    expect(count.byCategory['famille-moi']).toBe(3);
    expect(count.groom).toBe(4);
    expect(count.bride).toBe(2);
    expect(count.total).toBe(6);
  });

  it('leaves out households invited only to the civil wedding', () => {
    const count = headcount([guest('famille-moi'), guest('famille-moi', { invitedReligious: false, invitedCivil: true })]);
    expect(count.total).toBe(1);
  });

  it('gives the couple its share and splits the rest by guests', () => {
    const ratios = shareRatios(20, { groom: 30, bride: 10 });
    expect(ratios.couple).toBeCloseTo(0.2);
    expect(ratios['famille-moi']).toBeCloseTo(0.6);
    expect(ratios['famille-elle']).toBeCloseTo(0.2);
    expect(shareRatios(0, { groom: 0, bride: 0 })['famille-elle']).toBeCloseTo(0.5);
  });

  it('sums payments per item and counts reimbursements in contributions', () => {
    const payments = [
      pay({ payer: 'famille-moi', amount: 1000 }),
      pay({ payer: 'famille-elle', amount: 500 }),
      pay({ kind: 'reimbursement', payer: 'famille-elle', recipient: 'famille-moi', itemId: null, amount: 200 }),
    ];
    expect(paidByItem(payments).get('i1')).toBe(1500);
    const result = contributions(payments);
    expect(result['famille-moi']).toBe(800);
    expect(result['famille-elle']).toBe(700);
  });

  it('suggests the reimbursements that balance what has been paid', () => {
    const ratios = shareRatios(0, { groom: 1, bride: 1 });
    expect(settle([pay({ payer: 'famille-moi', amount: 1000 })], ratios))
      .toEqual([{ from: 'famille-elle', to: 'famille-moi', amount: 500 }]);
    expect(settle([
      pay({ payer: 'famille-moi', amount: 1000 }),
      pay({ kind: 'reimbursement', payer: 'famille-elle', recipient: 'famille-moi', itemId: null, amount: 500 }),
    ], ratios)).toEqual([]);
  });
});
