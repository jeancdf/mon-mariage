import { BedType } from '../planner/planner-state.entity';
import { CivilAmbiance } from './civil-room.entity';

/**
 * Starting point created once, when the venue table is empty, from the venue's
 * public listings and its room plan. Everything stays editable from the page.
 */
export const CIVIL_VENUE_SEED = {
  name: 'La Tuilerie de Talouan',
  address: 'La Fosse Rouge, Hameau de Talouan, 89500 Villeneuve-sur-Yonne',
  notes: [
    'Deux maisons de maître 4 étoiles, Prairie et Forêt : 11 chambres avec salle de bain et toilettes, plus deux salons avec canapé-lit, 31 couchages.',
    'Quatre chalets en bois, chacun avec un lit double, une salle de bain et des toilettes.',
    'Maison de la Prairie : hammam au rez-de-chaussée.',
    'Linge de lit et serviettes fournis, ménage de fin de séjour inclus. Parking sur place. Location de 2 nuits minimum.',
    'Accès : 1 h 30 de Paris. Gares de Villeneuve-sur-Yonne (5 min) et de Sens (20 min).',
    'À compléter : horaires d’arrivée et de départ, remise des clés.',
  ].join('\n'),
};

type SeedRoom = { building: string; name: string; floor: string; bedType: BedType; beds: number; bedding: string; ambiance: CivilAmbiance };
const room = (building: string, floor: string, name: string, bedType: BedType, beds: number, bedding: string, ambiance: CivilAmbiance): SeedRoom =>
  ({ building, floor, name, bedType, beds, bedding, ambiance });

/** Capacity is beds × (2 for double); bedding keeps the plan's exact wording. Ambiance comes from the organisers' visit notes. */
export const CIVIL_ROOMS_SEED: SeedRoom[] = [
  room('Maison de la Prairie', 'Rez-de-chaussée', 'Suite Bien-être', 'single', 2, '2 lits simples séparés par un mur', 'bruyante'),
  room('Maison de la Prairie', '1er étage', 'Sous le pommier', 'double', 2, '1 ou 2 lits doubles, ou 4 lits simples', 'calme'),
  room('Maison de la Prairie', '1er étage', 'Dame Bouleau', 'single', 3, '1 lit double + 1 lit simple', 'calme'),
  room('Maison de la Prairie', '2e étage', 'Nid de Mésange', 'single', 3, '1 lit double + 1 lit simple, ou 3 lits simples', 'calme'),
  room('Maison de la Prairie', '2e étage', 'Salamandre', 'double', 1, '1 lit double ou 2 lits simples', 'calme'),
  room('Maison de la Forêt', 'Rez-de-chaussée', 'Chambre extra', 'single', 1, '1 lit simple, douche et toilettes', 'bruyante'),
  room('Maison de la Forêt', 'Rez-de-chaussée', 'Noble Frêne', 'double', 1, '1 lit double ou 2 lits simples', 'bruyante'),
  room('Maison de la Forêt', 'Palier bois', 'Fougère', 'double', 1, '1 lit double ou 2 lits simples', 'calme'),
  room('Maison de la Forêt', 'Palier bois', 'Grand Chêne', 'single', 3, '1 lit double + 1 lit simple, ou 3 lits simples', 'calme'),
  room('Maison de la Forêt', 'Palier bois', 'Salon Canopée', 'double', 1, '1 canapé-lit pour 2', 'passage'),
  room('Maison de la Forêt', 'Palier pierre', 'Chouette Hulotte', 'single', 3, '1 lit double + 1 lit simple', 'passage'),
  room('Maison de la Forêt', 'Palier pierre', 'Petit Grenier', 'single', 2, '2 lits simples ou 1 lit double', 'calme'),
  room('Maison de la Forêt', 'Palier pierre', 'Salon Sainte-Angélique des Bois', 'double', 1, '1 canapé-lit pour 2', 'passage'),
  room('Chalets', '', 'Cerisier', 'double', 1, '1 lit double', 'calme'),
  room('Chalets', '', 'Figuier', 'double', 1, '1 lit double', 'calme'),
  room('Chalets', '', 'Mare aux fées', 'double', 1, '1 lit double', 'calme'),
  room('Chalets', '', 'Four de tuilier', 'double', 1, '1 lit double', 'calme'),
];
