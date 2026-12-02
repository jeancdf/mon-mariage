import * as XLSX from 'xlsx';
import { exportGuestRows, importPayload, parseGuestRows, parseGuestWorkbook, previewGuestImport } from './guest-import';
import { allGuestPeople, emptyGuest } from '../../shared/wedding-utils';
import { createDemoDataset } from '../../demo/demo-data';

const family = () => ({ ...emptyGuest(), id: 'household', firstName: 'Marie Claire', lastName: 'Du Pont',
  email: 'marie@example.fr', organizationRole: 'sibling' as const, hasPlusOne: true, plusOneName: '',
  rsvp: 'confirmed' as const, plusOneRsvp: 'declined' as const, needsHousing: true,
  kids: [{ id: 'child', name: 'Léa', age: 0, rsvp: 'pending' as const }], events: [], notes: 'Une note',
});

describe('Guest workbook', () => {
  it('preserves every effective RSVP when exporting and importing legacy families', () => {
    const guests = createDemoDataset().guests;
    const exported = exportGuestRows(guests);
    const parsed = parseGuestRows([Object.keys(exported[0]), ...exported.map(Object.values)]).guests;
    const imported = previewGuestImport(parsed, guests).map(row => ({ ...guests.find(g => g.id === row.targetId)!, ...importPayload(row, guests) }));
    expect(allGuestPeople(imported)).toEqual(allGuestPeople(guests));
  });
  it('round trips stable IDs, compound names, unnamed +1, age zero and individual RSVP', () => {
    const guest = family();
    const exported = exportGuestRows([guest])[0];
    const parsed = parseGuestRows([Object.keys(exported), Object.values(exported)]).guests;
    const preview = previewGuestImport(parsed, [guest]);
    expect(preview[0].targetId).toBe(guest.id);
    expect(importPayload(preview[0], [guest])).toMatchObject({
      id: guest.id, firstName: 'Marie Claire', lastName: 'Du Pont', kids: guest.kids,
      hasPlusOne: true, plusOneName: '', plusOneRsvp: 'declined', needsHousing: true, events: [], organizationRole: 'sibling',
    });
    expect('inviteToken' in exported).toBe(false);
  });

  it('does not clear absent columns and asks to resolve same-name households', () => {
    const guest = family();
    const rows = parseGuestRows([['Prénom', 'Nom'], ['Marie Claire', 'Du Pont']]).guests;
    const preview = previewGuestImport(rows, [guest]);
    expect(preview[0].targetId).toBe('unresolved');
    preview[0].targetId = guest.id;
    expect(importPayload(preview[0], [guest])).toEqual({ id: 'household', firstName: 'Marie Claire', lastName: 'Du Pont' });
  });

  it('preserves child identity and RSVP for legacy columns matched to a household', () => {
    const guest = family();
    const rows = parseGuestRows([['Prénom', 'Nom', 'Enfants'], ['Marie Claire', 'Du Pont', 'Léa (0 ans)']]).guests;
    expect(importPayload({ guest: rows[0], targetId: guest.id }, [guest]).kids).toEqual([{ ...guest.kids[0], age: '0' }]);
  });

  it('does not silently pick one household when an email is ambiguous', () => {
    const a = family();
    const { id: _id, ...row } = a;
    expect(previewGuestImport([row], [a, { ...a, id: 'other' }])[0].targetId).toBe('unresolved');
  });

  it('rejects malformed child JSON with sheet and row location', () => {
    expect(() => parseGuestRows([['Prénom', 'Enfants JSON'], ['Jean', '{bad}']], 'Famille')).toThrow(/Famille, ligne 2/);
  });

  it('imports all sheets in a workbook and skips non-guest sheets when at least one valid sheet exists', async () => {
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([['Notice'], ['Lisez-moi']]), 'Notice');
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([['Prénom', 'Nom'], ['Alice', 'Un']]), 'Feuille1');
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([['Prénom', 'Nom'], ['Bob', 'Deux']]), 'Feuille2');
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([['Prénom', 'Nom'], ['Chloé', 'Trois']]), 'Feuille3');
    const file = new File([XLSX.write(workbook, { type: 'array', bookType: 'xlsx' })], 'invites.xlsx');

    const result = await parseGuestWorkbook(file);
    expect(result.guests.map(g => g.firstName)).toEqual(['Alice', 'Bob', 'Chloé']);
  });

  it('throws when no sheet has required name columns', async () => {
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([['Colonne'], ['Valeur']]), 'Feuille1');
    const file = new File([XLSX.write(workbook, { type: 'array', bookType: 'xlsx' })], 'invalid.xlsx');

    await expect(parseGuestWorkbook(file)).rejects.toThrow(/colonne Prénom ou Nom complet manquante/);
  });

  it('strips child IDs when importing an exported row as a new household', () => {
    const guest = family();
    const exported = exportGuestRows([guest])[0];
    const parsed = parseGuestRows([Object.keys(exported), Object.values(exported)]).guests;
    const payload = importPayload({ guest: parsed[0], targetId: 'new' }, [guest]);
    expect(payload.kids).toEqual([{ id: '', name: 'Léa', age: 0, rsvp: 'pending' }]);
  });

  it('omits blank rsvp, plusOneRsvp and Enfants JSON cells when merging into an existing household', () => {
    const guest = family();
    const rows = parseGuestRows([
      ['Prénom', 'Nom', 'RSVP', 'RSVP accompagnateur', 'Enfants JSON'],
      ['Marie Claire', 'Du Pont', '', '', ''],
    ]).guests;
    const payload = importPayload({ guest: rows[0], targetId: guest.id }, [guest]);
    expect(payload).toEqual({ id: guest.id, firstName: 'Marie Claire', lastName: 'Du Pont' });
    expect('rsvp' in payload).toBe(false);
    expect('plusOneRsvp' in payload).toBe(false);
    expect('kids' in payload).toBe(false);
  });

  it('ignores empty segments and trailing commas in Événements', () => {
    const rows = parseGuestRows([['Prénom', 'Nom', 'Événements'], ['Jean', 'Test', 'Cérémonie, , ']]).guests;
    expect(rows[0].events).toEqual(['ceremony']);
  });
});
