import { Injectable, inject } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import { Guest } from './types';

export interface InviteLink {
  token: string;
  path: string;
}

@Injectable({ providedIn: 'root' })
export class GuestApiService {
  private readonly http = inject(HttpClient);

  async loadGuests(): Promise<Guest[]> {
    return firstValueFrom(this.http.get<Guest[]>('/api/guests'));
  }

  async mergeGuests(guests: Partial<Guest>[]): Promise<Guest[]> {
    return firstValueFrom(
      this.http.put<Guest[]>('/api/guests/import', { guests }),
    );
  }

  async createGuest(guest: Guest): Promise<Guest> {
    return firstValueFrom(this.http.post<Guest>('/api/guests', guest));
  }

  async updateGuest(guest: Partial<Guest> & { id: string }): Promise<Guest> {
    return firstValueFrom(this.http.patch<Guest>(`/api/guests/${guest.id}`, guest));
  }

  /** The partner becomes this guest's +1 and loses their own entry; returns the whole list. */
  async formCouple(guestId: string, partnerId: string): Promise<Guest[]> {
    return firstValueFrom(this.http.post<Guest[]>(`/api/guests/${guestId}/couple`, { partnerId }));
  }

  /** The +1 gets their own entry again; returns the whole list. */
  async splitCouple(guestId: string): Promise<Guest[]> {
    return firstValueFrom(this.http.post<Guest[]>(`/api/guests/${guestId}/split`, {}));
  }

  async deleteGuest(id: string): Promise<void> {
    await firstValueFrom(this.http.delete<{ success: true }>(`/api/guests/${id}`));
  }

  async issueInviteLink(guestId: string): Promise<InviteLink> {
    return firstValueFrom(this.http.post<InviteLink>(`/api/guests/${guestId}/invite-link`, {}));
  }

  async regenerateInviteLink(guestId: string): Promise<InviteLink> {
    return firstValueFrom(this.http.post<InviteLink>(`/api/guests/${guestId}/invite-link/regenerate`, {}));
  }
}
