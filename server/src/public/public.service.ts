import { Injectable } from '@nestjs/common';
import { CivilService } from '../civil/civil.service';
import { EventConfigService } from '../event-config/event-config.service';
import { EventKey } from '../guests/guest.entity';
import { civilPeople } from '../guests/guest-people';
import { GuestsService, PublicRsvpInput } from '../guests/guests.service';
import {
  PUBLIC_EVENT_LABELS,
  PublicCivilInvitation,
  PublicCivilVenue,
  PublicRsvpHousehold,
  PublicSiteInfo,
  toPublicHousehold,
} from './public.types';

@Injectable()
export class PublicService {
  constructor(
    private readonly eventConfig: EventConfigService,
    private readonly guestsService: GuestsService,
    private readonly civilService: CivilService,
  ) {}

  getSite(): PublicSiteInfo {
    const config = this.eventConfig.getConfiguration();
    return {
      coupleNames: config.coupleNames,
      weddingDate: config.weddingDate,
      weddingPlace: config.weddingPlace,
      timeZone: config.timeZone,
      daysRemaining: Math.max(0, this.eventConfig.getDaysRemaining()),
      events: (Object.keys(PUBLIC_EVENT_LABELS) as EventKey[]).map(key => ({
        key,
        label: PUBLIC_EVENT_LABELS[key],
      })),
    };
  }

  getCivilVenue(): Promise<PublicCivilVenue> {
    return this.civilService.publicVenue();
  }

  async getCivilInvitation(token: string): Promise<PublicCivilInvitation> {
    const guest = await this.guestsService.findByInviteToken(token);
    const rooms = await this.civilService.householdRooms(civilPeople(guest).map(person => person.id));
    return {
      rooms: rooms.map(({ photoId, ...room }) => ({
        ...room,
        photoUrl: photoId ? `/api/public/rsvp/${encodeURIComponent(token)}/civil/photos/${photoId}` : null,
      })),
    };
  }

  async getCivilPhoto(token: string, photoId: string): Promise<{ contentType: string; data: Buffer }> {
    const guest = await this.guestsService.findByInviteToken(token);
    return this.civilService.householdPhoto(civilPeople(guest).map(person => person.id), photoId);
  }

  async getHousehold(token: string): Promise<PublicRsvpHousehold> {
    const guest = await this.guestsService.findByInviteToken(token);
    return toPublicHousehold(guest);
  }

  async submitRsvp(token: string, input: PublicRsvpInput): Promise<PublicRsvpHousehold> {
    const guest = await this.guestsService.applyPublicRsvp(token, input);
    return toPublicHousehold(guest);
  }
}
