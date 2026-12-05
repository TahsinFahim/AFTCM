import { Module } from '@nestjs/common';
import { WhatsAppWebhookController } from './whatsapp-webhook.controller.js';
import { WhatsAppWebhookService } from './whatsapp-webhook.service.js';
import { DatabaseModule } from '../../database/database.module.js';
import { ChatWorkflowModule } from '../chat-workflow/chat-workflow.module.js';
import { BillingModule } from '../billing/billing.module.js';

@Module({
  imports: [DatabaseModule, ChatWorkflowModule, BillingModule],
  controllers: [WhatsAppWebhookController],
  providers: [WhatsAppWebhookService],
})
export class WhatsAppWebhookModule {}
