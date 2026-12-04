import { Component, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { PublicApiService, PublicSiteInfo } from '../../data/public-api.service';
import { PublicThemeService } from './public-theme.service';
import { PublicThemeToggleComponent } from './public-theme-toggle.component';

export interface WeekendItem {
  title: string;
  detail: string;
  mapsUrl?: string;
}

export interface WeekendDay {
  offset: number;
  title: string;
  main?: boolean;
  items: WeekendItem[];
}

export interface ScaleStop {
  label: string;
  drive: string;
  minutes: number;
  below: boolean;
}

const CHURCH_MAPS_URL =
  'https://www.google.com/maps/search/?api=1&query=5+Pl.+de+la+Halle+aux+Grains,+46800+Montcuq-en-Quercy-Blanc';
const CASTLE_MAPS_URL =
  'https://www.google.com/maps/search/?api=1&query=250+Chem.+du+Ch%C3%A2teau+d%27Escayrac,+46800+Lendou-en-Quercy';

export interface LotSpot {
  title: string;
  photo: string;
  driveLabel: string;
  blurb: string;
  mapsUrl: string;
}

@Component({
  selector: 'app-public-home',
  standalone: true,
  imports: [RouterLink, PublicThemeToggleComponent],
  templateUrl: './public-home.component.html',
})
export class PublicHomeComponent {
  private readonly api = inject(PublicApiService);
  readonly publicTheme = inject(PublicThemeService);
  readonly site = signal<PublicSiteInfo | null>(null);
  readonly error = signal('');
  readonly loading = signal(true);
  readonly lotOpen = signal(false);

  private readonly weekendDays: WeekendDay[] = [
    {
      offset: -1,
      title: 'Arrivées',
      items: [
        { title: 'Installation', detail: 'Dans les logements autour du château' },
        { title: 'Petit marché d’été', detail: 'Place de Montcuq, le jeudi en été' },
        { title: 'Répétition', detail: 'Pour les proches concernés' },
      ],
    },
    {
      offset: 0,
      title: 'Le mariage',
      main: true,
      items: [
        { title: '14h30 · Cérémonie', detail: 'Église de Montcuq', mapsUrl: CHURCH_MAPS_URL },
        { title: 'Cocktail', detail: 'Château d’Escayrac', mapsUrl: CASTLE_MAPS_URL },
        { title: 'Dîner et soirée', detail: 'Château d’Escayrac' },
      ],
    },
    {
      offset: 1,
      title: 'Lendemain',
      items: [
        { title: 'Baignade', detail: 'Lac de Montcuq, à 10 min' },
        { title: 'Canoë sur le Lot', detail: 'Départs vers Bouziès, à 50 min' },
        { title: 'Saint-Cirq-Lapopie', detail: 'Village perché, à 55 min' },
      ],
    },
    {
      offset: 2,
      title: 'Départs',
      items: [
        { title: 'Marché de Montcuq', detail: 'Le dimanche matin, un des plus beaux du Lot' },
        { title: 'Malbec à emporter', detail: 'Des vignerons vendent au marché' },
      ],
    },
  ];

  readonly scaleStops: ScaleStop[] = [
    { label: 'Lac', drive: '10 min', minutes: 10, below: false },
    { label: 'Golf', drive: '15 min', minutes: 15, below: true },
    { label: 'Cahors', drive: '35 min', minutes: 35, below: false },
    { label: 'Canoë', drive: '50 min', minutes: 50, below: true },
    { label: 'Saint-Cirq', drive: '55 min', minutes: 55, below: false },
    { label: 'Rocamadour', drive: '1 h 30', minutes: 90, below: true },
    { label: 'Padirac', drive: '1 h 35', minutes: 95, below: false },
  ];

  readonly scaleLabel = `Temps en voiture depuis l’église : ${this.scaleStops
    .map(stop => `${stop.label} ${stop.drive}`)
    .join(', ')}`;

  readonly lotSpots: LotSpot[] = [
    {
      title: 'Montcuq',
      photo: '/lot/montcuq.jpg',
      driveLabel: 'sur place',
      blurb: 'Le village de la cérémonie, sa tour et ses cafés. Un détour tout près, le temps d’un café sur la place.',
      mapsUrl: 'https://www.google.com/maps/search/?api=1&query=Montcuq-en-Quercy-Blanc',
    },
    {
      title: 'Marché de Montcuq',
      photo: '/lot/marche.jpg',
      driveLabel: 'sur place',
      blurb: 'Tous les dimanches matin sur la place, un des plus beaux marchés du Lot. En été, un petit marché le jeudi aussi.',
      mapsUrl: 'https://www.google.com/maps/search/?api=1&query=Place+de+la+République,+46800+Montcuq-en-Quercy-Blanc',
    },
    {
      title: 'Padel de Montcuq',
      photo: '/lot/padel.jpg',
      driveLabel: '5 min',
      blurb: 'Un court en extérieur au complexe sportif, à deux pas du village. Idéal pour un match entre amis.',
      mapsUrl: 'https://www.google.com/maps/search/?api=1&query=Complexe+sportif+Belle+Dent,+Montcuq-en-Quercy-Blanc',
    },
    {
      title: 'Accrobranche',
      photo: '/lot/accrobranche.jpg',
      driveLabel: '30 min',
      blurb: 'Parcours dans les arbres au Cap Nature de Pradines, au bord du Lot. Tyroliennes et ponts de singe, dès 2 ans. Réservation conseillée.',
      mapsUrl: 'https://www.google.com/maps/search/?api=1&query=Cap+Nature,+Chemin+de+l%27Ile,+46090+Pradines',
    },
    {
      title: 'Lac de Montcuq',
      photo: '/lot/lac-montcuq.jpg',
      driveLabel: '10 min',
      blurb: 'Baignade et balade au bord de l’eau. Un coin calme pour se poser entre deux visites.',
      mapsUrl: 'https://www.google.com/maps/search/?api=1&query=Lac+de+Montcuq',
    },
    {
      title: 'Golf des Roucous',
      photo: '/lot/golf.jpg',
      driveLabel: '15 min',
      blurb: 'Parcours 9 trous vallonné au cœur du Quercy Blanc, à Sauveterre. Ouvert toute l’année, practice et club-house sur place.',
      mapsUrl: 'https://www.google.com/maps/search/?api=1&query=Golf+des+Roucous,+Sauveterre',
    },
    {
      title: 'Dégustations',
      photo: '/lot/degustation.jpg',
      driveLabel: '15 min',
      blurb: 'Caves et domaines autour de Montcuq pour goûter le malbec de Cahors. Plusieurs vignerons vendent aussi au marché du dimanche.',
      mapsUrl: 'https://www.google.com/maps/search/?api=1&query=Clos+Siguier,+Bagat-en-Quercy',
    },
    {
      title: 'Rocamadour',
      photo: '/lot/rocamadour.jpg',
      driveLabel: '1 h 30',
      blurb: 'Cité médiévale accrochée à la falaise, haut lieu de pèlerinage. Un panorama unique sur le Quercy.',
      mapsUrl: 'https://www.google.com/maps/search/?api=1&query=Rocamadour',
    },
    {
      title: 'Cahors et le Pont Valentré',
      photo: '/lot/pont-valentre.jpg',
      driveLabel: '35 min',
      blurb: 'La cité médiévale et son pont fortifié. Idéal pour une balade en ville et un verre de malbec.',
      mapsUrl: 'https://www.google.com/maps/search/?api=1&query=Pont+Valentré,+Cahors',
    },
    {
      title: 'Canoë sur le Lot',
      photo: '/lot/riviere-lot.jpg',
      driveLabel: '50 min',
      blurb: 'Descente de la rivière entre falaises et villages, avec des départs vers Bouziès ou Saint-Cirq-Lapopie.',
      mapsUrl: 'https://www.google.com/maps/search/?api=1&query=Bouziès',
    },
    {
      title: 'Saint-Cirq-Lapopie',
      photo: '/lot/saint-cirq.jpg',
      driveLabel: '55 min',
      blurb: 'Village perché au-dessus du Lot, classé parmi les plus beaux de France.',
      mapsUrl: 'https://www.google.com/maps/search/?api=1&query=Saint-Cirq-Lapopie',
    },
    {
      title: 'Vignoble de Cahors',
      photo: '/lot/vignoble.jpg',
      driveLabel: '30 min',
      blurb: 'Les coteaux du malbec autour de Cahors : caves, paysages et dégustations.',
      mapsUrl: 'https://www.google.com/maps/search/?api=1&query=Vignoble+de+Cahors',
    },
    {
      title: 'Gouffre de Padirac',
      photo: '/lot/padirac.jpg',
      driveLabel: '1 h 35',
      blurb: 'Descente en bateau dans une rivière souterraine, sous un gouffre de 103 mètres. Pensez à réserver en haute saison.',
      mapsUrl: 'https://www.google.com/maps/search/?api=1&query=Gouffre+de+Padirac',
    },
  ];

  readonly coupleLabel = computed(() => {
    const names = this.site()?.coupleNames ?? [];
    if (names.length >= 2) return `${names[0]} & ${names[1]}`;
    if (names.length === 1) return names[0];
    return '';
  });

  readonly dateLabel = computed(() => {
    const date = this.site()?.weddingDate;
    if (!date) return '';
    return new Intl.DateTimeFormat('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
      .format(new Date(`${date}T12:00:00`));
  });

  readonly weekend = computed(() => {
    const date = this.site()?.weddingDate;
    const format = new Intl.DateTimeFormat('fr-FR', { weekday: 'long', day: 'numeric' });
    return this.weekendDays.map(day => {
      if (!date) return { ...day, dateLabel: '' };
      const label = format.format(this.shiftDate(date, day.offset));
      return { ...day, dateLabel: label.charAt(0).toUpperCase() + label.slice(1) };
    });
  });

  readonly weekendLabel = computed(() => {
    const date = this.site()?.weddingDate;
    if (!date) return '';
    const start = this.shiftDate(date, -1);
    const end = this.shiftDate(date, 2);
    const endLabel = new Intl.DateTimeFormat('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' }).format(end);
    if (start.getMonth() === end.getMonth()) return `${start.getDate()} — ${endLabel}`;
    const startLabel = new Intl.DateTimeFormat('fr-FR', { day: 'numeric', month: 'long' }).format(start);
    return `${startLabel} — ${endLabel}`;
  });

  constructor() {
    void this.load();
  }

  hideBrokenPhoto(event: Event): void {
    const img = event.target as HTMLImageElement | null;
    if (img) img.hidden = true;
  }

  private shiftDate(isoDate: string, days: number): Date {
    const date = new Date(`${isoDate}T12:00:00`);
    date.setDate(date.getDate() + days);
    return date;
  }

  private async load(): Promise<void> {
    this.loading.set(true);
    try {
      this.site.set(await this.api.loadSite());
      this.error.set('');
    } catch {
      this.error.set('Impossible de charger les informations du mariage.');
    } finally {
      this.loading.set(false);
    }
  }
}
