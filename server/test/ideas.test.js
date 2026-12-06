const assert = require('node:assert/strict');
const { describe, it } = require('node:test');
const { randomUUID } = require('node:crypto');
const { IdeasService, MAX_PHOTOS_PER_IDEA } = require('../dist/ideas/ideas.service');
const { IdeaEntity, IdeaBoardEntity } = require('../dist/ideas/idea.entity');
const { IdeaPhotoEntity } = require('../dist/ideas/idea-photo.entity');
const { IDEAS_SEED } = require('../dist/ideas/ideas-seed');

// In-memory repositories: they check service rules and transaction rollback, not PostgreSQL itself.
function fixture() {
  let state = new Map();
  const rows = entity => { if (!state.has(entity)) state.set(entity, []); return state.get(entity); };
  const matches = (row, where = {}) => Object.entries(where).every(([key, value]) => row[key] === value);
  const manager = {
    getRepository(entity) {
      return {
        manager,
        create: input => structuredClone(input),
        find: async (options = {}) => rows(entity).filter(row => matches(row, options.where)).map(row => structuredClone(row)),
        findOne: async options => structuredClone(rows(entity).find(row => matches(row, options.where)) ?? null),
        count: async (options = {}) => rows(entity).filter(row => matches(row, options.where)).length,
        save: async input => {
          const saved = { ...structuredClone(input), id: input.id ?? randomUUID() };
          rows(entity).push(saved);
          return structuredClone(saved);
        },
        update: async (where, patch) => { for (const row of rows(entity)) if (matches(row, where)) Object.assign(row, structuredClone(patch)); },
        delete: async where => {
          const before = rows(entity).length;
          state.set(entity, rows(entity).filter(row => !matches(row, where)));
          return { affected: before - rows(entity).length };
        },
      };
    },
    async transaction(work) {
      const snapshot = new Map([...state].map(([entity, values]) => [entity, structuredClone(values)]));
      try { return await work(manager); } catch (error) { state = snapshot; throw error; }
    },
  };
  return { service: new IdeasService(manager.getRepository(IdeaEntity)), rows };
}

const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
const jpeg = Buffer.from('ffd8ffe000104a464946', 'hex');

describe('ideas board', () => {
  it('creates the spreadsheet ideas once, and never again after they are all deleted', async () => {
    const { service, rows } = fixture();
    await service.onApplicationBootstrap();
    await service.onApplicationBootstrap();
    let ideas = await service.list();
    assert.equal(ideas.length, IDEAS_SEED.length);
    assert.deepEqual(ideas.find(idea => idea.title === 'Bleu clair et jaune chaud').colors, ['#a9c9e2', '#e9b444']);
    assert.ok(ideas.every(idea => idea.link === '' && idea.photos.length === 0));
    for (const idea of ideas) ideas = await service.remove(idea.id);
    assert.equal(ideas.length, 0);
    await service.onApplicationBootstrap();
    assert.equal((await service.list()).length, 0);
    assert.equal(rows(IdeaBoardEntity).length, 1);
  });

  it('creates and updates an idea, changing only the fields sent', async () => {
    const { service } = fixture();
    const [idea] = await service.create({ category: 'accueil', title: '  Arche de fleurs ', note: 'À l’entrée', link: 'https://www.pinterest.fr/pin/123' });
    assert.deepEqual({ ...idea, id: undefined }, {
      id: undefined, category: 'accueil', title: 'Arche de fleurs', note: 'À l’entrée', link: 'https://www.pinterest.fr/pin/123', colors: [], photos: [],
    });
    const [updated] = await service.update(idea.id, { category: 'univers', colors: ['#AABBCC'] });
    assert.equal(updated.title, 'Arche de fleurs');
    assert.equal(updated.note, 'À l’entrée');
    assert.equal(updated.category, 'univers');
    assert.deepEqual(updated.colors, ['#aabbcc']);
  });

  it('rejects a missing title, an unknown theme, a non-web link and bad colors', async () => {
    const { service } = fixture();
    await assert.rejects(service.create({ category: 'accueil', title: '  ' }), /titre est obligatoire/);
    await assert.rejects(service.create({ category: 'autre', title: 'X' }), /Thème invalide/);
    await assert.rejects(service.create({ category: 'accueil', title: 'X', link: 'javascript:alert(1)' }), /Lien invalide/);
    await assert.rejects(service.create({ category: 'accueil', title: 'X', link: 'pas un lien' }), /Lien invalide/);
    await assert.rejects(service.create({ category: 'accueil', title: 'X', colors: ['red'] }), /Couleurs invalides/);
    await assert.rejects(service.create({ category: 'accueil', title: 'X', colors: Array(5).fill('#000000') }), /Couleurs invalides/);
    await assert.rejects(service.create({ category: 'accueil', title: 'X'.repeat(201) }), /200 caractères/);
    await assert.rejects(service.update('pas-un-id', { title: 'Y' }), /Idée introuvable/);
    assert.equal((await service.list()).length, 0);
  });

  it('stores photos with their detected type, up to the limit, and deletes them with the idea', async () => {
    const { service, rows } = fixture();
    const [idea] = await service.create({ category: 'cadeaux', title: 'Ex-libris' });
    const [withPhoto] = await service.addPhoto(idea.id, { data: png.toString('base64') });
    const [photo] = withPhoto.photos;
    assert.deepEqual(photo, { id: photo.id, url: `/api/ideas/photos/${photo.id}` });
    assert.equal((await service.photo(photo.id)).contentType, 'image/png');
    await assert.rejects(service.addPhoto(idea.id, { data: Buffer.from('<svg/>').toString('base64') }), /Format non pris en charge/);
    await assert.rejects(service.addPhoto(idea.id, { data: 'data:image/png;base64,AAAA' }), /Photo invalide/);
    for (let index = 1; index < MAX_PHOTOS_PER_IDEA; index += 1) await service.addPhoto(idea.id, { data: jpeg.toString('base64') });
    await assert.rejects(service.addPhoto(idea.id, { data: jpeg.toString('base64') }), /photos au maximum/);
    const [afterRemoval] = await service.removePhoto(idea.id, photo.id);
    assert.equal(afterRemoval.photos.length, MAX_PHOTOS_PER_IDEA - 1);
    await assert.rejects(service.removePhoto(idea.id, photo.id), /Photo introuvable/);
    await service.remove(idea.id);
    assert.equal(rows(IdeaPhotoEntity).length, 0);
  });
});
