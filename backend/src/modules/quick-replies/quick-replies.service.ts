import { BadRequestException, ConflictException, Injectable } from '@nestjs/common';
import { Prisma, PrismaService } from '../../database/prisma.service.js';
import type { CreateQuickReplyDto } from './dto/create-quick-reply.dto.js';

@Injectable()
export class QuickRepliesService {
  constructor(private readonly prisma: PrismaService) {}

  list() {
    return this.prisma.quickReply.findMany({ orderBy: { shortcut: 'asc' } });
  }

  async create(input: CreateQuickReplyDto | undefined) {
    const shortcut = typeof input?.shortcut === 'string' ? input.shortcut.trim().toLowerCase().replace(/^\/?/, '/') : '';
    const label = typeof input?.label === 'string' ? input.label.trim() : '';
    const body = typeof input?.body === 'string' ? input.body.trim() : '';
    if (!/^\/[a-z0-9][a-z0-9_-]{0,30}$/.test(shortcut)) {
      throw new BadRequestException('Use 1–31 letters, digits, hyphens or underscores for the shortcut.');
    }
    if (!label || label.length > 80 || !body || body.length > 4096) {
      throw new BadRequestException('Enter a label up to 80 characters and a message up to 4,096 characters.');
    }
    try {
      return await this.prisma.quickReply.create({ data: { shortcut, label, body } });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ConflictException('That shortcut already exists.');
      }
      throw error;
    }
  }
}
