import { Injectable, BadRequestException } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service.js';
import { cutoff, day } from '../../config/retention.config.js';
import type { ReportSummary } from './interfaces/report-summary.interface.js';
import { messengerContactPrefix } from '../messenger/messenger-contact.js';
import { instagramContactPrefix } from '../instagram/instagram-contact.js';

@Injectable()
export class ReportsService {
  constructor(private readonly prisma: PrismaService) {}

  async reports(from: unknown, to: unknown, channel?: string): Promise<ReportSummary> {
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

    const groups = await this.prisma.message.groupBy({
      by: ['incoming', 'status', 'senderId'],
      where: {
        createdAt: { gte: new Date(Math.max(+start, +cutoff())), lt: new Date(+end + day) },
        ...(channel === 'messenger' ? { contact: { startsWith: messengerContactPrefix } }
          : channel === 'instagram' ? { contact: { startsWith: instagramContactPrefix } }
            : channel === 'whatsapp' ? { NOT: [
              { contact: { startsWith: messengerContactPrefix } },
              { contact: { startsWith: instagramContactPrefix } }
            ] } : {})
      },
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
    const staff = await this.prisma.user.findMany({
      where: { id: { in: [...counts.keys()] } },
      select: { id: true, name: true, email: true }
    });
    return {
      summary,
      staff: staff.map(member => ({ ...member, replies: counts.get(member.id) ?? 0 }))
        .sort((a, b) => b.replies - a.replies || a.name.localeCompare(b.name))
    };
  }

}
