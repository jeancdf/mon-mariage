import { Injectable } from '@nestjs/common';
import { CivilService } from '../civil/civil.service';
import { EventConfigService } from '../event-config/event-config.service';
import { EventKey } from '../guests/guest.entity';
import { GuestsService, PublicRsvpInput } from '../guests/guests.service';
import {
  PUBLIC_EVENT_LABELS,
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

  async getHousehold(token: string): Promise<PublicRsvpHousehold> {
    const guest = await this.guestsService.findByInviteToken(token);
    return toPublicHousehold(guest);
  }

  async submitRsvp(token: string, input: PublicRsvpInput): Promise<PublicRsvpHousehold> {
    const guest = await this.guestsService.applyPublicRsvp(token, input);
    return toPublicHousehold(guest);
  }
}
