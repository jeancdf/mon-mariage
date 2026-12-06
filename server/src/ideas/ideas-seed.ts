import { IdeaCategory } from './idea.entity';

/** The "Idée" list of the planning spreadsheet, created once when the board is first opened. */
export const IDEAS_SEED: { category: IdeaCategory; title: string; note: string; colors?: string[] }[] = [
  { category: 'univers', title: 'Tournesol', note: 'Notre fleur.' },
  { category: 'univers', title: 'Bleu clair et jaune chaud', note: 'Nos couleurs.', colors: ['#a9c9e2', '#e9b444'] },
  { category: 'accueil', title: 'Panneaux dans l’allée d’Escayrac', note: 'Des pancartes avec nos têtes pour dire que c’est bien là : « un peu plus près », « encore »…' },
  { category: 'soiree', title: 'Pieds dans la piscine', note: 'Des serviettes pliées en rond pour que les invités s’assoient au bord de la piscine, les pieds dans l’eau, pendant le cocktail.' },
  { category: 'cadeaux', title: 'Cadeau invité : un livre avec ex-libris', note: 'Faire un ex-libris de notre mariage à glisser dans chaque livre.' },
  { category: 'accueil', title: 'Monsieur et Madame', note: 'Avec la personne et un objet significatif (comme le panneau Marrakech).' },
  { category: 'cadeaux', title: 'Livre d’or en photos', note: 'Mettre des photos de nous et faire signer au dos.' },
  { category: 'soiree', title: 'Lancer de bouquet', note: 'Lancer mixte, ou le donner à mamie.' },
  { category: 'soiree', title: 'Discours d’Alice et Jean', note: '' },
  { category: 'soiree', title: 'Entrée des capitaines de table', note: 'Ils entrent dans la tente avant nous, avec les brassards donnés pendant le cocktail.' },
  { category: 'pense', title: 'Faux cils', note: 'En mettre pour éviter les larmes.' },
  { category: 'pense', title: 'Traiteur du buffet', note: 'Attention, il douille.' },
];
