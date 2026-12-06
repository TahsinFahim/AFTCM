import { BadGatewayException, ForbiddenException, Injectable, UnauthorizedException } from '@nestjs/common';
import { createHash, createHmac } from 'node:crypto';
import type { Request } from 'express';
import { equal } from '../../common/security/constant-time.js';
import { cutoff } from '../../config/retention.config.js';
import { PrismaService } from '../../database/prisma.service.js';
import { ChatWorkflowService } from '../chat-workflow/chat-workflow.service.js';
import { instagramContactPrefix, instagramRecipient } from './instagram-contact.js';
import type { InstagramEntry, InstagramEvent, InstagramMessageEvent } from './interfaces/instagram-event.interface.js';
import { instagramReceiptKey, lockInstagramReceipt } from './instagram-receipts.js';

@Injectable()
export class InstagramService {
  constructor(private readonly prisma: PrismaService, private readonly workflow: ChatWorkflowService) {}

  verify(mode: string, token: string, challenge: string) {
    const expected = process.env.INSTAGRAM_WEBHOOK_VERIFY_TOKEN;
    if (mode !== 'subscribe' || !expected || typeof token !== 'string' || !equal(token, expected) ||
        typeof challenge !== 'string') throw new ForbiddenException();
    return challenge;
  }

  async receive(request: Request & { rawBody?: Buffer }, event: InstagramEvent) {
    const secret = process.env.INSTAGRAM_APP_SECRET || process.env.WA_APP_SECRET;
    const signature = request.get('x-hub-signature-256') ?? '';
    if (!secret || !request.rawBody ||
        !equal(signature, 'sha256=' + createHmac('sha256', secret).update(request.rawBody).digest('hex'))) {
      throw new UnauthorizedException();
    }
    const accountId = process.env.INSTAGRAM_ACCOUNT_ID;
    if (event?.object !== 'instagram' || !accountId || !Array.isArray(event.entry)) return 'OK';

    const entries: InstagramEntry[] = event.entry;
    for (const entry of entries) {
      if (entry?.id !== accountId) continue;
      const events: InstagramMessageEvent[] = Array.isArray(entry.messaging) ? entry.messaging : [];
      const changes: NonNullable<InstagramEntry['changes']> = Array.isArray(entry.changes) ? entry.changes : [];
      for (const item of [...events, ...changes.filter(change =>
        change?.field === 'messages' || change?.field === 'messaging_seen').map(change => change.value)]) {
        const sender = item?.sender?.id;
        if (!item || typeof sender !== 'string' || sender === accountId || !/^\d{1,40}$/.test(sender) ||
            item.recipient?.id !== accountId) continue;
        const contact = instagramContactPrefix + accountId + ':' + sender;
        const seenMid = item.read?.mid;
        if (item.read) {
          if (typeof seenMid !== 'string' || !seenMid || seenMid.length > 512) continue;
          const key = instagramReceiptKey(contact, seenMid);
          await this.prisma.$transaction(async transaction => {
            await lockInstagramReceipt(transaction, key);
            await transaction.deliveryStatus.createMany({ data: { whatsappId: key, status: 'read', rank: 4 }, skipDuplicates: true });
            await transaction.message.updateMany({
              where: { contact, incoming: false, status: 'sent', whatsappId: key, createdAt: { gte: cutoff() } },
              data: { status: 'read' }
            });
          });
          continue;
        }
        const message = item?.message;
        if (!message || message.is_echo || message.is_self || message.is_deleted || typeof message.mid !== 'string' || !message.mid ||
            message.mid.length > 512 || typeof item.timestamp !== 'number') continue;
        const createdAt = new Date(item.timestamp);
        if (!Number.isFinite(+createdAt) || createdAt < cutoff() || +createdAt > Date.now() + 60_000) continue;
        const id = 'instagram:' + createHash('sha256').update(JSON.stringify([contact, message.mid])).digest('hex');
        const body = (typeof message.text === 'string' && message.text) ||
          (message.attachments?.length ? '[Instagram attachment]' : '[Instagram message]');
        await this.prisma.$transaction(async transaction => {
          const known = await transaction.message.findFirst({
            where: { contact, contactName: { not: null }, createdAt: { gte: cutoff() } },
            select: { contactName: true }
          });
          const result = await transaction.message.createMany({ skipDuplicates: true, data: {
            id, contact, contactName: known?.contactName, body, incoming: true, status: 'received', createdAt
          } });
          if (result.count) await this.workflow.reopenOnIncoming(transaction, contact, createdAt);
        });
      }
    }
    return 'OK';
  }

  private credentials(accountId: string) {
    const token = process.env.INSTAGRAM_ACCESS_TOKEN;
    const version = process.env.INSTAGRAM_GRAPH_VERSION || process.env.WA_GRAPH_VERSION || 'v27.0';
    const host = process.env.INSTAGRAM_LOGIN_MODE === 'instagram' ? 'graph.instagram.com' : 'graph.facebook.com';
    if (accountId !== process.env.INSTAGRAM_ACCOUNT_ID || !token || !/^v\d+\.\d+$/.test(version)) return;
    return { base: `https://${host}/${version}`, headers: { Authorization: 'Bearer ' + token } };
  }

  senderFor(accountId: string) {
    const config = this.credentials(accountId);
    if (!config) throw new BadGatewayException('Instagram API configuration is missing.');
    return async (recipientId: string, text: string) => {
      const response = await fetch(`${config.base}/${accountId}/messages`, {
        method: 'POST', headers: { ...config.headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ recipient: { id: recipientId }, message: { text } }),
        redirect: 'error', signal: AbortSignal.timeout(10_000)
      });
      const result = await response.json().catch(() => ({})) as {
        message_id?: unknown; error?: { code?: unknown; error_subcode?: unknown };
      };
      if (response.ok && typeof result?.message_id === 'string' && result.message_id) {
        return { status: 'sent', mid: result.message_id };
      }
      if (response.ok) return { status: 'unconfirmed' };
      console.warn('Instagram reply failed', {
        status: response.status,
        code: typeof result?.error?.code === 'number' ? result.error.code : undefined,
        subcode: typeof result?.error?.error_subcode === 'number' ? result.error.error_subcode : undefined
      });
      return { status: response.status < 500 ? 'failed' : 'unconfirmed' };
    };
  }

  async resolveContactName(contact: string) {
    const recipient = instagramRecipient(contact);
    if (!recipient) return;
    const config = this.credentials(recipient.accountId);
    if (!config) return;
    const known = await this.prisma.message.findFirst({
      where: { contact, contactName: { not: null }, createdAt: { gte: cutoff() } },
      select: { contactName: true }
    });
    let name = known?.contactName;
    if (!name) {
      try {
        const response = await fetch(`${config.base}/${recipient.recipientId}?fields=name,username`, {
          headers: config.headers, redirect: 'error', signal: AbortSignal.timeout(1500)
        });
        if (!response.ok) return;
        const profile = await response.json() as { name?: unknown; username?: unknown };
        name = [profile?.name, profile?.username].find((value): value is string =>
          typeof value === 'string' && Boolean(value.trim()))?.trim().slice(0, 200);
        if (!name) return;
      } catch {
        return;
      }
    }
    await this.prisma.message.updateMany({
      where: { contact, contactName: null, createdAt: { gte: cutoff() } }, data: { contactName: name }
    });
  }
}
