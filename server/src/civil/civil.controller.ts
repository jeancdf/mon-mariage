import { Body, Controller, Get, Param, Patch, Post, Put, Delete } from '@nestjs/common';
import { RequirePermission } from '../auth/auth.decorators';
import { CivilService, CivilState } from './civil.service';

/** Civil wedding venue, its rooms and who sleeps where. Shares the housing permission. */
@Controller('civil')
@RequirePermission('housing')
export class CivilController {
  constructor(private readonly civilService: CivilService) {}

  @Get()
  state(): Promise<CivilState> {
    return this.civilService.state();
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

  @Put('stays/:personId')
  @RequirePermission('housing', 'edit')
  saveStay(@Param('personId') personId: string, @Body() body: Record<string, unknown>): Promise<CivilState> {
    return this.civilService.saveStay(personId, body);
  }
}
