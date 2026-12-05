import { Injectable, BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import type { Request } from 'express';
import { Prisma, PrismaService } from '../../database/prisma.service.js';
import { AuthService } from '../auth/auth.service.js';
import { ChatWorkflowService } from '../chat-workflow/chat-workflow.service.js';
import { requireJson } from '../../common/http/require-json.js';
import { cutoff, mediaRetention, pendingTimeout } from '../../config/retention.config.js';
import { isAttachmentKind } from '../../integrations/whatsapp/media-format.js';
import type { ChatSummary } from './interfaces/chat-summary.interface.js';

@Injectable()
export class InboxService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auth: AuthService,
    private readonly workflow: ChatWorkflowService
  ) {}

  async chats(request: Request, scope?: string) {
    const user = await this.auth.currentUser(request);
    const allAssigned = scope === 'assigned';
    if (allAssigned && !user.admin) throw new ForbiddenException();
    const retainedSince = cutoff();
    return this.prisma.$queryRaw<ChatSummary[]>`SELECT latest.*, incoming.id AS "latestIncomingId", incoming."createdAt" AS "latestIncomingAt",
      unread.count AS "unreadCount", workflow."resolvedAt", workflow."assignedToId", assignee.name AS "assignedToName"
    FROM (
      SELECT DISTINCT ON (contact) contact, "contactName", body, "createdAt"
      FROM "Message" WHERE "createdAt" >= ${retainedSince} ORDER BY contact, "createdAt" DESC, id DESC
    ) latest
    LEFT JOIN LATERAL (
      SELECT id, "createdAt" FROM "Message"
      WHERE contact = latest.contact AND incoming AND "createdAt" >= ${retainedSince}
      ORDER BY "createdAt" DESC, id DESC LIMIT 1
    ) incoming ON true
    LEFT JOIN "ConversationRead" seen ON seen.contact = latest.contact AND seen."userId" = ${user.id}
    LEFT JOIN "ChatWorkflow" workflow ON workflow.contact = latest.contact
    LEFT JOIN "User" assignee ON assignee.id = workflow."assignedToId"
    JOIN LATERAL (
      SELECT count(*)::integer AS count FROM "Message"
      WHERE contact = latest.contact AND incoming AND "createdAt" >= ${retainedSince}
        AND (seen."messageId" IS NULL OR ("createdAt", id) > (seen."messageAt", seen."messageId"))
    ) unread ON true
    WHERE ${allAssigned ? Prisma.sql`workflow."assignedToId" IS NOT NULL` :
      Prisma.sql`(workflow."assignedToId" IS NULL OR workflow."assignedToId" = ${user.id})`}
    ORDER BY latest."createdAt" DESC`;
  }

  async chat(request: Request, contact: string, query?: unknown) {
    const user = await this.auth.currentUser(request);
    await this.workflow.requireVisibleChat(contact, user);
    if (query !== undefined && (typeof query !== 'string' || query.length > 100)) throw new BadRequestException('Invalid search.');
    const term = typeof query === 'string' ? query.trim().replace(/[\\%_]/g, '\\$&') : '';
    const messages = await this.prisma.message.findMany({
      where: { contact, createdAt: { gte: cutoff() }, ...(term ? { OR: [
        { body: { contains: term, mode: 'insensitive' } },
        { attachmentFilename: { contains: term, mode: 'insensitive' } }
      ] } : {}) },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 100,
      include: {
        sender: { select: { name: true } },
        replyTo: { select: { id: true, body: true, incoming: true, contactName: true, attachmentFilename: true, sender: { select: { name: true } } } }
      }
    });
    const staleBefore = Date.now() - pendingTimeout;
    const mediaCutoff = Date.now() - mediaRetention;
    return messages.reverse().map(({ audioMediaId, audioMimeType, attachmentId, attachmentType, attachmentMimeType, attachmentFilename, ...message }) => ({
      ...message,
      status: message.status === 'pending' && +message.createdAt < staleBefore ? 'unconfirmed' : message.status,
      ...(audioMediaId && message.status !== 'failed' && +message.createdAt >= mediaCutoff ? { audioAvailable: true } : {}),
      ...(isAttachmentKind(attachmentType) ? { attachment: {
        kind: attachmentType, filename: attachmentFilename,
        available: Boolean(attachmentId && message.status !== 'failed' && +message.createdAt >= mediaCutoff)
      } } : {})
    }));
  }

  async markSeen(request: Request, contact: string, id: unknown) {
    requireJson(request);
    const user = await this.auth.currentUser(request);
    if (typeof id !== 'string' || !id || id.length > 100) throw new BadRequestException('Invalid message.');
    await this.workflow.requireVisibleChat(contact, user);
    const message = await this.prisma.message.findFirst({
      where: { id, contact, incoming: true, createdAt: { gte: cutoff() } },
      select: { id: true, createdAt: true }
    });
    if (!message) throw new NotFoundException('Message unavailable.');
    await this.prisma.$executeRaw`INSERT INTO "ConversationRead" ("userId", contact, "messageAt", "messageId")
      VALUES (${user.id}, ${contact}, ${message.createdAt}, ${message.id})
      ON CONFLICT ("userId", contact) DO UPDATE SET "messageAt" = EXCLUDED."messageAt", "messageId" = EXCLUDED."messageId"
      WHERE ("ConversationRead"."messageAt", "ConversationRead"."messageId") < (EXCLUDED."messageAt", EXCLUDED."messageId")`;
  }

}
