import { BadGatewayException, ForbiddenException, Injectable, UnauthorizedException } from '@nestjs/common';
import { createHash, createHmac } from 'node:crypto';
import type { Request } from 'express';
import { equal } from '../../common/security/constant-time.js';
import { cutoff } from '../../config/retention.config.js';
import { PrismaService } from '../../database/prisma.service.js';
import { ChatWorkflowService } from '../chat-workflow/chat-workflow.service.js';
import type { MessengerEvent } from './interfaces/messenger-event.interface.js';
import { messengerContact, messengerRecipient } from './messenger-contact.js';

@Injectable()
export class MessengerService {
  constructor(private readonly prisma: PrismaService, private readonly workflow: ChatWorkflowService) {}

  verify(mode: string, token: string, challenge: string) {
    const expected = process.env.MESSENGER_WEBHOOK_VERIFY_TOKEN;
    if (mode !== 'subscribe' || !expected || typeof token !== 'string' || !equal(token, expected) ||
        typeof challenge !== 'string') throw new ForbiddenException();
    return challenge;
  }

  async receive(request: Request & { rawBody?: Buffer }, event: MessengerEvent) {
    const secret = process.env.MESSENGER_APP_SECRET || process.env.WA_APP_SECRET;
    const signature = request.get('x-hub-signature-256') ?? '';
    if (!secret || !request.rawBody ||
        !equal(signature, 'sha256=' + createHmac('sha256', secret).update(request.rawBody).digest('hex'))) {
      throw new UnauthorizedException();
    }
    const pageId = process.env.MESSENGER_PAGE_ID;
    if (event?.object !== 'page' || !pageId || !Array.isArray(event.entry)) return 'OK';

    for (const entry of event.entry) {
      if (entry?.id !== pageId || !Array.isArray(entry.messaging)) continue;
      for (const item of entry.messaging) {
        const message = item?.message;
        const sender = item?.sender?.id;
        const createdAt = new Date(item?.timestamp ?? NaN);
        if (!message || message.is_echo || typeof message.mid !== 'string' || !message.mid ||
            typeof sender !== 'string' || !/^\d{1,40}$/.test(sender) ||
            item.recipient?.id !== pageId || !Number.isFinite(+createdAt) || createdAt < cutoff()) continue;
        const body = typeof message.text === 'string' && message.text ? message.text
          : message.attachments?.length ? '[Messenger attachment]' : '[Messenger message]';
        const contact = messengerContact(pageId, sender);
        // Stable ID keeps webhook retries idempotent without changing IDs for WhatsApp messages.
        const id = 'messenger:' + createHash('sha256').update(JSON.stringify([contact, message.mid])).digest('hex');
        await this.prisma.$transaction(async transaction => {
          const known = await transaction.message.findFirst({
            where: { contact, contactName: { not: null }, createdAt: { gte: cutoff() } },
            select: { contactName: true }
          });
          const inserted = await transaction.message.createMany({ skipDuplicates: true, data: {
            id, contact, contactName: known?.contactName, body, incoming: true, status: 'received', createdAt
          } });
          if (inserted.count) await this.workflow.reopenOnIncoming(transaction, contact, createdAt);
        });
      }
    }
    return 'OK';
  }

  private pageCredentials(pageId: string) {
    const token = process.env.MESSENGER_PAGE_ACCESS_TOKEN;
    const version = process.env.MESSENGER_GRAPH_VERSION || process.env.WA_GRAPH_VERSION;
    if (pageId !== process.env.MESSENGER_PAGE_ID || !token || !version || !/^v\d+\.\d+$/.test(version)) {
      return undefined;
    }
    return { token, version };
  }

  async resolveContactName(contact: string) {
    const recipient = messengerRecipient(contact);
    if (!recipient) return;
    const credentials = this.pageCredentials(recipient.pageId);
    if (!credentials) return;
    const known = await this.prisma.message.findFirst({
      where: { contact, contactName: { not: null }, createdAt: { gte: cutoff() } },
      select: { contactName: true }
    });
    let name = known?.contactName;
    if (!name) {
      try {
        const response = await fetch(`https://graph.facebook.com/${credentials.version}/${recipient.recipientId}?fields=name`, {
          headers: { Authorization: 'Bearer ' + credentials.token },
          signal: AbortSignal.timeout(1500)
        });
        if (!response.ok) return;
        const profile = await response.json() as { name?: unknown };
        if (typeof profile?.name !== 'string') return;
        name = profile.name.trim().slice(0, 200);
        if (!name) return;
      } catch {
        return;
      }
    }
    await this.prisma.message.updateMany({
      where: { contact, contactName: null, createdAt: { gte: cutoff() } },
      data: { contactName: name }
    });
  }

  senderFor(pageId: string) {
    const credentials = this.pageCredentials(pageId);
    if (!credentials) throw new BadGatewayException('Messenger API configuration is missing.');
    const { token, version } = credentials;
    return (recipientId: string, text: string) => fetch(`https://graph.facebook.com/${version}/${pageId}/messages`, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ recipient: { id: recipientId }, messaging_type: 'RESPONSE', message: { text } }),
      signal: AbortSignal.timeout(10_000)
    });
  }
}
