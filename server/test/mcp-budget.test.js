const assert = require('node:assert/strict');
const { describe, it } = require('node:test');

const { BudgetService } = require('../dist/budget/budget.service.js');
const { budgetTools } = require('../dist/mcp/tools/budget.tools.js');

const makeEnv = ({ vendors = [] } = {}) => {
  const categories = [
    { id: 'c1', name: 'Traiteur', estimated: 8000 },
    { id: 'c2', name: 'Fleurs', estimated: 1000 },
  ];
  const items = [
    { id: 'i1', categoryId: 'c1', label: 'Acompte', amount: 2000, date: '2027-01-10' },
    { id: 'i2', categoryId: 'c1', label: 'Remboursement', amount: -200, date: '2027-02-10' },
  ];
  let counter = 0;
  const categoriesRepository = {
    find: async () => categories.map(category => ({ ...category, items: items.filter(item => item.categoryId === category.id) })),
    findOne: async ({ where }) => categories.find(category => category.id === where.id) ?? null,
    create: value => ({ ...value }),
    save: async value => { if (!value.id) { value.id = `c${100 + ++counter}`; categories.push(value); } return value; },
    delete: async id => {
      const index = categories.findIndex(category => category.id === id);
      if (index >= 0) {
        categories.splice(index, 1);
        for (let i = items.length - 1; i >= 0; i -= 1) if (items[i].categoryId === id) items.splice(i, 1);
      }
      return { affected: index >= 0 ? 1 : 0 };
    },
  };
  const itemsRepository = {
    findOne: async ({ where }) => items.find(item => item.id === where.id) ?? null,
    create: value => ({ ...value }),
    save: async value => { if (!value.id) { value.id = `i${100 + ++counter}`; items.push(value); } return value; },
    delete: async id => {
      const index = items.findIndex(item => item.id === id);
      if (index >= 0) items.splice(index, 1);
      return { affected: index >= 0 ? 1 : 0 };
    },
  };
  const budget = new BudgetService(categoriesRepository, itemsRepository, {});
  const tools = budgetTools({ budget, vendors: { findAll: async () => vendors } });
  const call = async (name, args, ctx = { audit: { entityIds: [] } }) => {
    const tool = tools.find(candidate => candidate.name === name);
    return tool.handler(tool.input.parse(args), ctx);
  };
  const parse = (name, args) => tools.find(candidate => candidate.name === name).input.parse(args);
  return { call, parse, tools, categories, items };
};

describe('mcp budget tools', () => {
  it('returns categories with spent, gap and totals', async () => {
    const { call } = makeEnv();
    const out = await call('budget_get', {});
    assert.deepEqual(out.totals, { estimated: 9000, spent: 1800, gap: 7200 });
    assert.equal(out.categories.find(c => c.id === 'c1').gap, 6200);
    const one = await call('budget_get', { category_id: 'c2' });
    assert.equal(one.categories.length, 1);
    await assert.rejects(call('budget_get', { category_id: 'zz' }), /introuvable/);
  });

  it('creates, updates and rejects duplicate categories', async () => {
    const { call, categories } = makeEnv();
    const out = await call('budget_create_category', { name: 'Musique', estimated: 1500 });
    assert.equal(out.category.name, 'Musique');
    assert.equal(categories.length, 3);
    await assert.rejects(call('budget_create_category', { name: 'musique', estimated: 1 }), /déjà/);
    const updated = await call('budget_update_category', { category_id: 'c2', estimated: 1200 });
    assert.equal(updated.category.estimated, 1200);
    assert.equal(updated.category.name, 'Fleurs');
    await assert.rejects(call('budget_update_category', { category_id: 'c2' }), /name et\/ou estimated/);
  });

  it('rejects negative amounts and stores refunds as negative', async () => {
    const { call, parse, items } = makeEnv();
    assert.throws(() => parse('budget_create_item', { category_id: 'c1', label: 'x', amount: -5, date: '2027-01-01' }));
    assert.throws(() => parse('budget_create_category', { name: 'x', estimated: -1 }));
    assert.throws(() => parse('budget_create_item', { category_id: 'c1', label: 'x', amount: 5, date: '01/01/2027' }));
    const normal = await call('budget_create_item', { category_id: 'c1', label: 'Solde', amount: 500, date: '2027-03-01' });
    assert.equal(normal.item.amount, 500);
    const refund = await call('budget_create_item', { category_id: 'c1', label: 'Geste', amount: 100, date: '2027-03-02', refund: true });
    assert.equal(refund.item.amount, -100);
    assert.equal(items.length, 4);
    assert.equal(refund.category.spent, 2200);
    await assert.rejects(call('budget_create_item', { category_id: 'zz', label: 'x', amount: 1, date: '2027-03-02' }), /introuvable/);
  });

  it('updates an item keeping the sign of refunds', async () => {
    const { call, items } = makeEnv();
    await call('budget_update_item', { item_id: 'i2', amount: 300 });
    assert.equal(items.find(i => i.id === 'i2').amount, -300);
    await call('budget_update_item', { item_id: 'i2', refund: false });
    assert.equal(items.find(i => i.id === 'i2').amount, 300);
    await call('budget_update_item', { item_id: 'i1', label: 'Arrhes' });
    assert.equal(items.find(i => i.id === 'i1').amount, 2000);
    await assert.rejects(call('budget_update_item', { item_id: 'i1' }), /au moins un champ/);
  });

  it('previews and deletes a category with its items', async () => {
    const { call, tools, categories, items } = makeEnv();
    const tool = tools.find(candidate => candidate.name === 'budget_delete_category');
    assert.equal(tool.mode, 'D');
    const preview = await tool.preview({ category_id: 'c1' });
    assert.equal(preview.impact.items, 2);
    assert.equal(preview.impact.items_total, 1800);
    assert.equal(categories.length, 2);
    await call('budget_delete_category', { category_id: 'c1' });
    assert.equal(categories.length, 1);
    assert.equal(items.length, 0);
  });

  it('previews and deletes an item', async () => {
    const { call, tools, items } = makeEnv();
    const tool = tools.find(candidate => candidate.name === 'budget_delete_item');
    assert.match((await tool.preview({ item_id: 'i1' })).summary, /Acompte/);
    assert.equal(items.length, 2);
    await call('budget_delete_item', { item_id: 'i1' });
    assert.equal(items.length, 1);
    await assert.rejects(call('budget_delete_item', { item_id: 'i1' }), /introuvable/);
  });

  it('summarizes payments per vendor without leaking tokens', async () => {
    const base = { id: 'v1', category: 'traiteur', name: 'A', priceEstimate: 1000, priceFinal: 0, depositAmount: 300, depositPaid: true, balanceDueDate: '2027-05-01', status: 'acompte-paye' };
    const { call, tools } = makeEnv({
      vendors: [
        base,
        { ...base, id: 'v2', name: 'B', priceFinal: 2000, depositPaid: false, balanceDueDate: '2027-04-01', status: 'reserve' },
        { ...base, id: 'v3', name: 'C', priceFinal: 500, status: 'solde-paye', balanceDueDate: '' },
        { ...base, id: 'v4', name: 'D', status: 'ecarte' },
      ],
    });
    const out = await call('payments_summary_by_vendor', {});
    assert.deepEqual(out.vendors.map(v => v.vendor_id), ['v2', 'v1', 'v4', 'v3']);
    assert.equal(out.vendors.find(v => v.vendor_id === 'v1').remaining, 700);
    assert.equal(out.vendors.find(v => v.vendor_id === 'v2').remaining, 2000);
    assert.equal(out.vendors.find(v => v.vendor_id === 'v3').remaining, 0);
    assert.equal(out.vendors.find(v => v.vendor_id === 'v4').remaining, 0);
    assert.deepEqual(out.totals, { price: 3500, paid: 800, remaining: 2700 });
    assert.equal(JSON.stringify(out).includes('inviteToken'), false);
    assert.equal((await call('payments_summary_by_vendor', { vendor_id: 'v1' })).vendors.length, 1);
    const tool = tools.find(candidate => candidate.name === 'payments_summary_by_vendor');
    assert.deepEqual(tool.access.map(a => `${a.section}:${a.level}`), ['budget:view', 'vendors:view']);
  });
});
