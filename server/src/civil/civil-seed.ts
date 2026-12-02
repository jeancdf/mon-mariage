import { BedType } from '../planner/planner-state.entity';

/**
 * Starting point created once, when the venue table is empty. Built from the venue's
 * public listings; the detailed room plan is not known yet, so rooms stay editable.
 */
export const CIVIL_VENUE_SEED = {
  name: 'La Tuilerie de Talouan',
  address: 'La Fosse Rouge, Hameau de Talouan, 89500 Villeneuve-sur-Yonne',
  notes: [
    'Deux maisons de maître 4 étoiles (Prairie et Forêt) : 11 chambres de 1 à 4 places, chacune avec salle de bain et toilettes privatives, 31 couchages au maximum.',
    'Quatre nano-maisons en bois de 15 m², chacune avec une chambre double, une salle d’eau, une kitchenette et une terrasse.',
    'Linge de lit et serviettes fournis, ménage de fin de séjour inclus. Parking sur place. Location de 2 nuits minimum.',
    'Accès : 1 h 30 de Paris. Gares de Villeneuve-sur-Yonne (5 min) et de Sens (20 min).',
    'À compléter avec le plan des chambres : maison et étage de chaque chambre, lits, horaires d’arrivée et de départ.',
  ].join('\n'),
};

export const CIVIL_ROOMS_SEED: { building: string; name: string; floor: string; bedType: BedType; beds: number }[] = [
  ...Array.from({ length: 11 }, (_, index) => ({
    building: 'Maisons Prairie et Forêt', name: `Chambre ${index + 1}`, floor: '', bedType: 'double' as BedType, beds: 1,
  })),
  ...Array.from({ length: 4 }, (_, index) => ({
    building: 'Nano-maisons', name: `Nano-maison ${index + 1}`, floor: '', bedType: 'double' as BedType, beds: 1,
  })),
];
