// Same rules as client/src/app/features/budget/budget-split.ts, for the MCP tools.
import type { GuestCategory, Rsvp } from '../planner/planner-state.entity';
import { BUDGET_PAYERS, BudgetPayer, BudgetPayment } from './budget-sharing.service';

export type PayerAmounts = Record<BudgetPayer, number>;

export const PAYER_LABELS: Record<BudgetPayer, string> = {
  couple: 'Les mariés',
  'famille-moi': 'Famille du marié',
  'famille-elle': 'Famille de la mariée',
};

interface CountedGuest {
  category: GuestCategory;
  rsvp: Rsvp;
  hasPlusOne: boolean;
  plusOneRsvp?: Rsvp;
  // Kids are stored as JSON and may carry their own answer.
  kids: { rsvp?: Rsvp }[];
  invitedReligious?: boolean;
}

const zero = (): PayerAmounts => ({ couple: 0, 'famille-moi': 0, 'famille-elle': 0 });

/** People invited to the religious wedding and not declined; friends, witnesses and children count half for each family. */
export function headcount(guests: CountedGuest[]) {
  const byCategory: Record<GuestCategory, number> = { maries: 0, 'famille-moi': 0, 'famille-elle': 0, amis: 0, 'amis-moi': 0, 'amis-elle': 0, temoins: 0, 'temoins-moi': 0, 'temoins-elle': 0, enfants: 0 };
  for (const guest of guests) {
    if (guest.rsvp === 'declined' || guest.invitedReligious === false) continue;
    const plusOne = guest.hasPlusOne && guest.plusOneRsvp !== 'declined' ? 1 : 0;
    const kids = (guest.kids ?? []).filter(kid => kid.rsvp !== 'declined').length;
    byCategory[guest.category] = (byCategory[guest.category] ?? 0) + 1 + plusOne + kids;
  }
  const shared = byCategory.maries + byCategory.amis + byCategory['amis-moi'] + byCategory['amis-elle'] + byCategory.temoins + byCategory['temoins-moi'] + byCategory['temoins-elle'] + byCategory.enfants;
  const groom = byCategory['famille-moi'] + shared / 2;
  const bride = byCategory['famille-elle'] + shared / 2;
  return { byCategory, groom, bride, total: groom + bride };
}

export function shareRatios(coupleShare: number, count: { groom: number; bride: number }): PayerAmounts {
  const couple = Math.min(Math.max(coupleShare, 0), 100) / 100;
  const families = count.groom + count.bride;
  const groomPart = families > 0 ? count.groom / families : 0.5;
  return { couple, 'famille-moi': (1 - couple) * groomPart, 'famille-elle': (1 - couple) * (1 - groomPart) };
}

export function paidByItem(payments: BudgetPayment[]): Map<string, number> {
  const paid = new Map<string, number>();
  for (const payment of payments) {
    if (payment.kind !== 'expense' || !payment.itemId) continue;
    paid.set(payment.itemId, (paid.get(payment.itemId) ?? 0) + payment.amount);
  }
  return paid;
}

export function expensesPaid(payments: BudgetPayment[]): number {
  return payments.reduce((sum, payment) => sum + (payment.kind === 'expense' ? payment.amount : 0), 0);
}

/** What each party has really put in: its vendor payments, plus or minus reimbursements. */
export function contributions(payments: BudgetPayment[]): PayerAmounts {
  const result = zero();
  for (const payment of payments) {
    result[payment.payer] += payment.amount;
    if (payment.kind === 'reimbursement' && payment.recipient) result[payment.recipient] -= payment.amount;
  }
  return result;
}

/** Reimbursements that bring everyone back to their share of what has been paid so far. */
export function settle(payments: BudgetPayment[], ratios: PayerAmounts): { from: BudgetPayer; to: BudgetPayer; amount: number }[] {
  const paid = expensesPaid(payments);
  const contributed = contributions(payments);
  const balances = BUDGET_PAYERS.map(payer => ({ payer, balance: contributed[payer] - paid * ratios[payer] }));
  const creditors = balances.filter(entry => entry.balance > 0.5).sort((a, b) => b.balance - a.balance);
  const debtors = balances.filter(entry => entry.balance < -0.5).sort((a, b) => a.balance - b.balance);
  const transfers: { from: BudgetPayer; to: BudgetPayer; amount: number }[] = [];
  for (const debtor of debtors) {
    for (const creditor of creditors) {
      if (debtor.balance > -0.5) break;
      if (creditor.balance < 0.5) continue;
      const amount = Math.min(-debtor.balance, creditor.balance);
      transfers.push({ from: debtor.payer, to: creditor.payer, amount: Math.round(amount) });
      debtor.balance += amount;
      creditor.balance -= amount;
    }
  }
  return transfers.filter(transfer => transfer.amount > 0);
}
