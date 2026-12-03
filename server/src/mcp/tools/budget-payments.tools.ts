import { z } from 'zod';
import type { BudgetCategory, BudgetItem } from '../../planner/planner-state.entity';
import { BUDGET_PAYERS, BudgetPayer, BudgetPayment } from '../../budget/budget-sharing.service';
import { PAYER_LABELS, contributions, expensesPaid, headcount, paidByItem, settle, shareRatios } from '../../budget/budget-split';
import type { McpToolDefinition, McpToolDeps } from './tool.types';
import { McpToolError, newIdsAfter, zDate, zEuros, zId } from './tool-helpers';

const round = (value: number): number => Math.round(value * 100) / 100;

const zPayer = z.enum(BUDGET_PAYERS)
  .describe("couple = les mariés, famille-moi = famille du marié, famille-elle = famille de la mariée");
const zPositiveEuros = zEuros.refine(value => value > 0, 'le montant doit être supérieur à zéro');

type ItemStatus = 'solde' | 'acompte_verse' | 'a_payer';

export const budgetPaymentsTools = (deps: McpToolDeps): McpToolDefinition[] => {
  const today = (): string => new Intl.DateTimeFormat('en-CA', {
    timeZone: deps.eventConfig.getTimeZone(), year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date());

  const load = async () => {
    const [budget, sharing] = await Promise.all([deps.budget.find(), deps.budgetSharing.find()]);
    return { categories: budget.categories, sharing };
  };

  const itemRow = (item: BudgetItem, category: BudgetCategory, paid: number) => {
    const remaining = round(Math.max(item.amount - paid, 0));
    const status: ItemStatus = remaining === 0 && item.amount > 0 ? 'solde' : paid > 0 ? 'acompte_verse' : 'a_payer';
    return {
      item_id: item.id, label: item.label, category_id: category.id, category: category.name,
      amount: item.amount, paid: round(paid), remaining, status, due_date: item.date || null,
    };
  };

  const findItem = (categories: BudgetCategory[], itemId: string) => {
    for (const category of categories) {
      const item = category.items.find(candidate => candidate.id === itemId);
      if (item) return { item, category };
    }
    throw new McpToolError('Dépense introuvable.');
  };

  const paymentView = (payment: BudgetPayment, categories: BudgetCategory[]) => {
    const found = payment.itemId ? categories.flatMap(category => category.items.map(item => ({ item, category })))
      .find(entry => entry.item.id === payment.itemId) : undefined;
    return {
      payment_id: payment.id,
      kind: payment.kind,
      payer: payment.payer,
      payer_label: PAYER_LABELS[payment.payer],
      recipient: payment.recipient,
      item_id: payment.itemId,
      item_label: found?.item.label ?? null,
      category: found?.category.name ?? null,
      amount: payment.amount,
      date: payment.date || null,
    };
  };

  const createdPayment = (before: BudgetPayment[], after: BudgetPayment[]): BudgetPayment => {
    const ids = new Set(newIdsAfter(before, after));
    const payment = after.find(candidate => ids.has(candidate.id));
    if (!payment) throw new McpToolError('Le paiement créé est introuvable.');
    return payment;
  };

  return [
    {
      name: 'budget_payments_get',
      title: 'Paiements du budget',
      description: "Pour chaque dépense du budget : montant, déjà payé, reste et statut (solde, acompte_verse, a_payer), plus la liste des paiements (qui a payé quoi, et les remboursements entre parties). Filtrable par item_id, payer ou unpaid_only.",
      toolset: 'budget',
      mode: 'R',
      access: [{ section: 'budget', level: 'view' }],
      idempotent: true,
      input: z.object({ item_id: zId.optional(), payer: zPayer.optional(), unpaid_only: z.boolean().default(false) }).strict(),
      handler: async args => {
        const { categories, sharing } = await load();
        if (args.item_id) findItem(categories, args.item_id);
        const paid = paidByItem(sharing.payments);
        const items = categories
          .flatMap(category => category.items.map(item => itemRow(item, category, paid.get(item.id) ?? 0)))
          .filter(row => (!args.item_id || row.item_id === args.item_id) && (!args.unpaid_only || row.remaining > 0));
        const payments = sharing.payments
          .filter(payment => (!args.item_id || payment.itemId === args.item_id)
            && (!args.payer || payment.payer === args.payer || payment.recipient === args.payer))
          .map(payment => paymentView(payment, categories));
        return {
          items,
          payments,
          totals: {
            amount: round(items.reduce((sum, row) => sum + row.amount, 0)),
            paid: round(items.reduce((sum, row) => sum + row.paid, 0)),
            remaining: round(items.reduce((sum, row) => sum + row.remaining, 0)),
          },
        };
      },
    },
    {
      name: 'budget_add_payment',
      title: 'Enregistrer un paiement',
      description: "Enregistre qu'une partie a payé une dépense du budget. Sans `amount`, la dépense est soldée (le reste entier est payé) ; avec `amount`, c'est un paiement partiel (acompte), qui ne peut pas dépasser le reste. date au format AAAA-MM-JJ, aujourd'hui par défaut. Voir budget_payments_get pour les item_id et les restes.",
      toolset: 'budget',
      mode: 'W',
      access: [{ section: 'budget', level: 'edit' }],
      idempotencyKey: true,
      input: z.object({ item_id: zId, payer: zPayer, amount: zPositiveEuros.optional(), date: zDate.optional() }).strict(),
      handler: async (args, ctx) => {
        const { categories, sharing } = await load();
        const { item, category } = findItem(categories, args.item_id);
        const alreadyPaid = paidByItem(sharing.payments).get(item.id) ?? 0;
        const remaining = round(Math.max(item.amount - alreadyPaid, 0));
        if (remaining === 0) throw new McpToolError(`La dépense « ${item.label} » est déjà soldée.`);
        const amount = args.amount ?? remaining;
        if (amount > remaining) throw new McpToolError(`Le montant dépasse le reste à payer de « ${item.label} » (${remaining} €).`);
        const after = await deps.budgetSharing.createPayment({
          kind: 'expense', payer: args.payer, recipient: null, itemId: item.id, amount, date: args.date ?? today(),
        });
        const payment = createdPayment(sharing.payments, after.payments);
        const row = itemRow(item, category, alreadyPaid + amount);
        ctx.audit.entityIds.push(payment.id, item.id);
        ctx.audit.after = payment;
        return {
          payment: paymentView(payment, categories),
          item: row,
          effects: [row.status === 'solde'
            ? `« ${item.label} » est soldée.`
            : `Acompte enregistré sur « ${item.label} », reste ${row.remaining} €.`],
        };
      },
    },
    {
      name: 'budget_add_reimbursement',
      title: 'Enregistrer un remboursement entre parties',
      description: "Enregistre de l'argent versé directement d'une partie à une autre (mariés, famille du marié, famille de la mariée) pour rééquilibrer les parts. budget_sharing_get indique les virements suggérés.",
      toolset: 'budget',
      mode: 'W',
      access: [{ section: 'budget', level: 'edit' }],
      idempotencyKey: true,
      input: z.object({ payer: zPayer, recipient: zPayer, amount: zPositiveEuros, date: zDate.optional() }).strict(),
      handler: async (args, ctx) => {
        if (args.payer === args.recipient) throw new McpToolError('Le remboursement doit aller à une autre partie.');
        const { categories, sharing } = await load();
        const after = await deps.budgetSharing.createPayment({
          kind: 'reimbursement', payer: args.payer, recipient: args.recipient, itemId: null, amount: args.amount, date: args.date ?? today(),
        });
        const payment = createdPayment(sharing.payments, after.payments);
        ctx.audit.entityIds.push(payment.id);
        ctx.audit.after = payment;
        return { payment: paymentView(payment, categories), effects: [] };
      },
    },
    {
      name: 'budget_delete_payment',
      title: 'Supprimer un paiement',
      description: 'Supprime définitivement un paiement ou un remboursement. La dépense concernée redevient à payer pour ce montant. Confirmation en deux étapes.',
      toolset: 'budget',
      mode: 'D',
      access: [{ section: 'budget', level: 'edit' }],
      input: z.object({ payment_id: zId }).strict(),
      preview: async args => {
        const { categories, sharing } = await load();
        const payment = sharing.payments.find(candidate => candidate.id === args.payment_id);
        if (!payment) throw new McpToolError('Paiement introuvable.');
        const view = paymentView(payment, categories);
        return {
          summary: payment.kind === 'expense'
            ? `Supprimer le paiement de ${payment.amount} € par ${view.payer_label} sur « ${view.item_label ?? 'dépense supprimée'} ».`
            : `Supprimer le remboursement de ${payment.amount} € de ${view.payer_label} à ${PAYER_LABELS[payment.recipient as BudgetPayer]}.`,
          impact: view,
        };
      },
      handler: async (args, ctx) => {
        const { categories, sharing } = await load();
        const payment = sharing.payments.find(candidate => candidate.id === args.payment_id);
        if (!payment) throw new McpToolError('Paiement introuvable.');
        await deps.budgetSharing.deletePayment(payment.id);
        ctx.audit.entityIds.push(payment.id);
        ctx.audit.before = payment;
        return { deleted: payment.id, payment: paymentView(payment, categories), effects: [] };
      },
    },
    {
      name: 'budget_sharing_get',
      title: 'Répartition du budget',
      description: "Qui paie quoi : budget cible, part des mariés (en % du total), invités comptés par famille (amis, témoins et enfants pour moitié chacune, invités ayant décliné exclus), et pour chaque partie ce qu'elle doit, ce qu'elle a payé et son reste. Donne aussi les virements qui équilibrent ce qui a déjà été payé.",
      toolset: 'budget',
      mode: 'R',
      access: [{ section: 'budget', level: 'view' }],
      idempotent: true,
      input: z.object({}).strict(),
      handler: async () => {
        const [{ categories, sharing }, guests] = await Promise.all([load(), deps.guests.findAll()]);
        const count = headcount(guests);
        const ratios = shareRatios(sharing.coupleShare, count);
        const total = round(categories.reduce((sum, category) => sum + category.items.reduce((itemSum, item) => itemSum + item.amount, 0), 0));
        const estimated = round(categories.reduce((sum, category) => sum + category.estimated, 0));
        const contributed = contributions(sharing.payments);
        return {
          target_budget: sharing.targetBudget || null,
          estimated,
          total_expenses: total,
          paid: round(expensesPaid(sharing.payments)),
          couple_share_percent: sharing.coupleShare,
          guests: { by_category: count.byCategory, groom_family: count.groom, bride_family: count.bride },
          parties: BUDGET_PAYERS.map(payer => ({
            payer,
            label: PAYER_LABELS[payer],
            share_percent: round(ratios[payer] * 100),
            due: round(total * ratios[payer]),
            contributed: round(contributed[payer]),
            remaining: round(total * ratios[payer] - contributed[payer]),
          })),
          suggested_transfers: settle(sharing.payments, ratios).map(transfer => ({
            ...transfer, from_label: PAYER_LABELS[transfer.from], to_label: PAYER_LABELS[transfer.to],
          })),
        };
      },
    },
    {
      name: 'budget_update_settings',
      title: 'Régler le budget cible et la part des mariés',
      description: "Change le budget cible global (en €, 0 pour l'effacer) et/ou la part du total payée par les mariés (en %, 0 à 100). Les familles se partagent le reste au prorata de leurs invités.",
      toolset: 'budget',
      mode: 'W',
      access: [{ section: 'budget', level: 'edit' }],
      idempotent: true,
      input: z.object({
        target_budget: zEuros.optional(),
        couple_share_percent: z.number().min(0).max(100).optional(),
      }).strict(),
      handler: async (args, ctx) => {
        if (args.target_budget === undefined && args.couple_share_percent === undefined) {
          throw new McpToolError('Indiquez target_budget et/ou couple_share_percent.');
        }
        const before = await deps.budgetSharing.find();
        const after = await deps.budgetSharing.updateSettings({
          targetBudget: args.target_budget, coupleShare: args.couple_share_percent,
        });
        ctx.audit.before = { target_budget: before.targetBudget, couple_share_percent: before.coupleShare };
        ctx.audit.after = { target_budget: after.targetBudget, couple_share_percent: after.coupleShare };
        return { target_budget: after.targetBudget || null, couple_share_percent: after.coupleShare, effects: [] };
      },
    },
  ];
};
