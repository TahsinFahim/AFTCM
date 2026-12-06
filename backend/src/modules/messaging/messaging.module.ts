import { Module } from '@nestjs/common';
import { MessagingController } from './messaging.controller.js';
import { MessagingService } from './messaging.service.js';
import { DatabaseModule } from '../../database/database.module.js';
import { AuthModule } from '../auth/auth.module.js';
import { ChatWorkflowModule } from '../chat-workflow/chat-workflow.module.js';
import { WhatsAppModule } from '../../integrations/whatsapp/whatsapp.module.js';
import { MessengerModule } from '../messenger/messenger.module.js';
import { InstagramModule } from '../instagram/instagram.module.js';

@Module({
  imports: [DatabaseModule, AuthModule, ChatWorkflowModule, WhatsAppModule, MessengerModule, InstagramModule],
  controllers: [MessagingController],
  providers: [MessagingService],
})
export class MessagingModule {}
