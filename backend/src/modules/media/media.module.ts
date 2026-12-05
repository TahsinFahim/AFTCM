import { Module } from '@nestjs/common';
import { MediaController } from './media.controller.js';
import { MediaService } from './media.service.js';
import { DatabaseModule } from '../../database/database.module.js';
import { AuthModule } from '../auth/auth.module.js';
import { ChatWorkflowModule } from '../chat-workflow/chat-workflow.module.js';
import { WhatsAppModule } from '../../integrations/whatsapp/whatsapp.module.js';

@Module({
  imports: [DatabaseModule, AuthModule, ChatWorkflowModule, WhatsAppModule],
  controllers: [MediaController],
  providers: [MediaService],
})
export class MediaModule {}
