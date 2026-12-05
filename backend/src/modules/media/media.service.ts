import { Injectable, BadGatewayException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import type { Request, Response } from 'express';
import { PrismaService } from '../../database/prisma.service.js';
import { AuthService } from '../auth/auth.service.js';
import { ChatWorkflowService } from '../chat-workflow/chat-workflow.service.js';
import { WhatsAppClient } from '../../integrations/whatsapp/whatsapp.client.js';
import { whatsappConfig } from '../../config/env.config.js';
import { mediaRetention } from '../../config/retention.config.js';
import { audioType, isAttachmentKind, safeFilename } from '../../integrations/whatsapp/media-format.js';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as NodeReadableStream } from 'node:stream/web';
import type { MediaStream } from './interfaces/media-stream.interface.js';
import { MessengerService } from '../messenger/messenger.service.js';
import { messengerRecipient } from '../messenger/messenger-contact.js';

@Injectable()
export class MediaService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auth: AuthService,
    private readonly workflow: ChatWorkflowService,
    private readonly whatsapp: WhatsAppClient,
    private readonly messenger: MessengerService
  ) {}

  async playAudio(request: Request, id: string, response: Response) {
    response.setHeader('Cache-Control', 'private, no-store');
    const user = await this.auth.currentUser(request);
    const message = await this.prisma.message.findFirst({
      where: { id, status: { not: 'failed' }, createdAt: { gte: new Date(Date.now() - mediaRetention) } },
      select: { contact: true, audioMediaId: true, audioMimeType: true }
    });
    if (!message?.audioMediaId) throw new NotFoundException('Audio unavailable.');
    await this.workflow.requireVisibleChat(message.contact, user);
    return this.streamMedia(request, response, message.contact, { id: message.audioMediaId, kind: 'audio', storedMime: message.audioMimeType });
  }

  async openAttachment(request: Request, id: string, response: Response) {
    response.setHeader('Cache-Control', 'private, no-store');
    const user = await this.auth.currentUser(request);
    const message = await this.prisma.message.findFirst({
      where: { id, status: { not: 'failed' }, createdAt: { gte: new Date(Date.now() - mediaRetention) } },
      select: { contact: true, attachmentId: true, attachmentType: true, attachmentMimeType: true, attachmentFilename: true }
    });
    if (!message?.attachmentId || !isAttachmentKind(message.attachmentType)) throw new NotFoundException('Attachment unavailable.');
    await this.workflow.requireVisibleChat(message.contact, user);
    return this.streamMedia(request, response, message.contact, {
      id: message.attachmentId, kind: message.attachmentType, storedMime: message.attachmentMimeType, filename: message.attachmentFilename
    });
  }

  private async streamMedia(request: Request, response: Response, contact: string, { id, kind, storedMime, filename }: MediaStream) {
    const messenger = messengerRecipient(contact);
    const { version, phoneId, token } = whatsappConfig();
    const whatsapp = version && phoneId && token ? { version, phoneId, token } : undefined;
    if (!messenger && !whatsapp) throw new ServiceUnavailableException('Media unavailable.');
    const controller = new AbortController();
    const cancel = () => controller.abort();
    response.once('close', cancel);
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(20_000)]);
    const previewPdf = kind === 'document' && request.query.preview === 'pdf';
    try {
      const range = request.get('range');
      const media = messenger ? await this.messenger.downloadAttachment(messenger.pageId, id, kind, range, signal) :
        whatsapp ? await this.whatsapp.download(whatsapp, id, range, signal) : undefined;
      if (!media) throw new ServiceUnavailableException('Media unavailable.');
      const { file, mimeType } = media;
      const downloadName = 'filename' in media && typeof media.filename === 'string' ? media.filename : filename;
      if (file.status === 416) {
        const contentRange = file.headers.get('content-range');
        if (contentRange) response.setHeader('Content-Range', contentRange);
        await file.body?.cancel();
        response.status(416).end();
        return;
      }
      const types = [file.headers.get('content-type'), mimeType, storedMime];
      const upstreamType = file.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase();
      const metadataType = mimeType?.split(';', 1)[0].trim().toLowerCase();
      const verifiedPdf = upstreamType === 'application/pdf' ||
        ((!upstreamType || upstreamType === 'application/octet-stream') && metadataType === 'application/pdf');
      if (previewPdf && file.ok && !verifiedPdf) {
        await file.body?.cancel();
        throw new NotFoundException('PDF preview unavailable.');
      }
      const type = kind === 'audio' ? types.map(value => {
        const mime = value?.split(';', 1)[0].trim().toLowerCase();
        if (messenger && mime === 'audio/webm') return mime;
        if (messenger && mime === 'audio/x-m4a') return 'audio/mp4';
        return audioType(value);
      }).find(Boolean) :
        kind === 'document' ? previewPdf ? 'application/pdf' : 'application/octet-stream' :
          types.map(value => value?.split(';', 1)[0].trim().toLowerCase()).find(value =>
            kind === 'image' ? value === 'image/jpeg' || value === 'image/png' ||
              Boolean(messenger && (value === 'image/gif' || value === 'image/webp'))
              : value === 'video/mp4' || Boolean(messenger && value === 'video/webm'));
      if (!file.ok || !file.body || !type) {
        await file.body?.cancel();
        throw new BadGatewayException('Could not load media.');
      }
      response.status(file.status);
      response.setHeader('Content-Type', type);
      response.setHeader('X-Content-Type-Options', 'nosniff');
      if (kind === 'document') {
        const name = encodeURIComponent(safeFilename(downloadName, 'Attachment')).replace(/['()*]/g,
          character => '%' + character.charCodeAt(0).toString(16));
        response.setHeader('Content-Disposition', `${previewPdf ? 'inline' : 'attachment'}; filename*=UTF-8''${name}`);
      }
      for (const name of ['content-range', 'accept-ranges', 'content-length']) {
        const value = file.headers.get(name);
        if (value && (name !== 'content-length' || !file.headers.has('content-encoding'))) response.setHeader(name, value);
      }
      await pipeline(Readable.fromWeb(file.body as unknown as NodeReadableStream), response);
    } catch (error) {
      if (response.destroyed) return;
      if (response.headersSent) response.destroy();
      else if (error instanceof NotFoundException || error instanceof BadGatewayException) throw error;
      else throw new BadGatewayException('Could not load media.');
    } finally {
      response.off('close', cancel);
    }
  }

}
