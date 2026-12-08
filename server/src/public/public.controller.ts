import { Body, Controller, Get, Param, Put, Res, StreamableFile } from '@nestjs/common';
import { Public } from '../auth/auth.decorators';
import { PublicRsvpInput } from '../guests/guests.service';
import { PublicService } from './public.service';
import { PublicCivilInvitation, PublicCivilVenue, PublicRsvpHousehold, PublicSiteInfo } from './public.types';

@Controller('public')
@Public()
export class PublicController {
  constructor(private readonly publicService: PublicService) {}

  @Get('site')
  getSite(): PublicSiteInfo {
    return this.publicService.getSite();
  }

  @Get('civil')
  getCivilVenue(): Promise<PublicCivilVenue> {
    return this.publicService.getCivilVenue();
  }

  @Get('rsvp/:token')
  getHousehold(@Param('token') token: string): Promise<PublicRsvpHousehold> {
    return this.publicService.getHousehold(token);
  }

  @Get('rsvp/:token/civil')
  getCivilInvitation(@Param('token') token: string): Promise<PublicCivilInvitation> {
    return this.publicService.getCivilInvitation(token);
  }

  @Get('rsvp/:token/civil/photos/:photoId')
  async getCivilPhoto(
    @Param('token') token: string,
    @Param('photoId') photoId: string,
    @Res({ passthrough: true }) response: { setHeader(name: string, value: string): void },
  ): Promise<StreamableFile> {
    const { contentType, data } = await this.publicService.getCivilPhoto(token, photoId);
    response.setHeader('Cache-Control', 'private, max-age=86400');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    return new StreamableFile(data, { type: contentType, length: data.length });
  }

  @Put('rsvp/:token')
  submitRsvp(
    @Param('token') token: string,
    @Body() body: PublicRsvpInput,
  ): Promise<PublicRsvpHousehold> {
    return this.publicService.submitRsvp(token, body);
  }
}
