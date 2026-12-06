import { BadGatewayException, ForbiddenException, Injectable, UnauthorizedException } from '@nestjs/common';
import { createHash, createHmac } from 'node:crypto';
import type { Request } from 'express';
import { equal } from '../../common/security/constant-time.js';
import { cutoff } from '../../config/retention.config.js';
import { PrismaService } from '../../database/prisma.service.js';
import { ChatWorkflowService } from '../chat-workflow/chat-workflow.service.js';
import type { MessengerEvent, MessengerItem } from './interfaces/messenger-event.interface.js';
import { messengerContact, messengerRecipient } from './messenger-contact.js';
import { fetchMessengerMedia, incomingMessengerMedia, messengerMediaUrl } from './messenger-media.js';
import { lockMessengerReceipts, messengerReceiptKey, recordMessengerRead } from './messenger-receipts.js';

type AttachmentMetadata = {
  file_url?: string;
  mime_type?: string;
  name?: string;
  image_data?: { url?: string; preview_url?: string };
};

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
      if (entry?.id !== pageId) continue;
      const changes = Array.isArray(entry.changes) ? entry.changes
        .filter(change => ['message_edits', 'message_reactions', 'message_deliveries', 'message_reads'].includes(change?.field ?? ''))
        .map(change => change.value) : [];
      const items: (MessengerItem | undefined)[] = [...(Array.isArray(entry.messaging) ? entry.messaging : []), ...changes];
      for (const item of items) {
        if (!item) continue;
        const message = item?.message;
        const fromPage: boolean = item.sender?.id === pageId;
        const customer: string | undefined = fromPage ? item.recipient?.id : item.sender?.id;
        const isReceipt = Boolean(item.delivery || item.read);
        if (typeof customer !== 'string' || !/^\d{1,40}$/.test(customer) || customer === pageId ||
          (!fromPage && item.recipient?.id !== pageId && !(isReceipt && item.recipient?.id == null))) continue;
        const contact = messengerContact(pageId, customer);
        const createdAt = new Date(item.timestamp ?? NaN);
        const edit = item.message_edit;
        if (edit) {
          const { mid, text, num_edit: version } = edit;
          if (typeof mid === 'string' && mid && mid.length <= 512 && typeof text === 'string' &&
            text.length <= 2000 && typeof version === 'number' && Number.isInteger(version) &&
            version >= 0 && version <= 2147483647 && Number.isFinite(+createdAt) && createdAt >= cutoff()) {
            await this.prisma.$executeRaw`
              UPDATE "Message" SET "originalBody" = COALESCE("originalBody", body), body = ${text},
                "editedAt" = ${createdAt}, "messengerEditVersion" = ${version}
              WHERE contact = ${contact} AND "providerMessageId" = ${mid} AND incoming = ${!fromPage}
                AND "createdAt" >= ${cutoff()}
                AND ("messengerEditVersion" IS NULL OR "messengerEditVersion" < ${version})`;
          }
          continue;
        }
        const reaction = item.reaction;
        if (reaction) {
          const { mid, action, emoji } = reaction;
          if (typeof mid === 'string' && mid && mid.length <= 512 && Number.isFinite(+createdAt) &&
            createdAt >= cutoff() && (action === 'unreact' || (action === 'react' && typeof emoji === 'string' && emoji && emoji.length <= 32))) {
            await this.recordReaction(contact, mid, fromPage, action === 'react' ? emoji! : null, createdAt);
          }
          continue;
        }
        if (fromPage) continue;
        if (item.delivery || item.read) {
          const rawWatermark = item.read?.watermark;
          const watermark = typeof rawWatermark === 'string' && /^\d{1,15}$/.test(rawWatermark)
            ? Number(rawWatermark) : rawWatermark;
          const mids = Array.isArray(item.delivery?.mids) ? item.delivery.mids.slice(0, 100)
            .filter((mid): mid is string => typeof mid === 'string' && Boolean(mid) && mid.length <= 512) : [];
          const keys = mids.map(mid => messengerReceiptKey(contact, mid));
          const readAt = typeof watermark === 'number' && Number.isSafeInteger(watermark) &&
            watermark >= +cutoff() && watermark <= Date.now() + 60_000 ? new Date(watermark) : undefined;
          if (keys.length || readAt) await this.prisma.$transaction(async transaction => {
            await lockMessengerReceipts(transaction, contact);
            if (keys.length) {
              await transaction.deliveryStatus.createMany({
                data: keys.map(whatsappId => ({ whatsappId, status: 'delivered', rank: 3 })),
                skipDuplicates: true
              });
              await transaction.message.updateMany({
                where: { contact, incoming: false, status: 'sent', whatsappId: { in: keys } },
                data: { status: 'delivered' }
              });
            }
            if (readAt) await recordMessengerRead(transaction, contact, readAt);
          });
          continue;
        }
        if (!message || message.is_echo || typeof message.mid !== 'string' || !message.mid || message.mid.length > 512 ||
            !Number.isFinite(+createdAt) || createdAt < cutoff()) continue;
        // Stable ID keeps webhook retries idempotent without changing IDs for WhatsApp messages.
        const id = 'messenger:' + createHash('sha256').update(JSON.stringify([contact, message.mid])).digest('hex');
        await this.prisma.$transaction(async transaction => {
          const known = await transaction.message.findFirst({
            where: { contact, contactName: { not: null }, createdAt: { gte: cutoff() } },
            select: { contactName: true }
          });
          const attachments = Array.isArray(message.attachments) ? message.attachments.slice(0, 30) : [];
          const quotedMid = message.reply_to?.mid;
          const quoted = typeof quotedMid === 'string' && quotedMid && quotedMid.length <= 512
            ? await transaction.message.findFirst({
              where: { contact, providerMessageId: quotedMid, createdAt: { gte: cutoff() } }, select: { id: true }
            }) : null;
          const inserted = await transaction.message.createMany({ skipDuplicates: true, data:
            (attachments.length ? attachments : [undefined]).map((attachment, index) => {
              const media = attachment && incomingMessengerMedia(attachment, message.mid!, index);
              const body = (index === 0 && typeof message.text === 'string' && message.text) ||
                (media ? `[${'audioMediaId' in media ? 'audio' : media.attachmentType}]` :
                  attachments.length ? '[Messenger attachment]' : '[Messenger message]');
              return {
                id: index ? `${id}:${index}` : id,
                contact, contactName: known?.contactName, body, incoming: true, status: 'received',
                providerMessageId: index === 0 ? message.mid : undefined, replyToId: index === 0 ? quoted?.id : undefined,
                createdAt: new Date(+createdAt + index), ...media
              };
            })
          });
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

  private recordReaction(contact: string, mid: string, fromPage: boolean, emoji: string | null, at: Date) {
    const timestamp = fromPage ? 'messengerPageReactionAt' : 'messengerCustomerReactionAt';
    const field = fromPage ? 'messengerPageReaction' : 'messengerCustomerReaction';
    return this.prisma.message.updateMany({
      where: { contact, providerMessageId: mid, createdAt: { gte: cutoff() },
        OR: [{ [timestamp]: null }, { [timestamp]: { lt: at } }] },
      data: { [field]: emoji, [timestamp]: at }
    });
  }

  async react(pageId: string, recipientId: string, contact: string, mid: string, emoji: string | null) {
    const credentials = this.pageCredentials(pageId);
    if (!credentials) throw new BadGatewayException('Messenger API configuration is missing.');
    const at = new Date();
    const response = await fetch(`https://graph.facebook.com/${credentials.version}/${pageId}/messages`, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + credentials.token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ recipient: { id: recipientId }, sender_action: emoji ? 'react' : 'unreact',
        payload: { message_id: mid, ...(emoji ? { reaction: emoji } : {}) } }),
      signal: AbortSignal.timeout(10_000)
    }).catch(() => null);
    if (!response?.ok) throw new BadGatewayException('Messenger could not apply this reaction.');
    await this.recordReaction(contact, mid, true, emoji, at);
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
    return (recipientId: string, message: object, replyMid?: string) => fetch(`https://graph.facebook.com/${version}/${pageId}/messages`, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        recipient: { id: recipientId }, messaging_type: 'RESPONSE', message,
        ...(replyMid ? { reply_to: { mid: replyMid } } : {})
      }),
      signal: AbortSignal.timeout(10_000)
    });
  }

  async uploadAttachment(pageId: string, type: string, blob: Blob, filename: string) {
    const credentials = this.pageCredentials(pageId);
    if (!credentials) throw new BadGatewayException('Messenger API configuration is missing.');
    const data = new FormData();
    data.set('message', JSON.stringify({ attachment: { type, payload: { is_reusable: true } } }));
    data.set('filedata', blob, filename);
    const response = await fetch(`https://graph.facebook.com/${credentials.version}/${pageId}/message_attachments`, {
      method: 'POST', headers: { Authorization: 'Bearer ' + credentials.token },
      body: data, signal: AbortSignal.timeout(10_000)
    });
    if (!response.ok) throw new BadGatewayException('Messenger could not upload this attachment.');
    const { attachment_id: id } = await response.json() as { attachment_id?: string };
    if (typeof id !== 'string' || !id) throw new BadGatewayException('Messenger did not return an attachment ID.');
    return id;
  }

  async downloadAttachment(pageId: string, reference: string, kind: string, range: string | undefined, signal: AbortSignal) {
    const credentials = this.pageCredentials(pageId);
    if (!credentials) throw new BadGatewayException('Messenger API configuration is missing.');
    const { mid, index, url } = JSON.parse(reference) as { mid?: string; index?: number; url?: string };
    const headers = range ? { Range: range } : undefined;
    const tried = new Set<string>();
    const load = async (value: unknown) => {
      const source = messengerMediaUrl(value);
      if (!source || tried.has(source.href)) return;
      tried.add(source.href);
      const file = await fetchMessengerMedia(source, headers, signal);
      if (file?.ok || file?.status === 416) return file;
      await file?.body?.cancel();
    };
    const direct = await load(url);
    if (direct) return { file: direct };
    if (typeof mid !== 'string' || !/^[\w.+:=/-]{1,512}$/.test(mid) || mid === '.' || mid === '..') {
      throw new BadGatewayException('Messenger media unavailable.');
    }
    const base = `https://graph.facebook.com/${credentials.version}/${encodeURIComponent(mid)}`;
    const graphOptions = { headers: { Authorization: 'Bearer ' + credentials.token }, redirect: 'error' as const, signal };
    if (kind === 'image') {
      const response = await fetch(base + '?fields=attachments{image_data,file_url,name}', graphOptions);
      if (response.ok) {
        const message = await response.json() as { attachments?: { data?: AttachmentMetadata[] } };
        const item = message.attachments?.data?.[index ?? 0];
        for (const candidate of [item?.image_data?.url, item?.file_url, item?.image_data?.preview_url]) {
          const file = await load(candidate);
          if (file) return { file, filename: item?.name };
        }
      } else {
        await response.body?.cancel();
      }
    }
    const metadata = await fetch(base + '/attachments?fields=file_url,mime_type,name', graphOptions);
    if (metadata.ok) {
      const { data } = await metadata.json() as { data?: AttachmentMetadata[] };
      const item = data?.[index ?? 0];
      const file = await load(item?.file_url);
      if (file) return { file, mimeType: item?.mime_type, filename: item?.name };
    } else {
      await metadata.body?.cancel();
    }
    throw new BadGatewayException('Messenger media unavailable.');
  }
}
