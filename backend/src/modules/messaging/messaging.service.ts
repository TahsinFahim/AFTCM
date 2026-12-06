import { Injectable, BadGatewayException, BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import type { Request } from 'express';
import { PrismaService } from '../../database/prisma.service.js';
import { AuthService } from '../auth/auth.service.js';
import { ChatWorkflowService } from '../chat-workflow/chat-workflow.service.js';
import { WhatsAppClient } from '../../integrations/whatsapp/whatsapp.client.js';
import { whatsappConfig } from '../../config/env.config.js';
import { requireJson } from '../../common/http/require-json.js';
import { cutoff, day } from '../../config/retention.config.js';
import { isAttachmentKind } from '../../integrations/whatsapp/media-format.js';
import type { TextReplyDto } from './dto/text-reply.dto.js';
import type { EditMessageDto } from './dto/edit-message.dto.js';
import type { AttachmentReplyDto } from './dto/attachment-reply.dto.js';
import type { Upload } from './interfaces/outbound-message.interface.js';
import type { WhatsAppUpload, WhatsAppSendResult } from '../../integrations/whatsapp/interfaces/whatsapp-api.interface.js';
import { validateAttachment } from './attachment.js';
import { MessengerService } from '../messenger/messenger.service.js';
import { messengerRecipient } from '../messenger/messenger-contact.js';
import { lockMessengerReceipts, messengerReadKey, messengerReceiptKey } from '../messenger/messenger-receipts.js';
import { InstagramService } from '../instagram/instagram.service.js';
import { instagramRecipient } from '../instagram/instagram-contact.js';
import { instagramReceiptKey, lockInstagramReceipt } from '../instagram/instagram-receipts.js';

@Injectable()
export class MessagingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auth: AuthService,
    private readonly workflow: ChatWorkflowService,
    private readonly whatsapp: WhatsAppClient,
    private readonly messenger: MessengerService,
    private readonly instagram: InstagramService
  ) {}

  async reply(request: Request, contact: string, body: TextReplyDto) {
    requireJson(request);
    const text = typeof body?.text === 'string' ? body.text.trim() : '';
    if (!text || text.length > 4096) throw new BadRequestException('Enter a valid reply.');
    return this.submitReply(request, contact, body?.id, text, body?.replyToId);
  }

  async edit(request: Request, contact: string, body: EditMessageDto) {
    requireJson(request);
    const user = await this.auth.currentUser(request);
    const { id, previousText } = body ?? {};
    const text = typeof body?.text === 'string' ? body.text.trim() : '';
    const limit = instagramRecipient(contact) ? 1000 : messengerRecipient(contact) ? 2000 : 4096;
    if (typeof id !== 'string' || !id || id.length > 100 || typeof previousText !== 'string' ||
      previousText.length > 4096 || !text || text.length > limit || previousText === text) {
      throw new BadRequestException('Enter a valid message edit.');
    }
    return this.prisma.$transaction(async transaction => {
      await this.workflow.requireReplyPermission(transaction, contact, user);
      const editedAt = new Date();
      const updated = await transaction.message.updateMany({
        where: {
          id, contact, senderId: user.id, incoming: false, body: previousText,
          attachmentId: null, attachmentType: null, attachmentFilename: null, audioMediaId: null,
          createdAt: { gte: cutoff() }, status: { in: ['accepted', 'sent', 'delivered', 'read'] }
        },
        data: { body: text, editedAt }
      });
      if (!updated.count) throw new ConflictException('This message cannot be edited or has changed. Reopen it and try again.');
      await transaction.message.updateMany({
        where: { id, originalBody: null },
        data: { originalBody: previousText }
      });
      return { id, body: text, editedAt };
    });
  }

  async react(request: Request, contact: string, id: unknown, emoji: unknown) {
    requireJson(request);
    const user = await this.auth.currentUser(request);
    const recipient = messengerRecipient(contact);
    if (!recipient || typeof id !== 'string' || !id || id.length > 100 ||
      (emoji !== null && (typeof emoji !== 'string' || !['👍', '❤️', '😂', '😮', '😢', '😠', '👎'].includes(emoji)))) {
      throw new BadRequestException('Invalid Messenger reaction.');
    }
    const [message, latestIncoming] = await this.prisma.$transaction(async transaction => {
      await this.workflow.requireReplyPermission(transaction, contact, user);
      return Promise.all([
        transaction.message.findFirst({
          where: { id, contact, createdAt: { gte: cutoff() }, status: { in: ['received', 'sent', 'delivered', 'read'] } },
          select: { providerMessageId: true }
        }),
        transaction.message.findFirst({
          where: { contact, incoming: true }, orderBy: { createdAt: 'desc' }, select: { createdAt: true }
        })
      ]);
    });
    if (!message?.providerMessageId) throw new BadRequestException('This message is unavailable for reactions.');
    if (!latestIncoming || Date.now() - +latestIncoming.createdAt >= day) {
      throw new BadRequestException('The 24-hour messaging window is closed.');
    }
    await this.messenger.react(recipient.pageId, recipient.recipientId, contact, message.providerMessageId, emoji);
    return { id };
  }

  async sendAttachment(request: Request, contact: string, id: AttachmentReplyDto["id"],
    voice: AttachmentReplyDto["voice"], replyToId: AttachmentReplyDto["replyToId"], file: Upload | undefined, batchId?: unknown) {
    if (request.get('x-inbox-upload') !== '1') throw new ForbiddenException();
    const attachment = validateAttachment(file);
    if (batchId !== undefined && (attachment.type !== 'image' || typeof batchId !== 'string' ||
      !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(batchId))) {
      throw new BadRequestException('Invalid image batch.');
    }
    return this.submitReply(request, contact, id, `[${attachment.type}] ${attachment.filename}`, replyToId, {
      ...attachment, voice: voice === 'true' && attachment.mime === 'audio/ogg', batchId: typeof batchId === 'string' ? batchId : undefined
    });
  }

  private async submitReply(request: Request, contact: string, id: unknown, text: string, replyToId: unknown,
    attachment?: ReturnType<typeof validateAttachment> & { voice: boolean; batchId?: string }) {
    const user = await this.auth.currentUser(request);
    if (typeof id !== 'string' || !/^[a-f0-9-]{36}$/i.test(id)) throw new BadRequestException('Enter a valid reply.');
    const messenger = messengerRecipient(contact);
    const instagram = instagramRecipient(contact);
    if (instagram && (attachment || text.length > 1000)) {
      throw new BadRequestException('Instagram currently supports text replies up to 1,000 characters.');
    }
    if (messenger && !attachment && text.length > 2000) {
      throw new BadRequestException('Messenger replies support up to 2,000 characters.');
    }
    const last = await this.prisma.message.findFirst({ where: { contact, incoming: true }, orderBy: { createdAt: 'desc' } });
    if (!last || Date.now() - +last.createdAt >= day) throw new BadRequestException('The 24-hour reply window is closed.');
    if (replyToId !== undefined && (typeof replyToId !== 'string' || !replyToId || replyToId.length > 100)) {
      throw new BadRequestException('Invalid quoted message.');
    }
    const quoted = typeof replyToId === 'string' ? await this.prisma.message.findFirst({
      where: { id: replyToId, contact, status: { notIn: ['failed', 'pending'] }, createdAt: { gte: cutoff() } },
      select: { id: true, whatsappId: true, providerMessageId: true }
    }) : null;
    if (replyToId !== undefined && (!quoted || (!messenger && !instagram && !quoted.whatsappId))) {
      throw new BadRequestException('The quoted message is no longer available.');
    }
    const { version, phoneId, token } = whatsappConfig();
    const sendMessenger = messenger && this.messenger.senderFor(messenger.pageId);
    const sendInstagram = instagram && this.instagram.senderFor(instagram.accountId);
    const whatsapp = version && phoneId && token ? { version, phoneId, token } : undefined;
    if (!sendMessenger && !sendInstagram && !whatsapp) throw new BadGatewayException('WhatsApp API configuration is missing.');
    const previewAttachment = attachment && isAttachmentKind(attachment.type) ? attachment : undefined;
    const accepted = await this.prisma.$transaction(async transaction => {
      await this.workflow.requireReplyPermission(transaction, contact, user);
      return transaction.message.createMany({ skipDuplicates: true, data: {
        id, contact, contactName: last.contactName, body: text, incoming: false, status: 'pending', senderId: user.id, replyToId: quoted?.id,
        attachmentType: previewAttachment?.type, attachmentMimeType: previewAttachment?.mime, attachmentFilename: previewAttachment?.filename,
        attachmentBatchId: attachment?.batchId
      } });
    });
    if (!accepted.count) {
      if (!attachment && !messenger && !instagram) return { id };
      const existing = await this.prisma.message.findFirst({ where: { id, contact, senderId: user.id }, select: { status: true } });
      if (!existing) throw new ConflictException('Message ID already in use.');
      return { id, status: existing.status };
    }
    if (instagram && sendInstagram) {
      const result = await sendInstagram(instagram.recipientId, text).catch(() => ({ status: 'unconfirmed', mid: undefined }));
      const key = result.mid ? instagramReceiptKey(contact, result.mid) : undefined;
      const status = await this.prisma.$transaction(async transaction => {
        if (key) await lockInstagramReceipt(transaction, key);
        const receipt = key ? await transaction.deliveryStatus.findUnique({ where: { whatsappId: key } }) : undefined;
        const status = receipt?.status === 'read' ? 'read' : result.status;
        await transaction.message.update({ where: { id }, data: { status, whatsappId: key } });
        return status;
      });
      return { id, status };
    }
    if (messenger && sendMessenger) {
      let status = 'unconfirmed';
      let reference: string | undefined;
      let receiptKey: string | undefined;
      let providerMessageId: string | undefined;
      let submittedAt: Date | undefined;
      let attemptedSend = false;
      try {
        let message: object = { text };
        if (attachment) {
          const type = attachment.type === 'document' ? 'file' : attachment.type;
          const blob = new Blob([Uint8Array.from(attachment.file.buffer)], { type: attachment.mime });
          const attachmentId = await this.messenger.uploadAttachment(messenger.pageId, type, blob, attachment.filename);
          message = { attachment: { type, payload: { attachment_id: attachmentId } } };
        }
        attemptedSend = true;
        submittedAt = new Date();
        const response = await sendMessenger(messenger.recipientId, message, quoted?.providerMessageId ?? undefined);
        if (response.ok) {
          const result = await response.json() as { message_id?: string };
          if (typeof result.message_id === 'string' && result.message_id) {
            status = 'sent';
            providerMessageId = result.message_id;
            receiptKey = messengerReceiptKey(contact, result.message_id);
            if (attachment) reference = JSON.stringify({ mid: result.message_id, index: 0 });
          }
        } else if (response.status < 500) {
          status = 'failed';
        }
      } catch {
        if (!attemptedSend) status = 'failed';
      }
      await this.prisma.$transaction(async transaction => {
        if (receiptKey && submittedAt) {
          await lockMessengerReceipts(transaction, contact);
          const receipts = await transaction.deliveryStatus.findMany({
            where: { whatsappId: { in: [receiptKey, messengerReadKey(contact)] } }
          });
          if (receipts.some(receipt => receipt.status === 'read' && receipt.updatedAt >= submittedAt!)) status = 'read';
          else if (receipts.some(receipt => receipt.whatsappId === receiptKey)) status = 'delivered';
        }
        await transaction.message.update({ where: { id }, data: {
          status, whatsappId: receiptKey, providerMessageId, createdAt: receiptKey ? submittedAt : undefined,
          ...(attachment?.type === 'audio' ? { audioMediaId: reference, audioMimeType: attachment.mime } : { attachmentId: reference })
        } });
      });
      return { id, status };
    }
    if (!whatsapp) throw new BadGatewayException('WhatsApp API configuration is missing.');
    let status = 'unconfirmed';
    let whatsappId: string | undefined;
    let audioMediaId: string | undefined;
    let attachmentId: string | undefined;
    let attemptedSend = false;
    try {
      let payload: object = { type: 'text', text: { body: text } };
      if (attachment) {
        const data = new FormData();
        data.set('messaging_product', 'whatsapp');
        data.set('file', new Blob([Uint8Array.from(attachment.file.buffer)], { type: attachment.mime }), attachment.filename);
        const upload = await this.whatsapp.upload(whatsapp, data);
        if (!upload.ok) throw new Error('Media upload failed');
        const { id: mediaId } = await upload.json() as WhatsAppUpload;
        if (typeof mediaId !== 'string' || !/^\d{1,40}$/.test(mediaId)) throw new Error('Invalid media ID');
        if (attachment.type === 'audio') audioMediaId = mediaId;
        else attachmentId = mediaId;
        payload = { type: attachment.type, [attachment.type]: {
          id: mediaId,
          ...(attachment.type === 'document' ? { filename: attachment.filename } : {}),
          ...(attachment.voice ? { voice: true } : {})
        } };
      }
      attemptedSend = true;
      const response = await this.whatsapp.send(whatsapp, {
        messaging_product: "whatsapp", to: contact, ...payload,
        ...(quoted?.whatsappId ? { context: { message_id: quoted.whatsappId } } : {})
      });
      if (response.ok) {
        const result = await response.json() as WhatsAppSendResult;
        whatsappId = result.messages?.[0]?.id;
        if (whatsappId) status = 'accepted';
      } else if (response.status < 500) {
        status = 'failed';
      }
    } catch {
      if (!attemptedSend) status = 'failed';
    }
    await this.prisma.$transaction(async transaction => {
      if (whatsappId) await transaction.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${whatsappId}, 0))`;
      await transaction.message.update({ where: { id }, data: {
        whatsappId, status, attachmentId, audioMediaId, audioMimeType: audioMediaId ? attachment?.mime : undefined
      } });
      if (whatsappId) {
        await transaction.$executeRaw`UPDATE "Message" SET status = d.status FROM "DeliveryStatus" d
          WHERE "Message".id = ${id} AND d."whatsappId" = ${whatsappId}`;
      }
    });
    return attachment ? { id, status } : { id };
  }

}
