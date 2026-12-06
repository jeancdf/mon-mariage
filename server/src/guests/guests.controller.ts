import { Body, Controller, Delete, Get, Param, Patch, Post, Put } from '@nestjs/common';
import { GuestEntity } from './guest.entity';
import { GuestsService } from './guests.service';
import { RequirePermission } from '../auth/auth.decorators';

interface ReplaceGuestsBody {
  guests: Partial<GuestEntity>[];
}

export const guestResponse = (guest: GuestEntity) => {
  const { inviteToken, inviteTokenCreatedAt: _createdAt, ...fields } = guest;
  return { ...fields, hasInviteLink: Boolean(inviteToken) };
};

@Controller('guests')
@RequirePermission('guests')
export class GuestsController {
  constructor(private readonly guestsService: GuestsService) {}

  @Get()
  async findAll() {
    return (await this.guestsService.findAll()).map(guestResponse);
  }

  @Post()
  @RequirePermission('guests', 'edit')
  async create(@Body() guest: Omit<GuestEntity, 'id'>) {
    return guestResponse(await this.guestsService.create(guest));
  }

  @Post(':id/invite-link')
  @RequirePermission('guests', 'edit')
  async issueInviteLink(@Param('id') id: string): Promise<{ token: string; path: string }> {
    const { token } = await this.guestsService.issueInviteToken(id, false);
    return { token, path: `/i/${token}` };
  }

  @Post(':id/invite-link/regenerate')
  @RequirePermission('guests', 'edit')
  async regenerateInviteLink(@Param('id') id: string): Promise<{ token: string; path: string }> {
    const { token } = await this.guestsService.issueInviteToken(id, true);
    return { token, path: `/i/${token}` };
  }

  @Patch(':id')
  @RequirePermission('guests', 'edit')
  async update(
    @Param('id') id: string,
    @Body() guest: Partial<Omit<GuestEntity, 'id'>>,
  ) {
    return guestResponse(await this.guestsService.update(id, guest));
  }

  /** The partner becomes this guest's +1; returns the whole list, since the partner's entry is gone. */
  @Post(':id/couple')
  @RequirePermission('guests', 'edit')
  async formCouple(@Param('id') id: string, @Body() body: { partnerId?: unknown }) {
    return (await this.guestsService.formCouple(id, body?.partnerId)).map(guestResponse);
  }

  /** The +1 gets their own entry again; returns the whole list, since an entry is added. */
  @Post(':id/split')
  @RequirePermission('guests', 'edit')
  async splitCouple(@Param('id') id: string) {
    return (await this.guestsService.splitCouple(id)).map(guestResponse);
  }

  @Delete(':id')
  @RequirePermission('guests', 'edit')
  async delete(@Param('id') id: string): Promise<{ success: true }> {
    await this.guestsService.delete(id);
    return { success: true };
  }

  @Put('import')
  @RequirePermission('guests', 'edit')
  async importGuests(@Body() body: ReplaceGuestsBody) {
    const guests = Array.isArray(body?.guests) ? body.guests : [];
    return (await this.guestsService.importGuests(guests)).map(guestResponse);
  }
}
