import { Vendor, VendorStatus } from '../../data/types';

/** A vendor is final (chosen) once booked; the other statuses are still candidates or set aside. */
const FINAL_STATUSES: readonly VendorStatus[] = ['reserve', 'acompte-paye', 'solde-paye'];

export type VendorStep = 'contract' | 'deposit' | 'balance';

export interface VendorMoney {
  /** Final price, or the estimate while no final price is known. */
  price: number;
  estimated: boolean;
  paid: number;
  remaining: number;
}

export interface VendorDeadline {
  vendor: Vendor;
  kind: 'meeting' | 'balance';
  /** "YYYY-MM-DD" for a balance, "YYYY-MM-DDTHH:mm" for a meeting. */
  at: string;
  overdue: boolean;
  amount: number;
}

export const isFinal = (vendor: Vendor): boolean => FINAL_STATUSES.includes(vendor.status);

export const stepDone = (vendor: Vendor, step: VendorStep): boolean => {
  if (step === 'contract') return vendor.contractSigned;
  if (step === 'balance') return vendor.status === 'solde-paye';
  return vendor.depositPaid || vendor.status === 'acompte-paye' || vendor.status === 'solde-paye';
};

/** Ticks or unticks one step, keeping the status and the deposit flag consistent. */
export const toggleStep = (vendor: Vendor, step: VendorStep): Vendor => {
  if (step === 'contract') return { ...vendor, contractSigned: !vendor.contractSigned };
  if (step === 'balance') {
    return stepDone(vendor, 'balance')
      ? { ...vendor, status: vendor.depositPaid ? 'acompte-paye' : 'reserve' }
      : { ...vendor, status: 'solde-paye' };
  }
  return stepDone(vendor, 'deposit')
    ? { ...vendor, depositPaid: false, status: 'reserve' }
    : { ...vendor, depositPaid: true, status: 'acompte-paye' };
};

export const vendorMoney = (vendor: Vendor): VendorMoney => {
  const price = vendor.priceFinal || vendor.priceEstimate || 0;
  const paid = stepDone(vendor, 'balance') ? price : stepDone(vendor, 'deposit') ? Math.min(vendor.depositAmount || 0, price) : 0;
  return { price, estimated: !vendor.priceFinal && Boolean(vendor.priceEstimate), paid, remaining: Math.max(price - paid, 0) };
};

/** Local wall-clock "YYYY-MM-DDTHH:mm", the format of datetime-local inputs. */
export const localNow = (now = new Date()): string => {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}T${pad(now.getHours())}:${pad(now.getMinutes())}`;
};

/** Upcoming meetings and unpaid balances of the final vendors, overdue balances included, soonest first. */
export const vendorDeadlines = (vendors: Vendor[], now: string): VendorDeadline[] => {
  const today = now.slice(0, 10);
  return vendors.filter(isFinal).flatMap(vendor => {
    const items: VendorDeadline[] = [];
    if (vendor.meetingDate && vendor.meetingDate >= now.slice(0, vendor.meetingDate.length)) {
      items.push({ vendor, kind: 'meeting', at: vendor.meetingDate, overdue: false, amount: 0 });
    }
    const { remaining } = vendorMoney(vendor);
    if (vendor.balanceDueDate && !stepDone(vendor, 'balance')) {
      items.push({ vendor, kind: 'balance', at: vendor.balanceDueDate, overdue: vendor.balanceDueDate < today, amount: remaining });
    }
    return items;
  }).sort((a, b) => a.at.localeCompare(b.at));
};
