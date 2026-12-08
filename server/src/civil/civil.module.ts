import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthModule } from '../auth/auth.module';
import { EventConfigModule } from '../event-config/event-config.module';
import { GuestEntity } from '../guests/guest.entity';
import { GuestsModule } from '../guests/guests.module';
import { CivilInvitationsService } from './civil-invitations.service';
import { CivilController } from './civil.controller';
import { CivilRoomEntity } from './civil-room.entity';
import { CivilRoomPhotoEntity } from './civil-room-photo.entity';
import { CivilService } from './civil.service';
import { CivilStayEntity } from './civil-stay.entity';
import { CivilVenueEntity } from './civil-venue.entity';

@Module({
  imports: [
    AuthModule, EventConfigModule, GuestsModule,
    TypeOrmModule.forFeature([CivilVenueEntity, CivilRoomEntity, CivilRoomPhotoEntity, CivilStayEntity, GuestEntity]),
  ],
  controllers: [CivilController],
  providers: [CivilService, CivilInvitationsService],
  exports: [CivilService],
})
export class CivilModule {}
