import { Module } from '@nestjs/common';
import { AuthModule } from './modules/auth/auth.module.js';
import { TeamModule } from './modules/team/team.module.js';
import { InboxModule } from './modules/inbox/inbox.module.js';
import { ChatWorkflowModule } from './modules/chat-workflow/chat-workflow.module.js';
import { MessagingModule } from './modules/messaging/messaging.module.js';
import { MediaModule } from './modules/media/media.module.js';
import { WhatsAppWebhookModule } from './modules/whatsapp-webhook/whatsapp-webhook.module.js';
import { ReportsModule } from './modules/reports/reports.module.js';
import { MaintenanceModule } from './modules/maintenance/maintenance.module.js';
import { QuickRepliesModule } from './modules/quick-replies/quick-replies.module.js';
import { BillingModule } from './modules/billing/billing.module.js';

@Module({
  imports: [
    AuthModule,
    TeamModule,
    InboxModule,
    ChatWorkflowModule,
    MessagingModule,
    MediaModule,
    WhatsAppWebhookModule,
    ReportsModule,
    MaintenanceModule,
    QuickRepliesModule,
    BillingModule,
  ]
})
export class AppModule {}
