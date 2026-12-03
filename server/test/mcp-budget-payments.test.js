const assert = require('node:assert/strict');
const { describe, it } = require('node:test');

const { BudgetSharingService } = require('../dist/budget/budget-sharing.service.js');
const { budgetPaymentsTools } = require('../dist/mcp/tools/budget-payments.tools.js');

const guest = (category, extra = {}) => ({ category, rsvp: 'confirmed', hasPlusOne: false, kids: [], ...extra });

const makeEnv = () => {
  const categories = [
    { id: 'c1', name: 'Lieu', estimated: 12000, items: [{ id: 'i1', label: 'Domaine', amount: 8000, date: '2027-01-10' }] },
    { id: 'c2', name: 'Tenues', estimated: 3000, items: [{ id: 'i2', label: 'Jaquettes', amount: 1920, date: '' }] },
  ];
  const items = categories.flatMap(category => category.items);
  const payments = [];
  let settings = null;
  let counter = 0;
  const budgetSharing = new BudgetSharingService(
    {
      find: async () => [...payments],
      findOne: async ({ where }) => payments.find(payment => payment.id === where.id) ?? null,
      create: value => ({ ...value }),
      save: async value => { if (!value.id) { value.id = `p${++counter}`; payments.push(value); } return value; },
      delete: async id => {
        const index = payments.findIndex(payment => payment.id === id);
        if (index >= 0) payments.splice(index, 1);
        return { affected: index >= 0 ? 1 : 0 };
      },
    },
    { findOne: async () => settings, create: value => ({ ...value }), save: async value => { settings = value; return value; } },
    { findOne: async ({ where }) => items.find(item => item.id === where.id) ?? null },
  );
  const tools = budgetPaymentsTools({
    budget: { find: async () => ({ categories }) },
    budgetSharing,
    guests: { findAll: async () => [guest('famille-moi'), guest('famille-moi'), guest('famille-elle'), guest('amis', { hasPlusOne: true })] },
    eventConfig: { getTimeZone: () => 'Europe/Paris' },
  });
  const call = async (name, args) => {
    const tool = tools.find(candidate => candidate.name === name);
    return tool.handler(tool.input.parse(args), { audit: { entityIds: [] } });
  };
  return { call, tools, payments };
};

describe('mcp budget payment tools', () => {
  it('records a partial payment, then settles the rest', async () => {
    const { call } = makeEnv();
    const partial = await call('budget_add_payment', { item_id: 'i1', payer: 'famille-moi', amount: 3000, date: '2026-12-01' });
    assert.equal(partial.item.status, 'acompte_verse');
    assert.equal(partial.item.remaining, 5000);
    await assert.rejects(call('budget_add_payment', { item_id: 'i1', payer: 'couple', amount: 6000 }), /dépasse le reste/);
    const full = await call('budget_add_payment', { item_id: 'i1', payer: 'famille-elle' });
    assert.equal(full.payment.amount, 5000);
    assert.equal(full.item.status, 'solde');
    assert.match(full.payment.date, /^\d{4}-\d{2}-\d{2}$/);
    await assert.rejects(call('budget_add_payment', { item_id: 'i1', payer: 'couple' }), /déjà soldée/);
    await assert.rejects(call('budget_add_payment', { item_id: 'zz', payer: 'couple' }), /introuvable/);
  });

  it('lists items with paid, remaining and status', async () => {
    const { call } = makeEnv();
    await call('budget_add_payment', { item_id: 'i2', payer: 'couple', amount: 960 });
    const out = await call('budget_payments_get', {});
    assert.deepEqual(out.items.map(item => [item.item_id, item.paid, item.remaining, item.status]), [
      ['i1', 0, 8000, 'a_payer'],
      ['i2', 960, 960, 'acompte_verse'],
    ]);
    assert.deepEqual(out.totals, { amount: 9920, paid: 960, remaining: 8960 });
    assert.equal(out.payments[0].item_label, 'Jaquettes');
    assert.equal((await call('budget_payments_get', { payer: 'famille-elle' })).payments.length, 0);
    assert.equal((await call('budget_payments_get', { unpaid_only: true, item_id: 'i2' })).items.length, 1);
  });

  it('computes shares, balances and suggested transfers', async () => {
    const { call } = makeEnv();
    await call('budget_update_settings', { couple_share_percent: 20, target_budget: 60000 });
    await call('budget_add_payment', { item_id: 'i1', payer: 'famille-moi' });
    const out = await call('budget_sharing_get', {});
    assert.equal(out.target_budget, 60000);
    assert.equal(out.guests.groom_family, 3);
    assert.equal(out.guests.bride_family, 2);
    const groom = out.parties.find(party => party.payer === 'famille-moi');
    assert.equal(groom.share_percent, 48);
    assert.equal(groom.contributed, 8000);
    assert.deepEqual(out.suggested_transfers.map(t => [t.from, t.to, t.amount]), [
      ['famille-elle', 'famille-moi', 2560],
      ['couple', 'famille-moi', 1600],
    ]);
    await call('budget_add_reimbursement', { payer: 'famille-elle', recipient: 'famille-moi', amount: 2560 });
    assert.deepEqual((await call('budget_sharing_get', {})).suggested_transfers.map(t => t.from), ['couple']);
    await assert.rejects(call('budget_add_reimbursement', { payer: 'couple', recipient: 'couple', amount: 10 }), /autre partie/);
    await assert.rejects(call('budget_update_settings', {}), /target_budget/);
  });

  it('previews and deletes a payment', async () => {
    const { call, tools, payments } = makeEnv();
    const created = await call('budget_add_payment', { item_id: 'i2', payer: 'couple', amount: 500 });
    const tool = tools.find(candidate => candidate.name === 'budget_delete_payment');
    assert.equal(tool.mode, 'D');
    assert.match((await tool.preview({ payment_id: created.payment.payment_id })).summary, /500 € par Les mariés sur « Jaquettes »/);
    await call('budget_delete_payment', { payment_id: created.payment.payment_id });
    assert.equal(payments.length, 0);
    await assert.rejects(call('budget_delete_payment', { payment_id: created.payment.payment_id }), /introuvable/);
  });
});
