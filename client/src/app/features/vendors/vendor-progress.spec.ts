import { Vendor } from '../../data/types';
import { emptyVendor } from '../../data/vendor-categories';
import { isFinal, localNow, stepDone, toggleStep, vendorDeadlines, vendorMoney } from './vendor-progress';

const vendor = (overrides: Partial<Vendor>): Vendor => ({ ...emptyVendor('traiteur'), id: 'v', name: 'Traiteur', ...overrides });

describe('final vendor progress', () => {
  it('treats booked vendors as final and the others as candidates', () => {
    expect(['reserve', 'acompte-paye', 'solde-paye'].map(status => isFinal(vendor({ status } as Partial<Vendor>)))).toEqual([true, true, true]);
    expect(['a-contacter', 'devis-recu', 'ecarte'].map(status => isFinal(vendor({ status } as Partial<Vendor>)))).toEqual([false, false, false]);
  });

  it('ticks the steps in any order and keeps the status consistent', () => {
    let booked = vendor({ status: 'reserve' });
    booked = toggleStep(booked, 'contract');
    expect(booked.contractSigned).toBe(true);

    booked = toggleStep(booked, 'deposit');
    expect(booked).toMatchObject({ depositPaid: true, status: 'acompte-paye' });

    booked = toggleStep(booked, 'balance');
    expect(booked.status).toBe('solde-paye');
    expect(stepDone(booked, 'deposit')).toBe(true);

    booked = toggleStep(booked, 'balance');
    expect(booked.status).toBe('acompte-paye');
    booked = toggleStep(booked, 'deposit');
    expect(booked).toMatchObject({ depositPaid: false, status: 'reserve' });
  });

  it('counts a status of deposit paid as a paid deposit, even without the flag', () => {
    expect(stepDone(vendor({ status: 'acompte-paye', depositPaid: false }), 'deposit')).toBe(true);
    expect(stepDone(vendor({ status: 'reserve', depositPaid: true }), 'deposit')).toBe(true);
    expect(stepDone(vendor({ status: 'reserve' }), 'deposit')).toBe(false);
  });

  it('works out what is paid and what is left', () => {
    expect(vendorMoney(vendor({ status: 'reserve', priceFinal: 3000, depositAmount: 900 })))
      .toEqual({ price: 3000, estimated: false, paid: 0, remaining: 3000 });
    expect(vendorMoney(vendor({ status: 'acompte-paye', priceFinal: 3000, depositAmount: 900 })))
      .toEqual({ price: 3000, estimated: false, paid: 900, remaining: 2100 });
    expect(vendorMoney(vendor({ status: 'solde-paye', priceFinal: 3000, depositAmount: 900 })))
      .toEqual({ price: 3000, estimated: false, paid: 3000, remaining: 0 });
    expect(vendorMoney(vendor({ status: 'reserve', priceEstimate: 1200 })))
      .toEqual({ price: 1200, estimated: true, paid: 0, remaining: 1200 });
  });

  it('lists upcoming meetings and unpaid balances of final vendors only, soonest first', () => {
    const now = '2027-03-10T09:00';
    const deadlines = vendorDeadlines([
      vendor({ id: 'late', status: 'acompte-paye', priceFinal: 1000, depositAmount: 300, balanceDueDate: '2027-03-01' }),
      vendor({ id: 'soon', status: 'reserve', meetingDate: '2027-03-12T14:30', balanceDueDate: '2027-06-01', priceFinal: 500 }),
      vendor({ id: 'past-meeting', status: 'reserve', meetingDate: '2027-03-09T10:00' }),
      vendor({ id: 'paid', status: 'solde-paye', balanceDueDate: '2027-04-01' }),
      vendor({ id: 'candidate', status: 'devis-recu', meetingDate: '2027-03-11T10:00' }),
    ], now);
    expect(deadlines.map(item => `${item.vendor.id}:${item.kind}`)).toEqual(['late:balance', 'soon:meeting', 'soon:balance']);
    expect(deadlines[0]).toMatchObject({ overdue: true, amount: 700 });
    expect(deadlines[2]).toMatchObject({ overdue: false, amount: 500 });
  });

  it('formats the local time like a datetime-local input', () => {
    expect(localNow(new Date(2027, 3, 3, 8, 5))).toBe('2027-04-03T08:05');
  });
});
