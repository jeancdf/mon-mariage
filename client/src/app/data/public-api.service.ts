import { Injectable, inject } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import { EventKey, Rsvp } from './types';

export interface PublicSiteEvent {
  key: EventKey;
  label: string;
}

export interface PublicSiteInfo {
  coupleNames: string[];
  weddingDate: string;
  weddingPlace: string;
  timeZone: string;
  daysRemaining: number;
  events: PublicSiteEvent[];
}

/** Venue and stay dates ("YYYY-MM-DD", '' while unknown) shown on the public civil page. */
export interface PublicCivilVenue {
  name: string;
  address: string;
  startsOn: string;
  endsOn: string;
  /** "Mairie de Villeneuve-sur-Yonne", or '' while unknown. */
  townHall: string;
  /** "HH:mm", or ''. */
  ceremonyTime: string;
  /** Start of the cocktail at the venue, "HH:mm", or ''. */
  cocktailTime: string;
  /** Last day to answer, "YYYY-MM-DD", or ''. */
  rsvpDeadline: string;
}

/** A room where the household sleeps during the civil weekend; photoUrl is served only to that household. */
export interface PublicCivilRoom {
  name: string;
  building: string;
  floor: string;
  photoUrl: string | null;
}

export interface PublicRsvpPerson {
  id: string;
  name: string;
  /** What the invitation calls them; '' when unknown (an unnamed +1). */
  firstName: string;
  kind: 'guest' | 'plusOne' | 'kid';
  rsvp: Rsvp;
  civilRsvp: Rsvp;
}

export interface PublicRsvpHousehold {
  guestId: string;
  invitedReligious: boolean;
  invitedCivil: boolean;
  people: PublicRsvpPerson[];
  events: EventKey[];
  dietary: string;
  transport: string;
  needsHousing: boolean;
  arrivalDate: string;
}

/** Fields left out keep their saved value. */
export interface PublicRsvpPayload {
  people: { id: string; rsvp: Rsvp; civilRsvp?: Rsvp }[];
  events?: EventKey[];
  dietary?: string;
  transport?: string;
  needsHousing?: boolean;
  arrivalDate?: string;
}

@Injectable({ providedIn: 'root' })
export class PublicApiService {
  private readonly http = inject(HttpClient);

  loadSite(): Promise<PublicSiteInfo> {
    return firstValueFrom(this.http.get<PublicSiteInfo>('/api/public/site'));
  }

  loadCivilVenue(): Promise<PublicCivilVenue> {
    return firstValueFrom(this.http.get<PublicCivilVenue>('/api/public/civil'));
  }

  loadCivilInvitation(token: string): Promise<{ rooms: PublicCivilRoom[] }> {
    return firstValueFrom(this.http.get<{ rooms: PublicCivilRoom[] }>(`/api/public/rsvp/${encodeURIComponent(token)}/civil`));
  }

  loadHousehold(token: string): Promise<PublicRsvpHousehold> {
    return firstValueFrom(this.http.get<PublicRsvpHousehold>(`/api/public/rsvp/${encodeURIComponent(token)}`));
  }

  submitHousehold(token: string, payload: PublicRsvpPayload): Promise<PublicRsvpHousehold> {
    return firstValueFrom(this.http.put<PublicRsvpHousehold>(`/api/public/rsvp/${encodeURIComponent(token)}`, payload));
  }
}
