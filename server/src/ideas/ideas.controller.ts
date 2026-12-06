import { Body, Controller, Delete, Get, Param, Patch, Post, Res, StreamableFile } from '@nestjs/common';
import { RequirePermission } from '../auth/auth.decorators';
import { Idea, IdeasService } from './ideas.service';

/** The inspiration board: ideas with their photos. */
@Controller('ideas')
@RequirePermission('ideas')
export class IdeasController {
  constructor(private readonly ideasService: IdeasService) {}

  @Get()
  list(): Promise<Idea[]> {
    return this.ideasService.list();
  }

  @Post()
  @RequirePermission('ideas', 'edit')
  create(@Body() body: Record<string, unknown>): Promise<Idea[]> {
    return this.ideasService.create(body);
  }

  @Patch(':id')
  @RequirePermission('ideas', 'edit')
  update(@Param('id') id: string, @Body() body: Record<string, unknown>): Promise<Idea[]> {
    return this.ideasService.update(id, body);
  }

  @Delete(':id')
  @RequirePermission('ideas', 'edit')
  remove(@Param('id') id: string): Promise<Idea[]> {
    return this.ideasService.remove(id);
  }

  @Post(':id/photos')
  @RequirePermission('ideas', 'edit')
  addPhoto(@Param('id') id: string, @Body() body: Record<string, unknown>): Promise<Idea[]> {
    return this.ideasService.addPhoto(id, body);
  }

  @Delete(':id/photos/:photoId')
  @RequirePermission('ideas', 'edit')
  removePhoto(@Param('id') id: string, @Param('photoId') photoId: string): Promise<Idea[]> {
    return this.ideasService.removePhoto(id, photoId);
  }

  /** A photo never changes: a new one gets a new id, so the browser may keep it. */
  @Get('photos/:photoId')
  async photo(
    @Param('photoId') photoId: string,
    @Res({ passthrough: true }) response: { setHeader(name: string, value: string): void },
  ): Promise<StreamableFile> {
    const { contentType, data } = await this.ideasService.photo(photoId);
    response.setHeader('Cache-Control', 'private, max-age=31536000, immutable');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    return new StreamableFile(data, { type: contentType, length: data.length });
  }
}
