import { Injectable, inject } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import { BedType } from './types';
import { GuestPerson } from '../shared/wedding-utils';

/**
 * startsOn and endsOn: first and last day of the stay, "YYYY-MM-DD", or empty while unknown.
 * townHall, ceremonyTime and cocktailTime ("HH:mm") and rsvpDeadline ("YYYY-MM-DD") are shown on the civil invitation.
 */
export interface CivilVenue {
  name: string; address: string; notes: string; startsOn: string; endsOn: string;
  townHall: string; ceremonyTime: string; cocktailTime: string; rsvpDeadline: string;
}
/** How quiet the room is; '' when nobody said. */
export type CivilAmbiance = '' | 'calme' | 'bruyante' | 'passage';
/** The url serves the image (a data URL in demo mode). */
export interface CivilRoomPhoto { id: string; url: string }
/** Capacity is beds × (2 for double); bedding is the free description shown to people ("1 lit double + 1 lit simple"). */
export interface CivilRoom {
  id: string; building: string; name: string; floor: string; bedType: BedType; beds: number; bedding: string;
  ambiance: CivilAmbiance; photos: CivilRoomPhoto[];
}
export type CivilRoomInput = Omit<CivilRoom, 'id' | 'photos'>;
/** Same limit as the server. */
export const MAX_ROOM_PHOTOS = 6;
/** Times are local wall-clock values at the venue: "YYYY-MM-DDTHH:mm". */
/** offsite: invited but sleeps at home (a local), so never in a room. */
export interface CivilStay { personId: string; roomId: string | null; arrivalAt: string | null; departureAt: string | null; offsite: boolean }
export interface CivilState { venue: CivilVenue; rooms: CivilRoom[]; stays: CivilStay[]; people: GuestPerson[] }
/** Civil invitation e-mails: one per guest entry invited to the civil wedding, the couple aside. */
export interface CivilInvitationsSummary { total: number; sent: number; missingEmails: { guestId: string; name: string }[] }

@Injectable({ providedIn: 'root' })
export class CivilApiService {
  private readonly http = inject(HttpClient);

  load(): Promise<CivilState> {
    return firstValueFrom(this.http.get<CivilState>('/api/civil'));
  }

  loadInvitations(): Promise<CivilInvitationsSummary> {
    return firstValueFrom(this.http.get<CivilInvitationsSummary>('/api/civil/invitations'));
  }

  /** E-mails the invitation to every entry not reached yet; the server refuses while an address is missing. */
  sendInvitations(): Promise<CivilInvitationsSummary> {
    return firstValueFrom(this.http.post<CivilInvitationsSummary>('/api/civil/invitations/send', {}));
  }

  updateVenue(venue: CivilVenue): Promise<CivilState> {
    return firstValueFrom(this.http.patch<CivilState>('/api/civil/venue', venue));
  }

  createRoom(room: CivilRoomInput): Promise<CivilState> {
    return firstValueFrom(this.http.post<CivilState>('/api/civil/rooms', room));
  }

  updateRoom(id: string, room: CivilRoomInput): Promise<CivilState> {
    return firstValueFrom(this.http.patch<CivilState>(`/api/civil/rooms/${encodeURIComponent(id)}`, room));
  }

  deleteRoom(id: string): Promise<CivilState> {
    return firstValueFrom(this.http.delete<CivilState>(`/api/civil/rooms/${encodeURIComponent(id)}`));
  }

  /** data: the image in base64, already shrunk by shrinkPhoto. */
  addPhoto(roomId: string, data: string): Promise<CivilState> {
    return firstValueFrom(this.http.post<CivilState>(`/api/civil/rooms/${encodeURIComponent(roomId)}/photos`, { data }));
  }

  removePhoto(roomId: string, photoId: string): Promise<CivilState> {
    return firstValueFrom(this.http.delete<CivilState>(
      `/api/civil/rooms/${encodeURIComponent(roomId)}/photos/${encodeURIComponent(photoId)}`));
  }

  /** Sends only the fields to change; a person left with no room and no dates is dropped. */
  saveStay(personId: string, patch: Partial<Omit<CivilStay, 'personId'>>): Promise<CivilState> {
    return firstValueFrom(this.http.put<CivilState>(`/api/civil/stays/${encodeURIComponent(personId)}`, patch));
  }
}
