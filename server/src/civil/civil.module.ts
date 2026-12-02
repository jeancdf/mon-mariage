import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { GuestEntity } from '../guests/guest.entity';
import { CivilController } from './civil.controller';
import { CivilRoomEntity } from './civil-room.entity';
import { CivilRoomPhotoEntity } from './civil-room-photo.entity';
import { CivilService } from './civil.service';
import { CivilStayEntity } from './civil-stay.entity';
import { CivilVenueEntity } from './civil-venue.entity';

@Module({
  imports: [TypeOrmModule.forFeature([CivilVenueEntity, CivilRoomEntity, CivilRoomPhotoEntity, CivilStayEntity, GuestEntity])],
  controllers: [CivilController],
  providers: [CivilService],
  exports: [CivilService],
})
export class CivilModule {}
