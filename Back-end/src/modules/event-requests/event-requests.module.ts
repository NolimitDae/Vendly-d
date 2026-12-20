import { Module } from '@nestjs/common';
import { ChatExtrasModule } from 'src/modules/chat/extras/chat-extras.module';
import { PushModule } from 'src/modules/push/push.module';
import { PrismaModule } from 'src/prisma/prisma.module';
import { EventRequestsController } from './event-requests.controller';
import { EventRequestsService } from './event-requests.service';

/** Customers post an event; vendors who serve it send free quotes. */
@Module({
  imports: [PrismaModule, PushModule, ChatExtrasModule],
  controllers: [EventRequestsController],
  providers: [EventRequestsService],
})
export class EventRequestsModule {}
