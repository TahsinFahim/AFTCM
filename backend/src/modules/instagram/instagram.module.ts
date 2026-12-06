import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module.js';
import { ChatWorkflowModule } from '../chat-workflow/chat-workflow.module.js';
import { InstagramController } from './instagram.controller.js';
import { InstagramService } from './instagram.service.js';

@Module({
  imports: [DatabaseModule, ChatWorkflowModule],
  controllers: [InstagramController],
  providers: [InstagramService],
  exports: [InstagramService]
})
export class InstagramModule {}
