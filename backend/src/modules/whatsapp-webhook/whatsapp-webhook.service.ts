import { Injectable, ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { createHmac } from 'node:crypto';
import type { Request } from 'express';
import { PrismaService } from '../../database/prisma.service.js';
import { ChatWorkflowService } from '../chat-workflow/chat-workflow.service.js';
import { cutoff } from '../../config/retention.config.js';
import { audioType, isAttachmentKind, safeFilename, mediaId } from '../../integrations/whatsapp/media-format.js';
import { equal } from '../../common/security/constant-time.js';
import type { WhatsAppEvent } from './interfaces/whatsapp-event.interface.js';
import { BillingService } from '../billing/billing.service.js';

const statusRanks: Record<string, number> = { sent: 1, failed: 2, delivered: 3, read: 4 };

@Injectable()
export class WhatsAppWebhookService {
  constructor(private readonly prisma: PrismaService, private readonly workflow: ChatWorkflowService,
    private readonly billing: BillingService) {}

  verify(mode: string, token: string, challenge: string) {
    const expected = process.env.WA_WEBHOOK_VERIFY_TOKEN;
    if (mode !== 'subscribe' || !expected || typeof token !== 'string' || !equal(token, expected) ||
        typeof challenge !== 'string') throw new ForbiddenException();
    return challenge;
  }

  async receive(request: Request & { rawBody?: Buffer }, event: WhatsAppEvent) {
    const secret = process.env.WA_APP_SECRET;
    const signature = request.get('x-hub-signature-256') ?? '';
    if (!secret || !request.rawBody ||
        !equal(signature, 'sha256=' + createHmac('sha256', secret).update(request.rawBody).digest('hex'))) {
      throw new UnauthorizedException();
    }
    if (event?.object !== 'whatsapp_business_account') return 'OK';
    await this.prisma.$transaction(async transaction => {
      for (const entry of event.entry ?? []) {
        for (const change of entry.changes ?? []) {
          const value = change.value;
          const phoneNumberId = value?.metadata?.phone_number_id;
          if (change.field !== 'messages' || !value || !phoneNumberId || phoneNumberId !== process.env.WA_PHONE_NUMBER_ID) continue;
          for (const message of value.messages ?? []) {
            const contact = message.from || message.from_user_id;
            const createdAt = new Date(Number(message.timestamp) * 1000);
            if (!message.id || !contact || !Number.isFinite(+createdAt) || createdAt < cutoff()) continue;
            const profile = value.contacts?.find(item => item.wa_id === contact || item.user_id === contact)?.profile;
            const audio = message.type === 'audio' ? message.audio : undefined;
            const kind = isAttachmentKind(message.type) ? message.type : undefined;
            const attachment = kind ? message[kind] : undefined;
            const attachmentId = mediaId(attachment?.id);
            const caption = typeof attachment?.caption === 'string' ? attachment.caption : undefined;
            const quoted = typeof message.context?.id === 'string' && message.context.id
              ? await transaction.message.findFirst({ where: { whatsappId: message.context.id, contact }, select: { id: true } })
              : null;
            const inserted = await transaction.message.createMany({ skipDuplicates: true, data: {
              whatsappId: message.id, contact, contactName: profile?.name, body: message.text?.body ?? (caption || `[${message.type}]`),
              audioMediaId: mediaId(audio?.id),
              audioMimeType: typeof audio?.mime_type === 'string' ? audioType(audio.mime_type) : undefined,
              attachmentId,
              attachmentType: attachmentId ? kind : undefined,
              attachmentMimeType: attachmentId && typeof attachment?.mime_type === 'string' ? attachment.mime_type.slice(0, 100) : undefined,
              attachmentFilename: attachmentId && typeof attachment?.filename === 'string' ? safeFilename(attachment.filename, 'Attachment') : undefined,
              incoming: true, status: 'received', createdAt, replyToId: quoted?.id
            } });
            if (inserted.count) {
              await this.workflow.reopenOnIncoming(transaction, contact, createdAt);
            }
          }
          for (const { id, status, timestamp, pricing, errors } of value.statuses ?? []) {
            const rank = statusRanks[status];
            if (!id || typeof rank !== 'number') continue;
            if (status === 'failed' && Array.isArray(errors)) {
              const codes = errors.map(error => error?.code).filter(code => typeof code === 'number');
              if (codes.length) console.warn('WhatsApp delivery failed', { codes });
            }
            await transaction.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${id}, 0))`;
            await transaction.$executeRaw`INSERT INTO "DeliveryStatus" ("whatsappId", status, rank)
              VALUES (${id}, ${status}, ${rank}) ON CONFLICT ("whatsappId")
              DO UPDATE SET status = EXCLUDED.status, rank = EXCLUDED.rank, "updatedAt" = NOW()
              WHERE "DeliveryStatus".rank < EXCLUDED.rank`;
            await transaction.$executeRaw`UPDATE "Message" SET status = d.status
              FROM "DeliveryStatus" d WHERE "Message"."whatsappId" = d."whatsappId" AND d."whatsappId" = ${id}`;
            if (status === 'delivered') await this.billing.recordDelivery(transaction, phoneNumberId, id, timestamp, pricing);
          }
        }
      }
    });
    return 'OK';
  }

}
