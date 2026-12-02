import type { VendorCategoryKey, VendorStatus } from '../planner/planner-state.entity';

// Mirrors client/src/app/data/vendor-categories.ts (categories, statuses and
// `details` fields). Keep both files in sync by hand: VendorsService does not
// validate these values itself, only the MCP tools use this schema.

export interface VendorFieldDef {
  key: string;
  label: string;
  type: 'text' | 'textarea' | 'number' | 'date' | 'datetime' | 'boolean' | 'select';
  options?: { value: string; label: string }[];
  default?: string | number | boolean;
  hint?: string;
}

export interface VendorCategoryDef {
  key: VendorCategoryKey;
  label: string;
  fields: VendorFieldDef[];
}

export const VENDOR_STATUS_OPTIONS: { value: VendorStatus; label: string }[] = [
  { value: 'a-contacter', label: 'À contacter' },
  { value: 'contacte', label: 'Contacté' },
  { value: 'devis-demande', label: 'Devis demandé' },
  { value: 'devis-recu', label: 'Devis reçu' },
  { value: 'reserve', label: 'Réservé' },
  { value: 'acompte-paye', label: 'Acompte payé' },
  { value: 'solde-paye', label: 'Solde payé' },
  { value: 'ecarte', label: 'Écarté' },
];

export const VENDOR_CATEGORIES: VendorCategoryDef[] = [
  {
    key: 'traiteur',
    label: 'Traiteur',
    fields: [
      { key: 'cuisineStyle', label: 'Style de cuisine', type: 'text', default: '' },
      { key: 'pricePerGuest', label: 'Prix par invité (€)', type: 'number', default: 0 },
      { key: 'minGuests', label: 'Minimum invités', type: 'number', default: 0 },
      { key: 'maxGuests', label: 'Maximum invités', type: 'number', default: 0 },
      { key: 'tastingDate', label: 'Date dégustation', type: 'date', default: '' },
      { key: 'cocktailIncluded', label: 'Cocktail inclus', type: 'boolean', default: false },
      { key: 'brunchIncluded', label: 'Brunch inclus', type: 'boolean', default: false },
      { key: 'weddingCakeIncluded', label: 'Pièce montée incluse', type: 'boolean', default: false },
      { key: 'childMenu', label: 'Menu enfant', type: 'boolean', default: false },
      { key: 'vegetarianOption', label: 'Option végétarienne', type: 'boolean', default: false },
      { key: 'dietaryAccommodations', label: 'Régimes spéciaux', type: 'text', default: '', hint: 'Sans gluten, halal, casher…' },
      { key: 'serviceStaffIncluded', label: 'Personnel de service inclus', type: 'boolean', default: false },
      { key: 'serviceStaffCount', label: 'Nombre de serveurs', type: 'number', default: 0 },
      { key: 'beveragePackage', label: 'Forfait boissons', type: 'text', default: '' },
      { key: 'corkageFee', label: 'Droit de bouchon (€)', type: 'number', default: 0 },
    ],
  },
  {
    key: 'photographe',
    label: 'Photographe',
    fields: [
      { key: 'style', label: 'Style', type: 'text', default: '', hint: 'Reportage, posé, fine-art…' },
      { key: 'hoursCovered', label: 'Heures de couverture', type: 'number', default: 0 },
      { key: 'photographerCount', label: 'Nombre de photographes', type: 'number', default: 1 },
      { key: 'preWeddingShoot', label: 'Séance engagement', type: 'boolean', default: false },
      { key: 'editedPhotosCount', label: 'Photos retouchées', type: 'number', default: 0 },
      { key: 'rawPhotosIncluded', label: 'Photos brutes incluses', type: 'boolean', default: false },
      { key: 'albumIncluded', label: 'Album inclus', type: 'boolean', default: false },
      { key: 'albumDetails', label: 'Détails album', type: 'text', default: '' },
      { key: 'onlineGallery', label: 'Galerie en ligne', type: 'boolean', default: true },
      { key: 'usbDelivery', label: 'Livraison USB', type: 'boolean', default: false },
      { key: 'deliveryWeeks', label: 'Délai de livraison (semaines)', type: 'number', default: 0 },
      { key: 'travelFee', label: 'Frais de déplacement (€)', type: 'number', default: 0 },
    ],
  },
  {
    key: 'videaste',
    label: 'Vidéaste',
    fields: [
      { key: 'hoursCovered', label: 'Heures de couverture', type: 'number', default: 0 },
      { key: 'cameraCount', label: 'Nombre de caméras', type: 'number', default: 1 },
      { key: 'droneIncluded', label: 'Drone inclus', type: 'boolean', default: false },
      { key: 'fullCeremonyVideo', label: 'Cérémonie complète', type: 'boolean', default: false },
      { key: 'highlightReelMinutes', label: 'Durée du film (min)', type: 'number', default: 0 },
      { key: 'sameDayEdit', label: 'Montage same-day', type: 'boolean', default: false },
      { key: 'rawFootageIncluded', label: 'Rushes inclus', type: 'boolean', default: false },
      { key: 'deliveryFormat', label: 'Format de livraison', type: 'text', default: '' },
      { key: 'deliveryWeeks', label: 'Délai de livraison (semaines)', type: 'number', default: 0 },
      { key: 'travelFee', label: 'Frais de déplacement (€)', type: 'number', default: 0 },
    ],
  },
  {
    key: 'dj',
    label: 'DJ',
    fields: [
      { key: 'hoursOfPerformance', label: 'Heures de prestation', type: 'number', default: 0 },
      { key: 'setupTime', label: 'Installation', type: 'text', default: '', hint: '"1h avant"' },
      { key: 'equipmentIncluded', label: 'Équipement inclus', type: 'textarea', default: '' },
      { key: 'micsForSpeeches', label: 'Micros pour discours', type: 'number', default: 0 },
      { key: 'backupEquipment', label: 'Matériel de secours', type: 'boolean', default: false },
      { key: 'mcServices', label: 'Animation / MC', type: 'boolean', default: false },
      { key: 'playlistCollaboration', label: 'Playlist collaborative', type: 'boolean', default: false },
      { key: 'genres', label: 'Genres musicaux', type: 'text', default: '' },
      { key: 'partyEndTime', label: 'Heure de fin', type: 'text', default: '', hint: 'ex. 02:00' },
    ],
  },
  {
    key: 'musique',
    label: 'Musique live',
    fields: [
      { key: 'ensembleType', label: "Type d'ensemble", type: 'text', default: '', hint: 'Quatuor, orchestre, soliste…' },
      { key: 'musicianCount', label: 'Nombre de musiciens', type: 'number', default: 1 },
      { key: 'hoursOfPerformance', label: 'Heures de prestation', type: 'number', default: 0 },
      { key: 'forCeremony', label: 'Pour la cérémonie', type: 'boolean', default: false },
      { key: 'forCocktail', label: 'Pour le cocktail', type: 'boolean', default: false },
      { key: 'forDinner', label: 'Pour le dîner', type: 'boolean', default: false },
      { key: 'repertoire', label: 'Répertoire', type: 'textarea', default: '' },
      { key: 'equipmentProvided', label: 'Équipement fourni', type: 'boolean', default: false },
    ],
  },
  {
    key: 'fleuriste',
    label: 'Fleuriste',
    fields: [
      { key: 'bouquetMariee', label: 'Bouquet de la mariée', type: 'boolean', default: false },
      { key: 'bouquetDemoiselles', label: "Bouquets demoiselles d'honneur", type: 'number', default: 0 },
      { key: 'boutonnieres', label: 'Boutonnières', type: 'number', default: 0 },
      { key: 'centerpiecesCount', label: 'Centres de table', type: 'number', default: 0 },
      { key: 'ceremonyArch', label: 'Arche de cérémonie', type: 'boolean', default: false },
      { key: 'petalsForAisle', label: 'Pétales allée', type: 'boolean', default: false },
      { key: 'palette', label: 'Palette', type: 'text', default: '' },
      { key: 'flowerTypes', label: 'Types de fleurs', type: 'textarea', default: '' },
      { key: 'deliveryIncluded', label: 'Livraison incluse', type: 'boolean', default: false },
      { key: 'setupIncluded', label: 'Installation incluse', type: 'boolean', default: false },
      { key: 'cleanupIncluded', label: 'Nettoyage inclus', type: 'boolean', default: false },
      { key: 'rentalItems', label: 'Éléments en location', type: 'text', default: '', hint: 'Vases, supports, chandeliers…' },
    ],
  },
  {
    key: 'location-vaisselle',
    label: 'Location de vaisselle',
    fields: [
      { key: 'placeSettings', label: 'Couverts (nombre)', type: 'number', default: 0 },
      { key: 'collection', label: 'Gamme / collection', type: 'text', default: '' },
      { key: 'platesIncluded', label: 'Assiettes', type: 'boolean', default: true },
      { key: 'glassesIncluded', label: 'Verres', type: 'boolean', default: true },
      { key: 'cutleryIncluded', label: 'Couverts', type: 'boolean', default: true },
      { key: 'napkinsIncluded', label: 'Serviettes', type: 'boolean', default: false },
      { key: 'napkinColor', label: 'Couleur serviettes', type: 'text', default: '' },
      { key: 'tableclothsIncluded', label: 'Nappes', type: 'boolean', default: false },
      { key: 'tableclothColor', label: 'Couleur nappes', type: 'text', default: '' },
      { key: 'deliveryIncluded', label: 'Livraison incluse', type: 'boolean', default: false },
      { key: 'pickupIncluded', label: 'Reprise incluse', type: 'boolean', default: false },
      { key: 'cleaningIncluded', label: 'Vaisselle propre rendue', type: 'boolean', default: false },
      { key: 'breakageDeposit', label: 'Caution casse (€)', type: 'number', default: 0 },
    ],
  },
  {
    key: 'decoration',
    label: 'Décoration',
    fields: [
      { key: 'theme', label: 'Thème', type: 'text', default: '' },
      { key: 'itemsProvided', label: 'Éléments fournis', type: 'textarea', default: '' },
      { key: 'rentalVsPurchase', label: 'Mode', type: 'select', default: 'location', options: [
        { value: 'location', label: 'Location' },
        { value: 'achat', label: 'Achat' },
        { value: 'mixte', label: 'Mixte' },
      ]},
      { key: 'setupIncluded', label: 'Installation incluse', type: 'boolean', default: false },
      { key: 'breakdownIncluded', label: 'Démontage inclus', type: 'boolean', default: false },
      { key: 'storageBetweenEvents', label: 'Stockage entre événements', type: 'boolean', default: false },
      { key: 'insuranceRequired', label: 'Assurance demandée', type: 'boolean', default: false },
    ],
  },
  {
    key: 'coiffure-maquillage',
    label: 'Coiffure & Maquillage',
    fields: [
      { key: 'serviceType', label: 'Prestation', type: 'select', default: 'les-deux', options: [
        { value: 'coiffure', label: 'Coiffure' },
        { value: 'maquillage', label: 'Maquillage' },
        { value: 'les-deux', label: 'Les deux' },
      ]},
      { key: 'trialDate', label: 'Date essai', type: 'date', default: '' },
      { key: 'trialIncluded', label: 'Essai inclus', type: 'boolean', default: false },
      { key: 'peopleCount', label: 'Personnes prises en charge', type: 'number', default: 1 },
      { key: 'travelsToVenue', label: 'Se déplace au lieu', type: 'boolean', default: false },
      { key: 'touchUpsDuringDay', label: 'Retouches dans la journée', type: 'boolean', default: false },
      { key: 'hypoallergenicProducts', label: 'Produits hypoallergéniques', type: 'boolean', default: false },
      { key: 'productsBrand', label: 'Marques utilisées', type: 'text', default: '' },
      { key: 'arrivalTime', label: "Heure d'arrivée", type: 'text', default: '' },
    ],
  },
  {
    key: 'voiture',
    label: 'Voiture',
    fields: [
      { key: 'vehicleModel', label: 'Modèle', type: 'text', default: '' },
      { key: 'vehicleYear', label: 'Année', type: 'number', default: 0 },
      { key: 'vehicleCount', label: 'Nombre de véhicules', type: 'number', default: 1 },
      { key: 'driverIncluded', label: 'Chauffeur inclus', type: 'boolean', default: false },
      { key: 'decorationIncluded', label: 'Décoration incluse', type: 'boolean', default: false },
      { key: 'hoursIncluded', label: 'Heures incluses', type: 'number', default: 0 },
      { key: 'itinerary', label: 'Itinéraire', type: 'textarea', default: '' },
      { key: 'pickupTime', label: 'Heure de prise en charge', type: 'text', default: '' },
      { key: 'withChampagne', label: 'Champagne à bord', type: 'boolean', default: false },
    ],
  },
  {
    key: 'officiant',
    label: 'Officiant',
    fields: [
      { key: 'ceremonyType', label: 'Type de cérémonie', type: 'select', default: 'laique', options: [
        { value: 'civile', label: 'Civile' },
        { value: 'religieuse', label: 'Religieuse' },
        { value: 'laique', label: 'Laïque' },
        { value: 'spirituelle', label: 'Spirituelle' },
      ]},
      { key: 'rehearsalIncluded', label: 'Répétition incluse', type: 'boolean', default: false },
      { key: 'rehearsalDate', label: 'Date répétition', type: 'date', default: '' },
      { key: 'preMeetings', label: 'Rendez-vous préparatoires', type: 'number', default: 0 },
      { key: 'ceremonyDurationMinutes', label: 'Durée cérémonie (min)', type: 'number', default: 0 },
      { key: 'customVows', label: 'Vœux personnalisés', type: 'boolean', default: false },
      { key: 'scenarioPersonalized', label: 'Scénario personnalisé', type: 'boolean', default: false },
      { key: 'multilingual', label: 'Multilingue', type: 'boolean', default: false },
      { key: 'languages', label: 'Langues', type: 'text', default: '' },
      { key: 'soundSystemProvided', label: 'Sono fournie', type: 'boolean', default: false },
    ],
  },
];


export const VENDOR_STATUS_ORDER: VendorStatus[] = VENDOR_STATUS_OPTIONS.map(status => status.value);

export const getVendorCategoryDef = (key: string): VendorCategoryDef | undefined =>
  VENDOR_CATEGORIES.find(category => category.key === key);

const DATE = /^\d{4}-\d{2}-\d{2}$/;

const isRealIsoDate = (value: string): boolean => {
  if (!DATE.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  const parsed = new Date(Date.UTC(year, month - 1, day));
  return parsed.getUTCFullYear() === year
    && parsed.getUTCMonth() === month - 1
    && parsed.getUTCDate() === day;
};

/** Returns the French error messages for `details` values that do not match the category schema. */
export const validateVendorDetails = (category: string, details: Record<string, unknown>): string[] => {
  const def = getVendorCategoryDef(category);
  if (!def) return [`Catégorie inconnue : ${category}.`];
  const errors: string[] = [];
  for (const [key, value] of Object.entries(details)) {
    const field = def.fields.find(candidate => candidate.key === key);
    if (!field) {
      errors.push(`Champ de détails inconnu pour ${category} : ${key}.`);
      continue;
    }
    switch (field.type) {
      case 'number':
        if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) errors.push(`${key} : nombre positif ou nul attendu.`);
        break;
      case 'boolean':
        if (typeof value !== 'boolean') errors.push(`${key} : booléen attendu.`);
        break;
      case 'select':
        if (typeof value !== 'string' || !field.options?.some(option => option.value === value)) {
          errors.push(`${key} : valeur attendue parmi ${(field.options ?? []).map(option => option.value).join(', ')}.`);
        }
        break;
      case 'date':
        if (typeof value !== 'string' || (value !== '' && !isRealIsoDate(value))) errors.push(`${key} : date AAAA-MM-JJ attendue.`);
        break;
      default:
        if (typeof value !== 'string' || value.length > 2000) errors.push(`${key} : texte de 2000 caractères maximum attendu.`);
    }
  }
  return errors;
};
