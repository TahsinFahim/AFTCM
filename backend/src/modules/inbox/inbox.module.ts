import { Module } from '@nestjs/common';
import { InboxController } from './inbox.controller.js';
import { InboxService } from './inbox.service.js';
import { DatabaseModule } from '../../database/database.module.js';
import { AuthModule } from '../auth/auth.module.js';
import { ChatWorkflowModule } from '../chat-workflow/chat-workflow.module.js';
import { MessengerModule } from '../messenger/messenger.module.js';
import { InstagramModule } from '../instagram/instagram.module.js';

@Module({
  imports: [DatabaseModule, AuthModule, ChatWorkflowModule, MessengerModule, InstagramModule],
  controllers: [InboxController],
  providers: [InboxService],
})
export class InboxModule {}
