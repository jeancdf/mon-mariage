import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { IdeaBoardEntity, IdeaEntity } from './idea.entity';
import { IdeaPhotoEntity } from './idea-photo.entity';
import { IdeasController } from './ideas.controller';
import { IdeasService } from './ideas.service';

@Module({
  imports: [TypeOrmModule.forFeature([IdeaEntity, IdeaPhotoEntity, IdeaBoardEntity])],
  controllers: [IdeasController],
  providers: [IdeasService],
})
export class IdeasModule {}
