import { Module } from '@nestjs/common';
import { ChatWorkflowController } from './chat-workflow.controller.js';
import { ChatWorkflowService } from './chat-workflow.service.js';
import { DatabaseModule } from '../../database/database.module.js';
import { AuthModule } from '../auth/auth.module.js';

@Module({
  imports: [DatabaseModule, AuthModule],
  controllers: [ChatWorkflowController],
  providers: [ChatWorkflowService],
  exports: [ChatWorkflowService]
})
export class ChatWorkflowModule {}
