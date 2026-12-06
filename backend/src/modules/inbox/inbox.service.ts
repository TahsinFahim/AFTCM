import { Injectable, BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import type { Request } from 'express';
import { Prisma, PrismaService } from '../../database/prisma.service.js';
import { AuthService } from '../auth/auth.service.js';
import { ChatWorkflowService } from '../chat-workflow/chat-workflow.service.js';
import { requireJson } from '../../common/http/require-json.js';
import { cutoff, mediaRetention, pendingTimeout } from '../../config/retention.config.js';
import { isAttachmentKind } from '../../integrations/whatsapp/media-format.js';
import type { ChatSummary } from './interfaces/chat-summary.interface.js';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface.js';
import { decodeCursor, encodeCursor } from './inbox-cursor.js';
import { messengerContactPrefix } from '../messenger/messenger-contact.js';
import { MessengerService } from '../messenger/messenger.service.js';
import { InstagramService } from '../instagram/instagram.service.js';
import { instagramContactPrefix } from '../instagram/instagram-contact.js';

type ConversationCounts = { mine: number; unassigned: number; all: number; unread: number; assignedUnread: number };
type JsonChatSummary = Omit<ChatSummary, 'createdAt' | 'latestIncomingAt' | 'resolvedAt'> & {
  createdAt: string;
  latestIncomingAt: string | null;
  resolvedAt: string | null;
};
const conversationPageSize = 50;
const messagePageSize = 100;

@Injectable()
export class InboxService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auth: AuthService,
    private readonly workflow: ChatWorkflowService,
    private readonly messenger: MessengerService,
    private readonly instagram: InstagramService
  ) {}

  private conversationRows(user: AuthenticatedUser, contact?: string) {
    const retainedSince = cutoff();
    return Prisma.sql`SELECT latest.*, incoming.id AS "latestIncomingId", incoming."createdAt" AS "latestIncomingAt",
      unread.count AS "unreadCount", workflow."resolvedAt", workflow."assignedToId", assignee.name AS "assignedToName"
    FROM (
      SELECT DISTINCT ON (contact) contact, "contactName", body, "createdAt"
      FROM "Message" WHERE "createdAt" >= ${retainedSince}
        ${contact ? Prisma.sql`AND contact = ${contact}` : Prisma.empty}
      ORDER BY contact, "createdAt" DESC, id DESC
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
    `;
  }

  async chats(request: Request, scope?: string, options?: Record<string, unknown>) {
    const user = await this.auth.currentUser(request);
    const allAssigned = scope === 'assigned';
    if (allAssigned && !user.admin) throw new ForbiddenException();
    const paged = options?.paged === '1';
    const channel = options?.channel;
    const messenger = Prisma.sql`starts_with(contact, ${messengerContactPrefix})`;
    const instagram = Prisma.sql`starts_with(contact, ${instagramContactPrefix})`;
    const channelFilter = channel === 'messenger' ? messenger
      : channel === 'instagram' ? instagram
        : channel === 'whatsapp' ? Prisma.sql`NOT ${messenger} AND NOT ${instagram}` : Prisma.sql`TRUE`;
    const visible = Prisma.sql`("assignedToId" IS NULL OR "assignedToId" = ${user.id})`;
    const assigned = user.admin ? Prisma.sql`"assignedToId" IS NOT NULL` : Prisma.sql`FALSE`;
    const rows = this.conversationRows(user);
    if (!paged) {
      return this.prisma.$queryRaw<ChatSummary[]>`SELECT * FROM (${rows}) chats WHERE ${allAssigned ? assigned : visible} AND ${channelFilter}
        ORDER BY "createdAt" DESC, contact DESC`;
    }

    const before = decodeCursor(options?.before);
    const filter = options?.filter;
    const search = typeof options?.search === 'string' ? options.search.trim().toLowerCase().slice(0, 200) : '';
    const selectedContact = typeof options?.selected === 'string' ? options.selected : '';
    const open = Prisma.sql`"resolvedAt" IS NULL`;
    const mine = Prisma.sql`"assignedToId" = ${user.id}`;
    const unassigned = Prisma.sql`"assignedToId" IS NULL`;
    const unread = Prisma.sql`"unreadCount" > 0`;
    const filterSql = filter === 'Resolved' ? Prisma.sql`"resolvedAt" IS NOT NULL`
      : filter === 'Mine' ? Prisma.sql`${open} AND ${mine}`
      : filter === 'Unassigned' ? Prisma.sql`${open} AND ${unassigned}`
      : filter === 'Unread' ? Prisma.sql`${open} AND ${unread}` : open;
    const firstPage = !before;
    const [page] = await this.prisma.$queryRaw<{ items: JsonChatSummary[]; selected: JsonChatSummary | null; counts: ConversationCounts | null }[]>`
      WITH chats AS (SELECT * FROM (${rows}) available WHERE ${channelFilter}), page AS (
        SELECT * FROM chats
        WHERE ${allAssigned ? assigned : Prisma.sql`${visible} AND ${filterSql}`}
          AND strpos(lower(concat_ws(' ', "contactName", contact, body)), ${search}) > 0
          ${before ? Prisma.sql`AND ("createdAt", contact) < (timezone('UTC', ${before.createdAt}::timestamptz), ${before.key})` : Prisma.empty}
        ORDER BY "createdAt" DESC, contact DESC
        LIMIT ${conversationPageSize + 1}
      )
      SELECT COALESCE((SELECT json_agg(page ORDER BY "createdAt" DESC, contact DESC) FROM page), '[]'::json) AS items,
        (SELECT row_to_json(chats) FROM chats WHERE contact = ${selectedContact} AND ${allAssigned ? assigned : visible}) AS selected,
        ${firstPage ? Prisma.sql`(SELECT json_build_object(
          'mine', count(*) FILTER (WHERE ${open} AND ${mine}),
          'unassigned', count(*) FILTER (WHERE ${open} AND ${unassigned}),
          'all', count(*) FILTER (WHERE ${open} AND ${visible}),
          'unread', count(*) FILTER (WHERE ${open} AND ${visible} AND ${unread}),
          'assignedUnread', count(*) FILTER (WHERE ${assigned} AND ${unread})
        ) FROM chats)` : Prisma.sql`NULL`} AS counts`;
    // PostgreSQL JSON timestamps from these timestamp-without-time-zone columns are UTC.
    const normalize = (chat: JsonChatSummary): ChatSummary => ({
      ...chat,
      createdAt: new Date(chat.createdAt + 'Z'),
      latestIncomingAt: chat.latestIncomingAt ? new Date(chat.latestIncomingAt + 'Z') : null,
      resolvedAt: chat.resolvedAt ? new Date(chat.resolvedAt + 'Z') : null
    });
    const items = page.items.slice(0, conversationPageSize).map(normalize);
    const last = items.at(-1);
    return { counts: page.counts, selected: page.selected ? normalize(page.selected) : null, items,
      nextCursor: last && page.items.length > conversationPageSize ? encodeCursor(last.createdAt, last.contact) : null };
  }

  async open(request: Request, contact: string) {
    requireJson(request);
    const started = performance.now();
    const user = await this.auth.currentUser(request);
    const authenticated = performance.now();
    await this.workflow.changeForUser(user, contact, { action: 'open' });
    const assigned = performance.now();
    await Promise.all([this.messenger.resolveContactName(contact), this.instagram.resolveContactName(contact)]);
    const named = performance.now();
    const response = await this.threadWithSummary(user, contact);
    const timing = [
      ['auth', authenticated - started], ['assignment', assigned - authenticated],
      ['contact_name', named - assigned], ['history_and_summary', performance.now() - named]
    ].map(([name, duration]) => `${name};dur=${Number(duration).toFixed(1)}`).join(', ');
    return { response, timing };
  }

  private async threadWithSummary(user: AuthenticatedUser, contact: string) {
    const [page, [chat]] = await Promise.all([
      this.messagePage(contact, undefined, true),
      this.prisma.$queryRaw<ChatSummary[]>`SELECT * FROM (${this.conversationRows(user, contact)}) chat
        WHERE ${user.admin ? Prisma.sql`TRUE` : Prisma.sql`"assignedToId" = ${user.id} OR "assignedToId" IS NULL`}`
    ]);
    if (!chat) throw new NotFoundException('Conversation unavailable.');
    return { chat, ...page };
  }

  async chat(request: Request, contact: string, query?: unknown, paged = false, cursor?: unknown, includeSummary = false) {
    const user = await this.auth.currentUser(request);
    await this.workflow.requireVisibleChat(contact, user);
    if (paged && includeSummary && query === undefined && cursor === undefined) return this.threadWithSummary(user, contact);
    const page = await this.messagePage(contact, query, paged, cursor);
    return paged ? page : page.items;
  }

  private async messagePage(contact: string, query: unknown, paged: boolean, cursor?: unknown) {
    if (query !== undefined && (typeof query !== 'string' || query.length > 100)) throw new BadRequestException('Invalid search.');
    const term = typeof query === 'string' ? query.trim().replace(/[\\%_]/g, '\\$&') : '';
    const before = paged ? decodeCursor(cursor) : undefined;
    const messages = await this.prisma.message.findMany({
      where: { contact, createdAt: { gte: cutoff() }, AND: [
        ...(before ? [{ OR: [{ createdAt: { lt: before.createdAt } }, { createdAt: before.createdAt, id: { lt: before.key } }] }] : []),
        ...(term ? [{ OR: [
        { body: { contains: term, mode: 'insensitive' as const } },
        { attachmentFilename: { contains: term, mode: 'insensitive' as const } }
      ] }] : [])] },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: messagePageSize + Number(paged),
      omit: { originalBody: true, messengerPageReactionAt: true, messengerCustomerReactionAt: true },
      include: {
        sender: { select: { name: true } },
        replyTo: { select: { id: true, body: true, incoming: true, contactName: true, attachmentFilename: true, sender: { select: { name: true } } } }
      }
    });
    const staleBefore = Date.now() - pendingTimeout;
    const mediaCutoff = Date.now() - mediaRetention;
    const items = messages.slice(0, messagePageSize).reverse().map(({ providerMessageId, audioMediaId, audioMimeType, attachmentId, attachmentType, attachmentMimeType, attachmentFilename, ...message }) => ({
      ...message,
      nativeQuoteAvailable: Boolean(providerMessageId),
      status: message.status === 'pending' && +message.createdAt < staleBefore ? 'unconfirmed' : message.status,
      ...(audioMediaId && message.status !== 'failed' && +message.createdAt >= mediaCutoff ? { audioAvailable: true } : {}),
      ...(isAttachmentKind(attachmentType) ? { attachment: {
        kind: attachmentType, filename: attachmentFilename,
        ...(attachmentType === 'document' && attachmentMimeType?.split(';', 1)[0].trim().toLowerCase() === 'application/pdf'
          ? { preview: 'pdf' } : {}),
        available: Boolean(attachmentId && message.status !== 'failed' && +message.createdAt >= mediaCutoff)
      } } : {})
    }));
    return { items, nextCursor: messages.length > messagePageSize
      ? encodeCursor(items[0].createdAt, items[0].id) : null };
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
