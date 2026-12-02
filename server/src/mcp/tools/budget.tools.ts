import { z } from 'zod';
import type { BudgetCategory, BudgetItem } from '../../planner/planner-state.entity';
import type { McpToolDefinition, McpToolDeps } from './tool.types';
import { McpToolError, newIdsAfter, zDate, zEuros, zId, zText } from './tool-helpers';

const round = (value: number): number => Math.round(value * 100) / 100;

const itemsTotal = (category: BudgetCategory): number => round(category.items.reduce((sum, item) => sum + item.amount, 0));

const view = (category: BudgetCategory) => {
  const spent = itemsTotal(category);
  return {
    id: category.id,
    name: category.name,
    estimated: category.estimated,
    spent,
    gap: round(category.estimated - spent),
    items: category.items.map(item => ({ id: item.id, label: item.label, amount: item.amount, date: item.date })),
  };
};

export const budgetTools = (deps: McpToolDeps): McpToolDefinition[] => {
  const categories = async (): Promise<BudgetCategory[]> => (await deps.budget.find()).categories;

  const findCategory = async (id: string): Promise<BudgetCategory> => {
    const category = (await categories()).find(candidate => candidate.id === id);
    if (!category) throw new McpToolError('Catégorie de budget introuvable.');
    return category;
  };

  const findItem = async (id: string): Promise<{ item: BudgetItem; category: BudgetCategory }> => {
    for (const category of await categories()) {
      const item = category.items.find(candidate => candidate.id === id);
      if (item) return { item, category };
    }
    throw new McpToolError('Ligne de budget introuvable.');
  };

  return [
    {
      name: 'budget_get',
      title: 'Budget',
      description: "Renvoie les catégories du budget (montant estimé, dépensé, écart = estimé - dépensé) avec leurs lignes, et les totaux. Un montant négatif est un remboursement. Filtrable par category_id.",
      toolset: 'budget',
      mode: 'R',
      access: [{ section: 'budget', level: 'view' }],
      idempotent: true,
      input: z.object({ category_id: zId.optional() }).strict(),
      handler: async args => {
        const all = await categories();
        const selected = args.category_id ? all.filter(category => category.id === args.category_id) : all;
        if (args.category_id && !selected.length) throw new McpToolError('Catégorie de budget introuvable.');
        const estimated = round(selected.reduce((sum, category) => sum + category.estimated, 0));
        const spent = round(selected.reduce((sum, category) => sum + itemsTotal(category), 0));
        return {
          categories: selected.map(view),
          totals: { estimated, spent, gap: round(estimated - spent) },
        };
      },
    },
    {
      name: 'budget_create_category',
      title: 'Créer une catégorie de budget',
      description: "Crée une catégorie de budget avec son montant estimé (≥ 0). Ensuite : budget_create_item pour y ajouter des dépenses.",
      toolset: 'budget',
      mode: 'W',
      access: [{ section: 'budget', level: 'edit' }],
      idempotencyKey: true,
      input: z.object({ name: zText(120).min(1), estimated: zEuros }).strict(),
      handler: async (args, ctx) => {
        const before = await categories();
        if (before.some(category => category.name.toLowerCase() === args.name.toLowerCase())) {
          throw new McpToolError('Une catégorie de budget porte déjà ce nom.');
        }
        const after = (await deps.budget.createCategory(args)).categories;
        const createdIds = new Set(newIdsAfter(before, after));
        const created = after.find(category => createdIds.has(category.id) && category.name === args.name)
          ?? after.find(category => createdIds.has(category.id));
        if (!created) throw new McpToolError('La catégorie créée est introuvable.');
        ctx.audit.entityIds.push(created.id);
        ctx.audit.after = view(created);
        return { category: view(created), effects: [] };
      },
    },
    {
      name: 'budget_update_category',
      title: 'Modifier une catégorie de budget',
      description: "Renomme une catégorie de budget et/ou change son montant estimé (≥ 0). Les lignes ne sont pas touchées.",
      toolset: 'budget',
      mode: 'W',
      access: [{ section: 'budget', level: 'edit' }],
      idempotent: true,
      input: z.object({ category_id: zId, name: zText(120).min(1).optional(), estimated: zEuros.optional() }).strict(),
      handler: async (args, ctx) => {
        if (args.name === undefined && args.estimated === undefined) throw new McpToolError('Indiquez name et/ou estimated.');
        const before = await findCategory(args.category_id);
        const after = (await deps.budget.updateCategory(args.category_id, { name: args.name, estimated: args.estimated }))
          .categories.find(category => category.id === args.category_id);
        if (!after) throw new McpToolError('Catégorie de budget introuvable.');
        ctx.audit.entityIds.push(before.id);
        ctx.audit.before = view(before);
        ctx.audit.after = view(after);
        return { category: view(after), effects: [] };
      },
    },
    {
      name: 'budget_delete_category',
      title: 'Supprimer une catégorie de budget',
      description: "Supprime une catégorie de budget ET toutes ses lignes de dépense. Irréversible, confirmation en deux étapes.",
      toolset: 'budget',
      mode: 'D',
      access: [{ section: 'budget', level: 'edit' }],
      input: z.object({ category_id: zId }).strict(),
      preview: async args => {
        const category = await findCategory(args.category_id);
        const total = itemsTotal(category);
        return {
          summary: `Supprimer la catégorie « ${category.name} » retire ${category.items.length} ligne(s) de dépense pour ${total} €.`,
          impact: { category: category.name, estimated: category.estimated, items: category.items.length, items_total: total },
        };
      },
      handler: async (args, ctx) => {
        const before = await findCategory(args.category_id);
        await deps.budget.deleteCategory(args.category_id);
        ctx.audit.entityIds.push(before.id);
        ctx.audit.before = view(before);
        return { deleted: before.id, effects: [`Catégorie « ${before.name} » et ${before.items.length} ligne(s) supprimées.`] };
      },
    },
    {
      name: 'budget_create_item',
      title: 'Ajouter une ligne de budget',
      description: "Ajoute une dépense à une catégorie. `amount` est toujours positif ou nul ; avec refund=true il est enregistré en négatif (remboursement). date au format AAAA-MM-JJ.",
      toolset: 'budget',
      mode: 'W',
      access: [{ section: 'budget', level: 'edit' }],
      idempotencyKey: true,
      input: z.object({
        category_id: zId,
        label: zText(200).min(1),
        amount: zEuros,
        date: zDate,
        refund: z.boolean().default(false),
      }).strict(),
      handler: async (args, ctx) => {
        const before = await findCategory(args.category_id);
        const amount = args.refund ? -args.amount : args.amount;
        const after = (await deps.budget.createItem(args.category_id, { label: args.label, amount, date: args.date }))
          .categories.find(category => category.id === args.category_id);
        const createdIds = new Set(newIdsAfter(before.items, after?.items ?? []));
        const item = after?.items.find(candidate => createdIds.has(candidate.id) && candidate.label === args.label && candidate.amount === amount && candidate.date === args.date)
          ?? after?.items.find(candidate => createdIds.has(candidate.id));
        if (!after || !item) throw new McpToolError('La ligne créée est introuvable.');
        ctx.audit.entityIds.push(item.id);
        ctx.audit.after = item;
        return {
          item: { ...item, category_id: after.id },
          category: { id: after.id, name: after.name, estimated: after.estimated, spent: itemsTotal(after), gap: round(after.estimated - itemsTotal(after)) },
          effects: args.refund ? ['Remboursement enregistré avec un montant négatif.'] : [],
        };
      },
    },
    {
      name: 'budget_update_item',
      title: 'Modifier une ligne de budget',
      description: "Modifie le libellé, le montant (≥ 0) et/ou la date d'une ligne. Le signe est conservé : une ligne de remboursement (montant négatif) le reste, sauf si `refund` est précisé.",
      toolset: 'budget',
      mode: 'W',
      access: [{ section: 'budget', level: 'edit' }],
      idempotent: true,
      input: z.object({
        item_id: zId,
        label: zText(200).min(1).optional(),
        amount: zEuros.optional(),
        date: zDate.optional(),
        refund: z.boolean().optional(),
      }).strict(),
      handler: async (args, ctx) => {
        if (args.label === undefined && args.amount === undefined && args.date === undefined && args.refund === undefined) {
          throw new McpToolError('Indiquez au moins un champ à modifier.');
        }
        const { item: before, category } = await findItem(args.item_id);
        let amount = before.amount;
        if (args.amount !== undefined || args.refund !== undefined) {
          const magnitude = args.amount ?? Math.abs(before.amount);
          const refund = args.refund ?? before.amount < 0;
          amount = refund ? -magnitude : magnitude;
        }
        const updated = (await deps.budget.updateItem(args.item_id, { label: args.label, amount, date: args.date }))
          .categories.find(candidate => candidate.id === category.id);
        const item = updated?.items.find(candidate => candidate.id === args.item_id);
        if (!updated || !item) throw new McpToolError('Ligne de budget introuvable.');
        ctx.audit.entityIds.push(item.id);
        ctx.audit.before = before;
        ctx.audit.after = item;
        return { item: { ...item, category_id: updated.id }, effects: [] };
      },
    },
    {
      name: 'budget_delete_item',
      title: 'Supprimer une ligne de budget',
      description: 'Supprime définitivement une ligne de dépense. Confirmation en deux étapes.',
      toolset: 'budget',
      mode: 'D',
      access: [{ section: 'budget', level: 'edit' }],
      input: z.object({ item_id: zId }).strict(),
      preview: async args => {
        const { item, category } = await findItem(args.item_id);
        return {
          summary: `Supprimer la ligne « ${item.label} » (${item.amount} €, ${item.date}) de la catégorie « ${category.name} ».`,
          impact: { item, category: category.name },
        };
      },
      handler: async (args, ctx) => {
        const { item } = await findItem(args.item_id);
        await deps.budget.deleteItem(args.item_id);
        ctx.audit.entityIds.push(item.id);
        ctx.audit.before = item;
        return { deleted: item.id, effects: [`Ligne « ${item.label} » supprimée.`] };
      },
    },
    {
      name: 'payments_summary_by_vendor',
      title: 'Paiements par prestataire',
      description: "Pour chaque prestataire : prix (final sinon estimé), acompte (montant, payé), déjà payé, reste à payer et prochaine échéance (date du solde). Les prestataires écartés sont exclus des totaux. Triés par échéance.",
      toolset: 'budget',
      mode: 'R',
      access: [{ section: 'budget', level: 'view' }, { section: 'vendors', level: 'view' }],
      idempotent: true,
      input: z.object({ vendor_id: zId.optional() }).strict(),
      handler: async args => {
        const all = await deps.vendors.findAll();
        const selected = args.vendor_id ? all.filter(vendor => vendor.id === args.vendor_id) : all;
        if (args.vendor_id && !selected.length) throw new McpToolError('Prestataire introuvable.');
        const rows = selected.map(vendor => {
          const price = vendor.priceFinal > 0 ? vendor.priceFinal : vendor.priceEstimate;
          const dropped = vendor.status === 'ecarte';
          const paid = dropped ? 0 : vendor.status === 'solde-paye' ? price : vendor.depositPaid ? Math.min(vendor.depositAmount, price || vendor.depositAmount) : 0;
          return {
            vendor_id: vendor.id,
            name: vendor.name,
            category: vendor.category,
            status: vendor.status,
            price,
            price_is_final: vendor.priceFinal > 0,
            deposit_amount: vendor.depositAmount,
            deposit_paid: vendor.depositPaid,
            paid: round(paid),
            remaining: dropped ? 0 : round(Math.max(0, price - paid)),
            next_due_date: vendor.balanceDueDate || null,
          };
        }).sort((a, b) => (a.next_due_date ?? '9999').localeCompare(b.next_due_date ?? '9999'));
        const active = rows.filter(row => row.status !== 'ecarte');
        return {
          vendors: rows,
          totals: {
            price: round(active.reduce((sum, row) => sum + row.price, 0)),
            paid: round(active.reduce((sum, row) => sum + row.paid, 0)),
            remaining: round(active.reduce((sum, row) => sum + row.remaining, 0)),
          },
        };
      },
    },
  ];
};
