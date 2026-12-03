const assert = require('node:assert/strict');
const { describe, it } = require('node:test');

const { BudgetSharingService } = require('../dist/budget/budget-sharing.service.js');

const makeService = () => {
  const payments = [];
  let settings = null;
  let counter = 0;
  const paymentsRepository = {
    find: async () => [...payments],
    findOne: async ({ where }) => payments.find(payment => payment.id === where.id) ?? null,
    create: value => ({ ...value }),
    save: async value => {
      if (!value.id) { value.id = `p${++counter}`; payments.push(value); }
      return value;
    },
    delete: async id => {
      const index = payments.findIndex(payment => payment.id === id);
      if (index >= 0) payments.splice(index, 1);
      return { affected: index >= 0 ? 1 : 0 };
    },
  };
  const settingsRepository = {
    findOne: async () => settings,
    create: value => ({ ...value }),
    save: async value => { settings = value; return value; },
  };
  const itemsRepository = {
    findOne: async ({ where }) => (where.id === 'item-1' ? { id: 'item-1' } : null),
  };
  return new BudgetSharingService(paymentsRepository, settingsRepository, itemsRepository);
};

describe('BudgetSharingService', () => {
  it('defaults the couple share to 15 % and stores a new one', async () => {
    const service = makeService();
    assert.equal((await service.find()).coupleShare, 15);
    assert.equal((await service.updateSettings({ coupleShare: 20 })).coupleShare, 20);
    await assert.rejects(service.updateSettings({ coupleShare: 120 }), /entre 0 et 100/);
    await assert.rejects(service.updateSettings({ coupleShare: '20' }), /entre 0 et 100/);
  });

  it('stores a target budget without touching the couple share', async () => {
    const service = makeService();
    assert.equal((await service.find()).targetBudget, 0);
    await service.updateSettings({ coupleShare: 25 });
    const sharing = await service.updateSettings({ targetBudget: 60000 });
    assert.equal(sharing.targetBudget, 60000);
    assert.equal(sharing.coupleShare, 25);
    await assert.rejects(service.updateSettings({ targetBudget: -1 }), /positif ou nul/);
  });

  it('records an expense payment tied to a budget item', async () => {
    const service = makeService();
    const sharing = await service.createPayment({
      kind: 'expense', payer: 'famille-moi', itemId: 'item-1', amount: 960, date: '2026-12-01',
    });
    assert.deepEqual(sharing.payments, [{
      id: 'p1', kind: 'expense', payer: 'famille-moi', recipient: null, itemId: 'item-1', amount: 960, date: '2026-12-01',
    }]);
  });

  it('rejects invalid payments', async () => {
    const service = makeService();
    await assert.rejects(service.createPayment({ kind: 'expense', payer: 'famille-moi', amount: 10 }), /dépense payée/);
    await assert.rejects(service.createPayment({ kind: 'expense', payer: 'famille-moi', itemId: 'nope', amount: 10 }), /introuvable/);
    await assert.rejects(service.createPayment({ kind: 'expense', payer: 'voisin', itemId: 'item-1', amount: 10 }), /Payeur/);
    await assert.rejects(service.createPayment({ kind: 'expense', payer: 'couple', itemId: 'item-1', amount: 0 }), /supérieur à zéro/);
    await assert.rejects(service.createPayment({ kind: 'reimbursement', payer: 'couple', recipient: 'couple', amount: 10 }), /autre partie/);
    await assert.rejects(service.createPayment({ kind: 'reimbursement', payer: 'couple', amount: 10 }), /reçoit/);
  });

  it('records a reimbursement without an item, then deletes it', async () => {
    const service = makeService();
    const created = await service.createPayment({
      kind: 'reimbursement', payer: 'famille-elle', recipient: 'famille-moi', itemId: 'item-1', amount: 300,
    });
    assert.equal(created.payments[0].itemId, null);
    assert.equal(created.payments[0].recipient, 'famille-moi');
    const updated = await service.updatePayment('p1', { amount: 350 });
    assert.equal(updated.payments[0].amount, 350);
    assert.deepEqual((await service.deletePayment('p1')).payments, []);
    await assert.rejects(service.deletePayment('p1'), /introuvable/);
  });
});
