import 'reflect-metadata';
import { createHash, createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as NodeReadableStream } from 'node:stream/web';
import { pathToFileURL } from 'node:url';
import {
  BadGatewayException, BadRequestException, Body, ConflictException, Controller, ForbiddenException,
  Get, HttpCode, Module, NotFoundException, Param, Patch, Post, Query, Req, Res, ServiceUnavailableException,
  UnauthorizedException, UploadedFile, UseInterceptors
} from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FileInterceptor } from '@nestjs/platform-express';
import { Prisma, PrismaClient } from '../generated/prisma/index.js';
import type { Express, Request, Response } from 'express';

const db = new PrismaClient();
const day = 86_400_000;
const pendingTimeout = 5 * 60_000;
const cutoff = () => new Date(Date.now() - 20 * day);
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const userFields = { id: true, email: true, name: true, active: true, admin: true } as const;
const cookie = { httpOnly: true, sameSite: 'strict' as const, secure: process.env.NODE_ENV === 'production', path: '/' };

function passwordHash(password: string, salt = randomBytes(16).toString('hex')) {
  return salt + ':' + scryptSync(password, salt, 64).toString('hex');
}

function equal(first: string, second: string) {
  const a = Buffer.from(first);
  const b = Buffer.from(second);
  return a.length === b.length && timingSafeEqual(a, b);
}

function sessionId(request: Request) {
  const token = request.headers.cookie?.match(/(?:^|;\s*)inbox_session=([a-f0-9]{64})(?:;|$)/)?.[1];
  return token ? hash(token) : undefined;
}

async function currentUser(request: Request) {
  const id = sessionId(request);
  if (!id) throw new UnauthorizedException();
  const session = await db.session.findUnique({ where: { id }, include: { user: { select: userFields } } });
  if (!session?.user.active || session.expiresAt <= new Date()) throw new UnauthorizedException();
  return session.user;
}

function requireJson(request: Request) {
  if (!request.is('application/json')) throw new BadRequestException('JSON required');
}

async function administrator(request: Request) {
  if (!(await currentUser(request)).admin) throw new ForbiddenException();
}

async function requireVisibleChat(contact: string, user: { id: string; admin: boolean }) {
  if (user.admin) return;
  const workflow = await db.chatWorkflow.findUnique({ where: { contact }, select: { assignedToId: true } });
  if (workflow?.assignedToId && workflow.assignedToId !== user.id) {
    throw new ForbiddenException('This conversation is assigned to another team member.');
  }
}

async function lockChat(transaction: Prisma.TransactionClient, contact: string) {
  await transaction.chatWorkflow.createMany({ data: { contact }, skipDuplicates: true });
  const [workflow] = await transaction.$queryRaw<{ assignedToId: string | null; resolvedAt: Date | null }[]>`
    SELECT "assignedToId", "resolvedAt" FROM "ChatWorkflow" WHERE contact = ${contact} FOR UPDATE`;
  return workflow;
}

async function lockActiveUser(transaction: Prisma.TransactionClient, id: string) {
  const [user] = await transaction.$queryRaw<{ active: boolean }[]>`SELECT active FROM "User" WHERE id = ${id} FOR SHARE`;
  return Boolean(user?.active);
}

function credentials(body: { email?: unknown; password?: unknown } | undefined) {
  const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : '';
  const password = typeof body?.password === 'string' ? body.password : '';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254 || password.length < 12 || password.length > 128) {
    throw new BadRequestException('Enter a valid email and a password of 12–128 characters.');
  }
  return { email, password };
}

type WhatsAppEvent = {
  object?: string;
  entry?: { changes?: { field?: string; value?: {
    metadata?: { phone_number_id?: string };
    contacts?: { wa_id?: string; user_id?: string; profile?: { name?: string } }[];
    messages?: {
      id: string; from?: string; from_user_id?: string; timestamp: string; type: string;
      text?: { body?: string }; audio?: { id?: string; mime_type?: string };
      image?: IncomingAttachment; document?: IncomingAttachment; video?: IncomingAttachment; context?: { id?: string };
    }[];
    statuses?: { id: string; status: string; errors?: { code?: number }[] }[];
  } }[] }[];
};
type IncomingAttachment = { id?: string; mime_type?: string; filename?: string; caption?: string };
type IncomingAttachmentKind = 'image' | 'document' | 'video';
const statusRanks: Record<string, number> = { sent: 1, failed: 2, delivered: 3, read: 4 };
const audioTypes = new Set(['audio/aac', 'audio/amr', 'audio/mpeg', 'audio/mp4', 'audio/ogg']);
const mediaRetention = 7 * day;
const maxAttachmentBytes = 4_000_000;
const attachmentTypes = {
  'image/jpeg': 'image',
  'image/png': 'image',
  'application/pdf': 'document',
  'audio/mpeg': 'audio',
  'audio/ogg': 'audio',
  'audio/mp4': 'audio',
  'video/mp4': 'video'
} as const;

type AttachmentMime = keyof typeof attachmentTypes;
type Upload = { buffer: Buffer; mimetype: string; originalname: string; size: number };

function validateAttachment(file: Upload | undefined) {
  if (!file?.size || file.size > maxAttachmentBytes || !Object.hasOwn(attachmentTypes, file.mimetype)) {
    throw new BadRequestException('Choose a supported file up to 4 MB.');
  }
  const mime = file.mimetype as AttachmentMime;
  const bytes = file.buffer;
  const isMp4 = bytes.length >= 12 && bytes.toString('ascii', 4, 8) === 'ftyp';
  const valid = {
    'image/jpeg': bytes.subarray(0, 3).equals(Buffer.from([255, 216, 255])),
    'image/png': bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])),
    'application/pdf': bytes.toString('ascii', 0, 5) === '%PDF-',
    'audio/mpeg': bytes.toString('ascii', 0, 3) === 'ID3' || (bytes[0] === 255 && (bytes[1] & 224) === 224),
    'audio/ogg': bytes.toString('ascii', 0, 4) === 'OggS' && bytes.subarray(0, 512).includes('OpusHead'),
    'audio/mp4': isMp4,
    'video/mp4': isMp4
  };
  if (!valid[mime]) throw new BadRequestException('The file contents do not match a supported format.');
  const filename = Buffer.from(file.originalname, 'latin1').toString('utf8')
    .replace(/[\u0000-\u001f\u007f/\\]/g, '').trim().slice(0, 180) || 'Attachment';
  return { file, filename, mime, type: attachmentTypes[mime] };
}

function audioType(value: string | null | undefined) {
  const type = value?.split(';', 1)[0].trim().toLowerCase();
  return type && audioTypes.has(type) ? type : undefined;
}

function isAttachmentKind(type: string | null): type is IncomingAttachmentKind {
  return type === 'image' || type === 'document' || type === 'video';
}

function safeFilename(value: string | null | undefined, fallback: string) {
  const name = Array.from(value?.replace(/[\u0000-\u001f\u007f/\\]/g, '').trim() ?? '').slice(0, 180).join('');
  return name ? Buffer.from(name).toString() : fallback;
}

function mediaId(value: unknown) {
  return typeof value === 'string' && /^\d{1,40}$/.test(value) ? value : undefined;
}

@Controller()
class InboxController {
  @Get('health')
  health() { return 'OK'; }

  @Get('api/cron/cleanup')
  async cleanup(@Req() request: Request, @Res({ passthrough: true }) response: Response) {
    response.setHeader('Cache-Control', 'no-store');
    const secret = process.env.CRON_SECRET;
    if (!secret || !equal(request.get('authorization') ?? '', `Bearer ${secret}`)) {
      throw new UnauthorizedException();
    }
    await prune();
    return { ok: true };
  }

  @Get('webhooks/whatsapp')
  verify(@Query('hub.mode') mode: string, @Query('hub.verify_token') token: string, @Query('hub.challenge') challenge: string) {
    const expected = process.env.WA_WEBHOOK_VERIFY_TOKEN;
    if (mode !== 'subscribe' || !expected || typeof token !== 'string' || !equal(token, expected) ||
        typeof challenge !== 'string') throw new ForbiddenException();
    return challenge;
  }

  @Post('webhooks/whatsapp')
  @HttpCode(200)
  async receive(@Req() request: Request & { rawBody?: Buffer }, @Body() event: WhatsAppEvent) {
    const secret = process.env.WA_APP_SECRET;
    const signature = request.get('x-hub-signature-256') ?? '';
    if (!secret || !request.rawBody ||
        !equal(signature, 'sha256=' + createHmac('sha256', secret).update(request.rawBody).digest('hex'))) {
      throw new UnauthorizedException();
    }
    if (event?.object !== 'whatsapp_business_account') return 'OK';
    await db.$transaction(async transaction => {
      for (const entry of event.entry ?? []) {
        for (const change of entry.changes ?? []) {
          const value = change.value;
          if (change.field !== 'messages' || !value || value.metadata?.phone_number_id !== process.env.WA_PHONE_NUMBER_ID) continue;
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
              await transaction.$executeRaw`UPDATE "ChatWorkflow"
                SET "resolvedAt" = NULL
                WHERE contact = ${contact} AND date_trunc('second', "resolvedAt") <= ${createdAt}`;
            }
          }
          for (const { id, status, errors } of value.statuses ?? []) {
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
          }
        }
      }
    });
    return 'OK';
  }

  @Post('api/login')
  @HttpCode(200)
  async login(@Req() request: Request, @Body() body: Parameters<typeof credentials>[0], @Res({ passthrough: true }) response: Response) {
    requireJson(request);
    const { email, password } = credentials(body);
    if (email === process.env.ADMIN_EMAIL?.trim().toLowerCase()) {
      try {
        await ensureAdmin();
      } catch (error) {
        logFailure('Administrator setup failed', error);
        throw new ServiceUnavailableException('Administrator setup is unavailable.');
      }
    }
    const account = await db.user.findUnique({ where: { email } });
    const expected = account?.passwordHash ?? ('0'.repeat(32) + ':' + '0'.repeat(128));
    if (!equal(passwordHash(password, expected.split(':')[0]), expected) || !account?.active) throw new UnauthorizedException('Invalid login');
    const token = randomBytes(32).toString('hex');
    await db.session.create({ data: { id: hash(token), userId: account.id, expiresAt: new Date(Date.now() + day) } });
    response.cookie('inbox_session', token, { ...cookie, maxAge: day });
    return { name: account.name, admin: account.admin };
  }

  @Post('api/logout')
  @HttpCode(200)
  async logout(@Req() request: Request, @Res({ passthrough: true }) response: Response) {
    requireJson(request);
    const id = sessionId(request);
    if (id) await db.session.deleteMany({ where: { id } });
    response.clearCookie('inbox_session', cookie);
    return { ok: true };
  }

  @Get('api/me')
  me(@Req() request: Request) { return currentUser(request); }

  @Get('api/team')
  async team(@Req() request: Request) {
    await administrator(request);
    return db.user.findMany({ select: userFields, orderBy: { name: 'asc' } });
  }

  @Post('api/team')
  async addMember(@Req() request: Request, @Body() body: { email?: unknown; password?: unknown; name?: unknown }) {
    requireJson(request);
    await administrator(request);
    const { email, password } = credentials(body);
    if (typeof body.name !== 'string' || !body.name.trim() || body.name.length > 100) throw new BadRequestException('Enter a name.');
    try {
      return await db.user.create({ select: userFields, data: { email, name: body.name.trim(), passwordHash: passwordHash(password) } });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') throw new ConflictException('Email already exists.');
      throw error;
    }
  }

  @Patch('api/team/:id')
  async setMemberActive(@Req() request: Request, @Param('id') id: string, @Body() body: { active?: unknown }) {
    requireJson(request);
    await administrator(request);
    if (typeof body?.active !== 'boolean') throw new BadRequestException();
    const active = body.active;
    await db.$transaction(async transaction => {
      const result = await transaction.user.updateMany({ where: { id, admin: false }, data: { active } });
      if (!result.count) throw new BadRequestException('Team member not found.');
      if (!active) {
        await transaction.session.deleteMany({ where: { userId: id } });
        await transaction.chatWorkflow.updateMany({ where: { assignedToId: id }, data: { assignedToId: null } });
      }
    });
    return { ok: true };
  }

  @Get('api/chats')
  async chats(@Req() request: Request, @Query('scope') scope?: string) {
    const user = await currentUser(request);
    const allAssigned = scope === 'assigned';
    if (allAssigned && !user.admin) throw new ForbiddenException();
    const retainedSince = cutoff();
    return db.$queryRaw`SELECT latest.*, incoming.id AS "latestIncomingId", incoming."createdAt" AS "latestIncomingAt",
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

  @Patch('api/chats/:contact/workflow')
  async changeWorkflow(@Req() request: Request, @Param('contact') contact: string,
    @Body() body: { action?: unknown; assigneeId?: unknown } | undefined) {
    requireJson(request);
    const user = await currentUser(request);
    const action = body?.action;
    if (action !== 'open' && action !== 'claim' && action !== 'assign' && action !== 'resolve' && action !== 'reopen') {
      throw new BadRequestException('Invalid conversation action.');
    }
    const assigneeId = action === 'claim' ? user.id : body?.assigneeId;
    if (action === 'assign') {
      if (!user.admin) throw new ForbiddenException();
      if (assigneeId !== null && (typeof assigneeId !== 'string' || !assigneeId || assigneeId.length > 100)) {
        throw new BadRequestException('Choose an active team member.');
      }
    }
    const conversation = await db.message.findFirst({ where: { contact, createdAt: { gte: cutoff() } }, select: { id: true } });
    if (!conversation) throw new NotFoundException('Conversation unavailable.');

    return db.$transaction(async transaction => {
      const target = action === 'claim' || action === 'assign' ? assigneeId : user.id;
      if (typeof target === 'string' && !await lockActiveUser(transaction, target)) {
        throw new BadRequestException('Choose an active team member.');
      }
      const state = await lockChat(transaction, contact);
      let change: Prisma.ChatWorkflowUncheckedUpdateInput;
      if (action === 'open' || action === 'claim') {
        if (state.assignedToId && state.assignedToId !== user.id) {
          if (action === 'open' && user.admin) return state;
          throw new ConflictException('Another team member already owns this conversation.');
        }
        if (action === 'open' && (state.resolvedAt || state.assignedToId === user.id)) {
          return { ...state, assignedToName: state.assignedToId ? user.name : null };
        }
        if (state.resolvedAt) throw new ConflictException('Reopen this conversation before taking it.');
        change = { assignedToId: user.id };
      } else if (action === 'assign') {
        change = { assignedToId: typeof assigneeId === 'string' ? assigneeId : null };
      } else {
        if (!user.admin && state.assignedToId !== user.id && !(action === 'reopen' && !state.assignedToId)) {
          throw new ForbiddenException('Only the assigned team member or an administrator can change this status.');
        }
        change = action === 'resolve' ? { resolvedAt: state.resolvedAt ?? new Date() } :
          { resolvedAt: null, assignedToId: state.assignedToId ?? user.id };
      }
      const updated = await transaction.chatWorkflow.update({
        where: { contact }, data: change, select: { assignedToId: true, resolvedAt: true, assignedTo: { select: { name: true } } }
      });
      return { assignedToId: updated.assignedToId, assignedToName: updated.assignedTo?.name ?? null, resolvedAt: updated.resolvedAt };
    });
  }

  @Post('api/chats/:contact/seen')
  @HttpCode(204)
  async markSeen(@Req() request: Request, @Param('contact') contact: string, @Body('messageId') id: unknown) {
    requireJson(request);
    const user = await currentUser(request);
    if (typeof id !== 'string' || !id || id.length > 100) throw new BadRequestException('Invalid message.');
    await requireVisibleChat(contact, user);
    const message = await db.message.findFirst({
      where: { id, contact, incoming: true, createdAt: { gte: cutoff() } },
      select: { id: true, createdAt: true }
    });
    if (!message) throw new NotFoundException('Message unavailable.');
    await db.$executeRaw`INSERT INTO "ConversationRead" ("userId", contact, "messageAt", "messageId")
      VALUES (${user.id}, ${contact}, ${message.createdAt}, ${message.id})
      ON CONFLICT ("userId", contact) DO UPDATE SET "messageAt" = EXCLUDED."messageAt", "messageId" = EXCLUDED."messageId"
      WHERE ("ConversationRead"."messageAt", "ConversationRead"."messageId") < (EXCLUDED."messageAt", EXCLUDED."messageId")`;
  }

  @Get('api/reports')
  async reports(@Req() request: Request, @Query('from') from: unknown, @Query('to') to: unknown) {
    await administrator(request);
    function parseDate(value: unknown) {
      if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return undefined;
      const date = new Date(value + 'T00:00:00.000Z');
      return Number.isFinite(+date) && date.toISOString().slice(0, 10) === value ? date : undefined;
    }
    const start = parseDate(from);
    const end = parseDate(to);
    if (!start || !end || end < start || +end - +start >= 20 * day) {
      throw new BadRequestException('Select a valid date range of up to 20 days.');
    }

    const groups = await db.message.groupBy({
      by: ['incoming', 'status', 'senderId'],
      where: { createdAt: { gte: new Date(Math.max(+start, +cutoff())), lt: new Date(+end + day) } },
      _count: { _all: true }
    });
    const summary = { incoming: 0, outgoing: 0, delivered: 0, failed: 0 };
    const counts = new Map<string, number>();
    for (const group of groups) {
      const count = group._count._all;
      if (group.incoming) {
        summary.incoming += count;
        continue;
      }
      summary.outgoing += count;
      if (group.status === 'delivered' || group.status === 'read') summary.delivered += count;
      if (group.status === 'failed') summary.failed += count;
      if (['accepted', 'sent', 'delivered', 'read'].includes(group.status) && group.senderId) {
        counts.set(group.senderId, (counts.get(group.senderId) ?? 0) + count);
      }
    }
    const staff = await db.user.findMany({
      where: { id: { in: [...counts.keys()] } },
      select: { id: true, name: true, email: true }
    });
    return {
      summary,
      staff: staff.map(member => ({ ...member, replies: counts.get(member.id) ?? 0 }))
        .sort((a, b) => b.replies - a.replies || a.name.localeCompare(b.name))
    };
  }

  @Get('api/chats/:contact')
  async chat(@Req() request: Request, @Param('contact') contact: string, @Query('q') query?: unknown) {
    const user = await currentUser(request);
    await requireVisibleChat(contact, user);
    if (query !== undefined && (typeof query !== 'string' || query.length > 100)) throw new BadRequestException('Invalid search.');
    const term = typeof query === 'string' ? query.trim().replace(/[\\%_]/g, '\\$&') : '';
    const messages = await db.message.findMany({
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

  @Get('api/messages/:id/audio')
  async playAudio(@Req() request: Request, @Param('id') id: string, @Res() response: Response) {
    response.setHeader('Cache-Control', 'private, no-store');
    const user = await currentUser(request);
    const message = await db.message.findFirst({
      where: { id, status: { not: 'failed' }, createdAt: { gte: new Date(Date.now() - mediaRetention) } },
      select: { contact: true, audioMediaId: true, audioMimeType: true }
    });
    if (!message?.audioMediaId) throw new NotFoundException('Audio unavailable.');
    await requireVisibleChat(message.contact, user);
    return this.streamMedia(request, response, message.audioMediaId, 'audio', message.audioMimeType);
  }

  @Get('api/messages/:id/attachment')
  async openAttachment(@Req() request: Request, @Param('id') id: string, @Res() response: Response) {
    response.setHeader('Cache-Control', 'private, no-store');
    const user = await currentUser(request);
    const message = await db.message.findFirst({
      where: { id, status: { not: 'failed' }, createdAt: { gte: new Date(Date.now() - mediaRetention) } },
      select: { contact: true, attachmentId: true, attachmentType: true, attachmentMimeType: true, attachmentFilename: true }
    });
    if (!message?.attachmentId || !isAttachmentKind(message.attachmentType)) throw new NotFoundException('Attachment unavailable.');
    await requireVisibleChat(message.contact, user);
    return this.streamMedia(request, response, message.attachmentId, message.attachmentType, message.attachmentMimeType, message.attachmentFilename);
  }

  private async streamMedia(request: Request, response: Response, id: string, kind: IncomingAttachmentKind | 'audio',
    storedMime: string | null, filename?: string | null) {

    const { WA_GRAPH_VERSION: version, WA_PHONE_NUMBER_ID: phoneId, WA_ACCESS_TOKEN: token } = process.env;
    if (!version || !phoneId || !token) throw new ServiceUnavailableException('Media unavailable.');
    const controller = new AbortController();
    const cancel = () => controller.abort();
    response.once('close', cancel);
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(20_000)]);
    const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
    try {
      const metadataUrl = new URL(`https://graph.facebook.com/${version}/${encodeURIComponent(id)}`);
      metadataUrl.searchParams.set('phone_number_id', phoneId);
      const metadata = await fetch(metadataUrl, { headers, signal, redirect: 'error' });
      if (metadata.status === 404) throw new NotFoundException('Media unavailable.');
      if (!metadata.ok) throw new BadGatewayException('Could not load media.');
      const { url, mime_type: mimeType } = await metadata.json() as { url: string; mime_type?: string };
      const downloadUrl = new URL(url);
      if (downloadUrl.origin !== 'https://lookaside.fbsbx.com' || downloadUrl.username || downloadUrl.password) {
        throw new BadGatewayException('Invalid media download URL.');
      }

      const range = request.get('range');
      if (range && /^bytes=(?:\d+-\d*|-\d+)$/.test(range)) headers.Range = range;
      const file = await fetch(downloadUrl, { headers, signal, redirect: 'error' });
      if (file.status === 416) {
        const contentRange = file.headers.get('content-range');
        if (contentRange) response.setHeader('Content-Range', contentRange);
        await file.body?.cancel();
        response.status(416).end();
        return;
      }
      const types = [file.headers.get('content-type'), mimeType, storedMime];
      const type = kind === 'audio' ? types.map(audioType).find(Boolean) :
        kind === 'document' ? 'application/octet-stream' :
          types.map(value => value?.split(';', 1)[0].trim().toLowerCase()).find(value =>
            kind === 'image' ? value === 'image/jpeg' || value === 'image/png' : value === 'video/mp4');
      if (!file.ok || !file.body || !type) {
        await file.body?.cancel();
        throw new BadGatewayException('Could not load media.');
      }
      response.status(file.status);
      response.setHeader('Content-Type', type);
      response.setHeader('X-Content-Type-Options', 'nosniff');
      if (kind === 'document') {
        const name = encodeURIComponent(safeFilename(filename, 'Attachment')).replace(/['()*]/g,
          character => '%' + character.charCodeAt(0).toString(16));
        response.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${name}`);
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

  @Post('api/chats/:contact')
  async reply(@Req() request: Request, @Param('contact') contact: string, @Body() body: { id?: unknown; text?: unknown; replyToId?: unknown }) {
    requireJson(request);
    const text = typeof body?.text === 'string' ? body.text.trim() : '';
    if (!text || text.length > 4096) throw new BadRequestException('Enter a valid reply.');
    return this.submitReply(request, contact, body?.id, text, body?.replyToId);
  }

  @Post('api/chats/:contact/attachment')
  @UseInterceptors(FileInterceptor('file', {
    limits: { fileSize: maxAttachmentBytes + 1, files: 1, fields: 3, fieldSize: 100 }
  }))
  async sendAttachment(@Req() request: Request, @Param('contact') contact: string, @Body('id') id: unknown,
    @Body('voice') voice: unknown, @Body('replyToId') replyToId: unknown, @UploadedFile() file: Upload | undefined) {
    if (request.get('x-inbox-upload') !== '1') throw new ForbiddenException();
    const attachment = validateAttachment(file);
    return this.submitReply(request, contact, id, `[${attachment.type}] ${attachment.filename}`, replyToId, {
      ...attachment, voice: voice === 'true' && attachment.mime === 'audio/ogg'
    });
  }

  private async submitReply(request: Request, contact: string, id: unknown, text: string, replyToId: unknown,
    attachment?: ReturnType<typeof validateAttachment> & { voice: boolean }) {
    const user = await currentUser(request);
    if (typeof id !== 'string' || !/^[a-f0-9-]{36}$/i.test(id)) throw new BadRequestException('Enter a valid reply.');
    const last = await db.message.findFirst({ where: { contact, incoming: true }, orderBy: { createdAt: 'desc' } });
    if (!last || Date.now() - +last.createdAt >= day) throw new BadRequestException('The 24-hour reply window is closed.');
    if (replyToId !== undefined && (typeof replyToId !== 'string' || !replyToId || replyToId.length > 100)) {
      throw new BadRequestException('Invalid quoted message.');
    }
    const quoted = typeof replyToId === 'string' ? await db.message.findFirst({
      where: { id: replyToId, contact, createdAt: { gte: cutoff() } },
      select: { id: true, whatsappId: true }
    }) : null;
    if (replyToId !== undefined && !quoted?.whatsappId) throw new BadRequestException('The quoted message is no longer available.');
    const { WA_GRAPH_VERSION: version, WA_PHONE_NUMBER_ID: phoneId, WA_ACCESS_TOKEN: token } = process.env;
    if (!version || !phoneId || !token) throw new BadGatewayException('WhatsApp API configuration is missing.');
    const previewAttachment = attachment && isAttachmentKind(attachment.type) ? attachment : undefined;
    const accepted = await db.$transaction(async transaction => {
      if (!await lockActiveUser(transaction, user.id)) throw new UnauthorizedException();
      const state = await lockChat(transaction, contact);
      if (state.resolvedAt) throw new ConflictException('Reopen this conversation before replying.');
      if (!user.admin && state.assignedToId !== user.id) throw new ForbiddenException('Only the assigned team member can reply.');
      return transaction.message.createMany({ skipDuplicates: true, data: {
        id, contact, contactName: last.contactName, body: text, incoming: false, status: 'pending', senderId: user.id, replyToId: quoted?.id,
        attachmentType: previewAttachment?.type, attachmentMimeType: previewAttachment?.mime, attachmentFilename: previewAttachment?.filename
      } });
    });
    if (!accepted.count) {
      if (!attachment) return { id };
      const existing = await db.message.findFirst({ where: { id, contact, senderId: user.id }, select: { status: true } });
      if (!existing) throw new ConflictException('Upload ID already in use.');
      return { id, status: existing.status };
    }
    let status = 'unconfirmed';
    let whatsappId: string | undefined;
    let audioMediaId: string | undefined;
    let attachmentId: string | undefined;
    let attemptedSend = false;
    try {
      const graphUrl = `https://graph.facebook.com/${version}/${phoneId}`;
      const authorization = { Authorization: `Bearer ${token}` };
      let payload: object = { type: 'text', text: { body: text } };
      if (attachment) {
        const data = new FormData();
        data.set('messaging_product', 'whatsapp');
        data.set('file', new Blob([Uint8Array.from(attachment.file.buffer)], { type: attachment.mime }), attachment.filename);
        const upload = await fetch(graphUrl + '/media', {
          method: 'POST', signal: AbortSignal.timeout(10_000), headers: authorization, body: data
        });
        if (!upload.ok) throw new Error('Media upload failed');
        const { id: mediaId } = await upload.json() as { id?: unknown };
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
      const response = await fetch(graphUrl + '/messages', {
        method: 'POST', signal: AbortSignal.timeout(15000),
        headers: { ...authorization, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          messaging_product: 'whatsapp', to: contact, ...payload,
          ...(quoted?.whatsappId ? { context: { message_id: quoted.whatsappId } } : {})
        })
      });
      if (response.ok) {
        const result = await response.json() as { messages?: { id: string }[] };
        whatsappId = result.messages?.[0]?.id;
        if (whatsappId) status = 'accepted';
      } else if (response.status < 500) {
        status = 'failed';
      }
    } catch {
      if (!attemptedSend) status = 'failed';
    }
    await db.$transaction(async transaction => {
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

@Module({ controllers: [InboxController] })
class AppModule {}

async function prune() {
  const threshold = cutoff();
  await db.$transaction([
    db.message.deleteMany({ where: { createdAt: { lt: threshold } } }),
    db.$executeRaw`DELETE FROM "ChatWorkflow" workflow
      WHERE NOT EXISTS (SELECT 1 FROM "Message" message WHERE message.contact = workflow.contact)`,
    db.conversationRead.deleteMany({ where: { messageAt: { lt: threshold } } }),
    db.deliveryStatus.deleteMany({ where: { updatedAt: { lt: threshold } } }),
    db.session.deleteMany({ where: { expiresAt: { lt: new Date() } } }),
    db.message.updateMany({
      where: { status: 'pending', createdAt: { lt: new Date(Date.now() - pendingTimeout) } },
      data: { status: 'unconfirmed' }
    })
  ]);
}

async function createAdmin() {
  const { ADMIN_EMAIL, ADMIN_PASSWORD } = process.env;
  if (!ADMIN_EMAIL && !ADMIN_PASSWORD) return;
  const { email, password } = credentials({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD });
  await db.user.upsert({
    where: { email }, update: {}, create: { email, name: 'Admin', passwordHash: passwordHash(password), admin: true }
  });
}

let adminSetup: Promise<void> | undefined;
function ensureAdmin() {
  return adminSetup ??= createAdmin().catch(error => {
    adminSetup = undefined;
    throw error;
  });
}

function logFailure(operation: string, error: unknown) {
  let reason = 'unexpected error';
  if (!process.env.DATABASE_URL) reason = 'DATABASE_URL is missing';
  else if (error instanceof BadRequestException) reason = 'invalid administrator bootstrap credentials';
  else if (error instanceof Prisma.PrismaClientKnownRequestError) reason = error.code;
  else if (error instanceof Prisma.PrismaClientInitializationError) reason = error.errorCode ?? 'Prisma initialization failed';
  console.error(`${operation}: ${reason}`);
}

async function createApp() {
  const app = await NestFactory.create(AppModule, { rawBody: true, abortOnError: false });
  app.getHttpAdapter().getInstance().disable('x-powered-by');
  return app;
}

async function initializeHandler(): Promise<Express> {
  const app = await createApp();
  await app.init();
  return app.getHttpAdapter().getInstance();
}

let handler: ReturnType<typeof initializeHandler> | undefined;
export default async function handleRequest(request: IncomingMessage, response: ServerResponse) {
  handler ??= initializeHandler().catch(error => {
    handler = undefined;
    throw error;
  });
  try {
    const dispatch = await handler;
    dispatch(request, response);
  } catch (error) {
    logFailure('Inbox HTTP handler failed', error);
    if (!response.headersSent) response.writeHead(503);
    if (!response.writableEnded) response.end();
  }
}

async function bootstrap() {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is missing');
  await ensureAdmin();
  await prune();
  const app = await createApp();
  app.enableShutdownHooks();
  await app.listen(Number(process.env.PORT ?? 3001), process.env.HOST ?? '127.0.0.1');
  setInterval(() => { void prune().catch(error => logFailure('Inbox cleanup failed', error)); }, 60_000).unref();
}

if (process.env.VERCEL !== '1' && process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void bootstrap().catch(async error => {
    logFailure('Inbox API failed to start', error);
    await db.$disconnect();
    process.exitCode = 1;
  });
}
