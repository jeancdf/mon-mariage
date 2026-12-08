import { BadRequestException, ConflictException, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { InvitationMailerService } from '../auth/invitation-mailer.service';
import { EventConfigService } from '../event-config/event-config.service';
import { GuestEntity } from '../guests/guest.entity';
import { GuestsService } from '../guests/guests.service';
import { toPublicHousehold } from '../public/public.types';
import { CivilService } from './civil.service';

export interface CivilInvitationsSummary {
  /** Invitations to e-mail: one per guest entry invited to the civil wedding, the couple aside. */
  total: number;
  sent: number;
  /** Entries with no usable e-mail, neither their own nor their linked partner's. */
  missingEmails: { guestId: string; name: string }[];
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const fullName = (guest: GuestEntity) => `${guest.firstName} ${guest.lastName}`.trim();

/** "Camille", "Camille et Louis", "Camille, Louis et Jules". */
const joinNames = (names: string[]) =>
  names.length > 1 ? `${names.slice(0, -1).join(', ')} et ${names[names.length - 1]}` : (names[0] ?? '');

/** "samedi 1er mai 2027" or "1er mai 2027", from "YYYY-MM-DD". */
const frenchDate = (day: string, weekday = false) =>
  new Date(`${day}T12:00:00Z`).toLocaleDateString('fr-FR', {
    timeZone: 'UTC', ...(weekday ? { weekday: 'long' } as const : {}), day: 'numeric', month: 'long', year: 'numeric',
  }).replace(/(^|\s)1 /, '$11er ');

/** "14 h 30" or "15 h", from "HH:mm". */
const frenchTime = (time: string) => {
  const [hours, minutes] = time.split(':');
  return `${Number(hours)} h${minutes === '00' ? '' : ` ${minutes}`}`;
};

/** E-mails each household its civil wedding invitation link, once. */
@Injectable()
export class CivilInvitationsService {
  private sending = false;

  constructor(
    @InjectRepository(GuestEntity) private readonly guestsRepository: Repository<GuestEntity>,
    private readonly guestsService: GuestsService,
    private readonly civilService: CivilService,
    private readonly eventConfig: EventConfigService,
    private readonly mailer: InvitationMailerService,
  ) {}

  async summary(): Promise<CivilInvitationsSummary> {
    const { invited, emailOf } = await this.invitations();
    return {
      total: invited.length,
      sent: invited.filter(guest => guest.civilInvitationSentAt).length,
      missingEmails: invited.filter(guest => !emailOf(guest)).map(guest => ({ guestId: guest.id, name: fullName(guest) })),
    };
  }

  /** Sends only to entries not reached yet, and stops at the first failure so nothing is sent twice. */
  async send(): Promise<CivilInvitationsSummary> {
    if (this.sending) throw new ConflictException('Les invitations sont déjà en cours d’envoi.');
    this.sending = true;
    try {
      const { invited, emailOf } = await this.invitations();
      const missing = invited.filter(guest => !emailOf(guest)).length;
      if (missing) throw new BadRequestException(`Il manque encore ${missing} adresse${missing > 1 ? 's' : ''} e-mail.`);
      const venue = await this.civilService.publicVenue();
      const [first = 'Alice', second = 'Jean'] = this.eventConfig.getConfiguration().coupleNames;
      const ceremony = venue.startsOn ? new Date(Date.parse(`${venue.startsOn}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10) : '';
      const time = venue.ceremonyTime ? frenchTime(venue.ceremonyTime) : '';
      const place = [venue.townHall || (time ? 'À la mairie' : ''), time ? `à ${time}` : ''].filter(Boolean).join(', ');
      let sent = 0;
      for (const guest of invited.filter(item => !item.civilInvitationSentAt)) {
        const { token } = await this.guestsService.issueInviteToken(guest.id);
        try {
          await this.mailer.sendCivilInvitation({
            email: emailOf(guest),
            path: `/i/${encodeURIComponent(token)}/civil`,
            greeting: joinNames(toPublicHousehold(guest).people.map(person => person.firstName).filter(Boolean)),
            couple: [first, second],
            date: ceremony ? frenchDate(ceremony, true) : '',
            place,
            deadline: venue.rsvpDeadline ? frenchDate(venue.rsvpDeadline) : '',
          });
        } catch {
          throw new ServiceUnavailableException(
            `${sent} invitation${sent > 1 ? 's envoyées' : ' envoyée'}, puis l’envoi a échoué pour ${fullName(guest)}. `
            + 'Réessayez : celles déjà parties ne seront pas renvoyées.');
        }
        await this.guestsRepository.update(guest.id, { civilInvitationSentAt: new Date() });
        sent += 1;
      }
      return this.summary();
    } finally {
      this.sending = false;
    }
  }

  private async invitations() {
    const guests = await this.guestsRepository.find({ order: { lastName: 'ASC', firstName: 'ASC' } });
    const byId = new Map(guests.map(guest => [guest.id, guest]));
    const usable = (email: string | undefined) => (email && EMAIL.test(email.trim()) ? email.trim() : '');
    return {
      invited: guests.filter(guest => guest.invitedCivil && guest.category !== 'maries'),
      /** A linked partner's address reaches the entry that has none. */
      emailOf: (guest: GuestEntity) => usable(guest.email) || usable(guest.partnerId ? byId.get(guest.partnerId)?.email : ''),
    };
  }
}
