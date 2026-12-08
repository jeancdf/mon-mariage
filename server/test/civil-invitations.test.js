const assert = require('node:assert/strict');
const { describe, it } = require('node:test');
const { CivilInvitationsService } = require('../dist/civil/civil-invitations.service.js');

const guest = (id, overrides = {}) => ({
  id, firstName: id, lastName: 'Martin', email: `${id.toLowerCase()}@exemple.fr`, category: 'amis',
  invitedReligious: true, invitedCivil: true, rsvp: 'pending', civilRsvp: 'pending',
  hasPlusOne: false, plusOneName: '', plusOneRsvp: 'pending', civilPlusOneRsvp: 'pending', kids: [],
  partnerId: null, civilInvitationSentAt: null, ...overrides,
});

function fixture(guests, { failFor } = {}) {
  const mails = [];
  const repository = {
    find: async () => guests,
    update: async (id, patch) => Object.assign(guests.find(item => item.id === id), patch),
  };
  const guestsService = { issueInviteToken: async id => ({ token: `tok-${id}` }) };
  const civilService = {
    publicVenue: async () => ({
      name: 'La Tuilerie de Talouan', address: '', startsOn: '2027-04-23', endsOn: '2027-04-25',
      townHall: 'Mairie de Fournaudin', ceremonyTime: '14:30', cocktailTime: '17:30', rsvpDeadline: '2027-03-01',
    }),
  };
  const eventConfig = { getConfiguration: () => ({ coupleNames: ['Alice', 'Jean'] }) };
  const mailer = {
    sendCivilInvitation: async mail => {
      if (mail.email === failFor) throw new Error('SMTP down');
      mails.push(mail);
    },
  };
  return { service: new CivilInvitationsService(repository, guestsService, civilService, eventConfig, mailer), mails, guests };
}

describe('civil invitation e-mails', () => {
  it('counts the civil invitations, the couple aside, and lists those without a usable e-mail', async () => {
    const { service } = fixture([
      guest('Alice', { category: 'maries', email: '' }),
      guest('Paul'),
      guest('Nina', { invitedCivil: false, email: '' }),
      guest('Lea', { email: 'pas-une-adresse' }),
      guest('Tom', { email: '' }),
      guest('Max', { email: '', partnerId: 'Paul' }),
    ]);
    assert.deepEqual(await service.summary(), {
      total: 4,
      sent: 0,
      missingEmails: [{ guestId: 'Lea', name: 'Lea Martin' }, { guestId: 'Tom', name: 'Tom Martin' }],
    });
  });

  it('sends nothing while an address is missing', async () => {
    const { service, mails } = fixture([guest('Paul'), guest('Tom', { email: ' ' })]);
    await assert.rejects(service.send(), /Il manque encore 1 adresse e-mail/);
    assert.equal(mails.length, 0);
  });

  it('e-mails each household its own civil link once, greeting everyone by first name', async () => {
    const { service, mails, guests } = fixture([
      guest('Paul', { hasPlusOne: true, plusOneName: 'Lea Durand', kids: [{ id: 'k1', name: 'Jules', age: 4 }] }),
      guest('Max', { email: '', partnerId: 'Paul' }),
    ]);
    const summary = await service.send();
    assert.deepEqual(summary, { total: 2, sent: 2, missingEmails: [] });
    assert.deepEqual(mails[0], {
      email: 'paul@exemple.fr',
      path: '/i/tok-Paul/civil',
      greeting: 'Paul, Lea et Jules',
      couple: ['Alice', 'Jean'],
      date: 'samedi 24 avril 2027',
      place: 'Mairie de Fournaudin, à 14 h 30',
      deadline: '1er mars 2027',
    });
    assert.equal(mails[1].email, 'paul@exemple.fr', 'a linked partner without an address is reached at the other one');
    assert.ok(guests.every(item => item.civilInvitationSentAt instanceof Date));

    await service.send();
    assert.equal(mails.length, 2, 'a second click sends nothing again');
  });

  it('stops at the first failure and keeps what already left', async () => {
    const { service, mails, guests } = fixture([guest('Paul'), guest('Tom'), guest('Zoe')], { failFor: 'tom@exemple.fr' });
    await assert.rejects(service.send(), /1 invitation envoyée, puis l’envoi a échoué pour Tom Martin/);
    assert.deepEqual(mails.map(mail => mail.email), ['paul@exemple.fr']);
    assert.deepEqual(guests.map(item => Boolean(item.civilInvitationSentAt)), [true, false, false]);
  });

  it('refuses a second send while one is running', async () => {
    const { service } = fixture([guest('Paul')]);
    const first = service.send();
    await assert.rejects(service.send(), /déjà en cours/);
    await first;
  });
});
