import { Body, Controller, Get, Param, Patch, Post, Put, Delete, Res, StreamableFile } from '@nestjs/common';
import { RequirePermission } from '../auth/auth.decorators';
import { CivilInvitationsService, CivilInvitationsSummary } from './civil-invitations.service';
import { CivilService, CivilState } from './civil.service';

/** Civil wedding venue, its rooms and who sleeps where. Shares the housing permission. */
@Controller('civil')
@RequirePermission('housing')
export class CivilController {
  constructor(private readonly civilService: CivilService, private readonly invitations: CivilInvitationsService) {}

  @Get()
  state(): Promise<CivilState> {
    return this.civilService.state();
  }

  @Get('invitations')
  @RequirePermission('guests')
  invitationsSummary(): Promise<CivilInvitationsSummary> {
    return this.invitations.summary();
  }

  /** E-mails the civil invitation to every entry that has not received it yet. */
  @Post('invitations/send')
  @RequirePermission('guests', 'edit')
  sendInvitations(): Promise<CivilInvitationsSummary> {
    return this.invitations.send();
  }

  @Patch('venue')
  @RequirePermission('housing', 'edit')
  updateVenue(@Body() body: Record<string, unknown>): Promise<CivilState> {
    return this.civilService.updateVenue(body);
  }

  @Post('rooms')
  @RequirePermission('housing', 'edit')
  createRoom(@Body() body: Record<string, unknown>): Promise<CivilState> {
    return this.civilService.createRoom(body);
  }

  @Patch('rooms/:roomId')
  @RequirePermission('housing', 'edit')
  updateRoom(@Param('roomId') roomId: string, @Body() body: Record<string, unknown>): Promise<CivilState> {
    return this.civilService.updateRoom(roomId, body);
  }

  @Delete('rooms/:roomId')
  @RequirePermission('housing', 'edit')
  deleteRoom(@Param('roomId') roomId: string): Promise<CivilState> {
    return this.civilService.deleteRoom(roomId);
  }

  @Post('rooms/:roomId/photos')
  @RequirePermission('housing', 'edit')
  addPhoto(@Param('roomId') roomId: string, @Body() body: Record<string, unknown>): Promise<CivilState> {
    return this.civilService.addPhoto(roomId, body);
  }

  @Delete('rooms/:roomId/photos/:photoId')
  @RequirePermission('housing', 'edit')
  removePhoto(@Param('roomId') roomId: string, @Param('photoId') photoId: string): Promise<CivilState> {
    return this.civilService.removePhoto(roomId, photoId);
  }

  /** A photo never changes: a new one gets a new id, so the browser may keep it. */
  @Get('photos/:photoId')
  async photo(
    @Param('photoId') photoId: string,
    @Res({ passthrough: true }) response: { setHeader(name: string, value: string): void },
  ): Promise<StreamableFile> {
    const { contentType, data } = await this.civilService.photo(photoId);
    response.setHeader('Cache-Control', 'private, max-age=31536000, immutable');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    return new StreamableFile(data, { type: contentType, length: data.length });
  }

  @Put('stays/:personId')
  @RequirePermission('housing', 'edit')
  saveStay(@Param('personId') personId: string, @Body() body: Record<string, unknown>): Promise<CivilState> {
    return this.civilService.saveStay(personId, body);
  }
}
