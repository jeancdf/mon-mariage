const assert = require('node:assert/strict');
const { describe, it } = require('node:test');

const { VendorsService } = require('../dist/vendors/vendors.service.js');
const { vendorsTools } = require('../dist/mcp/tools/vendors.tools.js');
const { VENDOR_CATEGORIES, validateVendorDetails } = require('../dist/vendors/vendor-schema.js');

const makeEnv = (seed = []) => {
  const rows = seed.map(row => ({ ...row }));
  let counter = 0;
  const repository = {
    find: async () => [...rows].sort((a, b) => a.category.localeCompare(b.category) || a.name.localeCompare(b.name)),
    findOne: async ({ where }) => rows.find(row => row.id === where.id) ?? null,
    create: value => ({ ...value }),
    save: async value => {
      if (!value.id) { value.id = `v${++counter}`; rows.push(value); }
      return value;
    },
    delete: async id => {
      const index = rows.findIndex(row => row.id === id);
      if (index >= 0) rows.splice(index, 1);
      return { affected: index >= 0 ? 1 : 0 };
    },
  };
  const vendors = new VendorsService(repository);
  const tools = vendorsTools({ vendors });
  const ctx = () => ({ audit: { entityIds: [] } });
  const call = async (name, args, context = ctx()) => {
    const tool = tools.find(candidate => candidate.name === name);
    return tool.handler(tool.input.parse(args), context);
  };
  const parse = (name, args) => tools.find(candidate => candidate.name === name).input.parse(args);
  return { rows, tools, call, parse, ctx };
};

const traiteur = {
  id: 'v-t', category: 'traiteur', name: 'Maison Dupont', contactName: 'Paul', phone: '', email: '', website: '',
  instagram: '', address: '', priceEstimate: 8000, priceFinal: 0, depositAmount: 0, depositPaid: false,
  balanceDueDate: '2027-06-01', status: 'devis-recu', meetingDate: '', contractSigned: false, contractUrl: '',
  rating: 3, notes: 'Rappeler', details: { cuisineStyle: 'Provençale', childMenu: true },
};

describe('vendor schema', () => {
  it('lists the mirrored categories and validates details', () => {
    assert.equal(VENDOR_CATEGORIES.length, 11);
    assert.deepEqual(validateVendorDetails('traiteur', { cuisineStyle: 'x', minGuests: 10 }), []);
    assert.equal(validateVendorDetails('traiteur', { inconnu: 1 }).length, 1);
    assert.equal(validateVendorDetails('traiteur', { minGuests: -1 }).length, 1);
    assert.equal(validateVendorDetails('decoration', { rentalVsPurchase: 'vente' }).length, 1);
    assert.deepEqual(validateVendorDetails('decoration', { rentalVsPurchase: 'achat' }), []);
  });
});

describe('mcp vendors tools', () => {
  it('lists categories with the details schema', async () => {
    const { call } = makeEnv();
    const out = await call('vendors_list_categories', {});
    assert.equal(out.categories.length, 11);
    assert.ok(out.statuses.some(status => status.value === 'ecarte'));
    assert.ok(out.categories.find(c => c.key === 'decoration').details.find(f => f.key === 'rentalVsPurchase').options.includes('mixte'));
  });

  it('lists compactly with filters and pagination', async () => {
    const { call } = makeEnv([traiteur, { ...traiteur, id: 'v-p', category: 'photographe', name: 'Studio Lumière', status: 'reserve' }]);
    const all = await call('vendors_list', {});
    assert.equal(all.total, 2);
    assert.equal(all.vendors[0].notes, undefined);
    assert.equal((await call('vendors_list', { category: 'photographe' })).vendors[0].id, 'v-p');
    assert.equal((await call('vendors_list', { status: 'reserve' })).total, 1);
    assert.equal((await call('vendors_list', { text: 'lumiere' })).vendors[0].id, 'v-p');
    const page = await call('vendors_list', { limit: 1 });
    assert.ok(page.next_cursor);
    assert.equal((await call('vendors_get', { vendor_id: 'v-t' })).notes, 'Rappeler');
    await assert.rejects(call('vendors_get', { vendor_id: 'nope' }), /introuvable/);
  });

  it('creates a vendor and validates details, urls and negative prices', async () => {
    const { call, parse, rows } = makeEnv();
    const out = await call('vendors_create', {
      category: 'traiteur', name: ' Chez Léa ', price_estimate: 5000, contract_url: 'https://exemple.fr/contrat',
      details: { cuisineStyle: 'Bistronomique', minGuests: 40 },
    });
    assert.equal(out.vendor.name, 'Chez Léa');
    assert.equal(out.vendor.status, 'a-contacter');
    assert.equal(rows.length, 1);
    await assert.rejects(call('vendors_create', { category: 'traiteur', name: 'X', details: { nope: 1 } }), /Détails invalides/);
    assert.equal(rows.length, 1);
    assert.throws(() => parse('vendors_create', { category: 'traiteur', name: 'X', price_final: -5 }));
    assert.throws(() => parse('vendors_create', { category: 'traiteur', name: 'X', contract_url: 'http://x.fr' }));
    assert.throws(() => parse('vendors_create', { category: 'inconnue', name: 'X' }));
    assert.throws(() => parse('vendors_create', { category: 'traiteur', name: 'X', rating: 9 }));
  });

  it('merges an update patch with the existing record', async () => {
    const { call, rows } = makeEnv([traiteur]);
    const ctx = makeEnv().ctx();
    const out = await call('vendors_update', { vendor_id: 'v-t', patch: { price_final: 7500, details: { minGuests: 50 } } }, ctx);
    assert.equal(out.vendor.price_final, 7500);
    assert.equal(rows[0].priceEstimate, 8000);
    assert.equal(rows[0].notes, 'Rappeler');
    assert.equal(rows[0].status, 'devis-recu');
    assert.deepEqual(rows[0].details, { cuisineStyle: 'Provençale', childMenu: true, minGuests: 50 });
    assert.deepEqual(ctx.audit.entityIds, ['v-t']);
    await assert.rejects(call('vendors_update', { vendor_id: 'v-t', patch: {} }), /vide/);
    await assert.rejects(call('vendors_update', { vendor_id: 'v-t', patch: { details: { zzz: 1 } } }), /Détails invalides/);
  });

  it('sets the status and warns about a missing deposit amount', async () => {
    const { call, rows } = makeEnv([traiteur]);
    const out = await call('vendors_set_status', { vendor_id: 'v-t', status: 'acompte-paye' });
    assert.equal(rows[0].status, 'acompte-paye');
    assert.ok(out.effects.some(effect => /sans montant d'acompte/.test(effect)));
    assert.equal(rows[0].priceEstimate, 8000);
  });

  it('records a paid deposit and advances the status only when earlier in the pipeline', async () => {
    const { call, rows } = makeEnv([traiteur, { ...traiteur, id: 'v-x', status: 'ecarte' }, { ...traiteur, id: 'v-s', status: 'solde-paye' }]);
    const out = await call('vendors_record_deposit', { vendor_id: 'v-t', amount: 2000, date: '2027-01-15' });
    const row = rows.find(r => r.id === 'v-t');
    assert.equal(row.depositAmount, 2000);
    assert.equal(row.depositPaid, true);
    assert.equal(row.status, 'acompte-paye');
    assert.match(row.notes, /payé le 2027-01-15/);
    assert.ok(out.effects.length >= 2);
    await call('vendors_record_deposit', { vendor_id: 'v-x', amount: 100 });
    assert.equal(rows.find(r => r.id === 'v-x').status, 'ecarte');
    await call('vendors_record_deposit', { vendor_id: 'v-s', amount: 100 });
    assert.equal(rows.find(r => r.id === 'v-s').status, 'solde-paye');
    await call('vendors_record_deposit', { vendor_id: 'v-t', amount: 1500, paid: false });
    assert.equal(rows.find(r => r.id === 'v-t').depositPaid, false);
    const tool = makeEnv().tools.find(candidate => candidate.name === 'vendors_record_deposit');
    assert.deepEqual(tool.access.map(a => `${a.section}:${a.level}`), ['vendors:edit', 'budget:edit']);
  });

  it('previews then deletes, recommending the discarded status', async () => {
    const { call, tools, rows } = makeEnv([traiteur]);
    const tool = tools.find(candidate => candidate.name === 'vendors_delete');
    assert.equal(tool.mode, 'D');
    const preview = await tool.preview({ vendor_id: 'v-t' });
    assert.match(preview.summary, /ecarte/);
    assert.equal(rows.length, 1);
    await call('vendors_delete', { vendor_id: 'v-t' });
    assert.equal(rows.length, 0);
    await assert.rejects(call('vendors_delete', { vendor_id: 'v-t' }), /introuvable/);
  });

  it('compares vendors of a category by price', async () => {
    const { call } = makeEnv([
      traiteur,
      { ...traiteur, id: 'v-2', name: 'Chez Léa', priceEstimate: 6000, priceFinal: 5500, details: { cocktailIncluded: true, pricePerGuest: 70 } },
      { ...traiteur, id: 'v-p', category: 'photographe', name: 'Photo' },
    ]);
    const out = await call('vendors_compare', { category: 'traiteur' });
    assert.equal(out.count, 2);
    assert.equal(out.vendors[0].id, 'v-2');
    assert.equal(out.vendors[0].price, 5500);
    assert.deepEqual(out.vendors[0].included, ['Cocktail inclus']);
    assert.equal(out.vendors[0].details['Prix par invité (€)'], 70);
    assert.equal(JSON.stringify(out).includes('inviteToken'), false);
  });
});
