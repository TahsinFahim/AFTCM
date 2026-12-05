import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module.js';
import { ChatWorkflowModule } from '../chat-workflow/chat-workflow.module.js';
import { MessengerController } from './messenger.controller.js';
import { MessengerService } from './messenger.service.js';

@Module({
  imports: [DatabaseModule, ChatWorkflowModule],
  controllers: [MessengerController],
  providers: [MessengerService],
  exports: [MessengerService],
})
export class MessengerModule {}
