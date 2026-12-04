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
}

export interface PublicRsvpPerson {
  id: string;
  name: string;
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

export interface PublicRsvpPayload {
  people: { id: string; rsvp: Rsvp; civilRsvp?: Rsvp }[];
  events: EventKey[];
  dietary: string;
  transport: string;
  needsHousing: boolean;
  arrivalDate: string;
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

  loadHousehold(token: string): Promise<PublicRsvpHousehold> {
    return firstValueFrom(this.http.get<PublicRsvpHousehold>(`/api/public/rsvp/${encodeURIComponent(token)}`));
  }

  submitHousehold(token: string, payload: PublicRsvpPayload): Promise<PublicRsvpHousehold> {
    return firstValueFrom(this.http.put<PublicRsvpHousehold>(`/api/public/rsvp/${encodeURIComponent(token)}`, payload));
  }
}
