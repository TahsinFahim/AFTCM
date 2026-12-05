import { Injectable, BadRequestException, ConflictException, ForbiddenException, NotFoundException, UnauthorizedException } from '@nestjs/common';
import type { Request } from 'express';
import { Prisma, PrismaService } from '../../database/prisma.service.js';
import { AuthService } from '../auth/auth.service.js';
import { requireJson } from '../../common/http/require-json.js';
import { cutoff } from '../../config/retention.config.js';
import type { ChangeWorkflowDto } from './dto/change-workflow.dto.js';
import type { ChatViewer, ChatWorkflowState } from './interfaces/chat-workflow.interface.js';

@Injectable()
export class ChatWorkflowService {
  constructor(private readonly prisma: PrismaService, private readonly auth: AuthService) {}

  async changeWorkflow(request: Request, contact: string,
    body: ChangeWorkflowDto | undefined) {
    requireJson(request);
    const user = await this.auth.currentUser(request);
    return this.changeForUser(user, contact, body);
  }

  async changeForUser(user: { id: string; admin: boolean; name: string }, contact: string, body: ChangeWorkflowDto | undefined) {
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
    const conversation = await this.prisma.message.findFirst({ where: { contact, createdAt: { gte: cutoff() } }, select: { id: true } });
    if (!conversation) throw new NotFoundException('Conversation unavailable.');

    return this.prisma.$transaction(async transaction => {
      const target = action === 'claim' || action === 'assign' ? assigneeId : user.id;
      if (typeof target === 'string' && !await this.lockActiveUser(transaction, target)) {
        throw new BadRequestException('Choose an active team member.');
      }
      const state = await this.lockChat(transaction, contact);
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

  async requireVisibleChat(contact: string, user: ChatViewer) {
    if (user.admin) return;
    const workflow = await this.prisma.chatWorkflow.findUnique({ where: { contact }, select: { assignedToId: true } });
    if (workflow?.assignedToId && workflow.assignedToId !== user.id) {
      throw new ForbiddenException('This conversation is assigned to another team member.');
    }
  }

  private async lockChat(transaction: Prisma.TransactionClient, contact: string) {
    await transaction.chatWorkflow.createMany({ data: { contact }, skipDuplicates: true });
    const [workflow] = await transaction.$queryRaw<ChatWorkflowState[]>`
      SELECT "assignedToId", "resolvedAt" FROM "ChatWorkflow" WHERE contact = ${contact} FOR UPDATE`;
    return workflow;
  }

  private async lockActiveUser(transaction: Prisma.TransactionClient, id: string) {
    const [user] = await transaction.$queryRaw<{ active: boolean }[]>`SELECT active FROM "User" WHERE id = ${id} FOR SHARE`;
    return Boolean(user?.active);
  }

  async requireReplyPermission(transaction: Prisma.TransactionClient, contact: string, user: ChatViewer) {
    if (!await this.lockActiveUser(transaction, user.id)) throw new UnauthorizedException();
    const state = await this.lockChat(transaction, contact);
    if (state.resolvedAt) throw new ConflictException('Reopen this conversation before replying.');
    if (!user.admin && state.assignedToId !== user.id) throw new ForbiddenException('Only the assigned team member can reply.');
  }

  async reopenOnIncoming(transaction: Prisma.TransactionClient, contact: string, createdAt: Date) {
    await transaction.$executeRaw`UPDATE "ChatWorkflow"
      SET "resolvedAt" = NULL
      WHERE contact = ${contact} AND date_trunc('second', "resolvedAt") <= ${createdAt}`;
  }
}
