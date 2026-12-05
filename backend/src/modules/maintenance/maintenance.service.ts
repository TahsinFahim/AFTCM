import { Injectable, UnauthorizedException } from '@nestjs/common';
import type { Request, Response } from 'express';
import { PrismaService } from '../../database/prisma.service.js';
import { cutoff, pendingTimeout } from '../../config/retention.config.js';
import { equal } from '../../common/security/constant-time.js';

@Injectable()
export class MaintenanceService {
  constructor(private readonly prisma: PrismaService) {}

  async cleanup(request: Request, response: Response) {
    response.setHeader('Cache-Control', 'no-store');
    const secret = process.env.CRON_SECRET;
    if (!secret || !equal(request.get('authorization') ?? '', `Bearer ${secret}`)) {
      throw new UnauthorizedException();
    }
    await this.prune();
    return { ok: true };
  }

  async prune() {
    const threshold = cutoff();
    await this.prisma.$transaction([
      this.prisma.message.deleteMany({ where: { createdAt: { lt: threshold } } }),
      this.prisma.$executeRaw`DELETE FROM "ChatWorkflow" workflow
        WHERE NOT EXISTS (SELECT 1 FROM "Message" message WHERE message.contact = workflow.contact)`,
      this.prisma.conversationRead.deleteMany({ where: { messageAt: { lt: threshold } } }),
      this.prisma.deliveryStatus.deleteMany({ where: { updatedAt: { lt: threshold } } }),
      this.prisma.session.deleteMany({ where: { expiresAt: { lt: new Date() } } }),
      this.prisma.message.updateMany({
        where: { status: 'pending', createdAt: { lt: new Date(Date.now() - pendingTimeout) } },
        data: { status: 'unconfirmed' }
      })
    ]);
  }
}
