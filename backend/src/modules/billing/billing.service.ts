import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { Prisma, PrismaService } from '../../database/prisma.service.js';
import type { WhatsAppPricing } from './interfaces/pricing.interface.js';

const freeTierLimit = 1000;

function classify(pricing?: WhatsAppPricing) {
  if (pricing?.type === 'free_entry_point') return 'free_entry';
  if (pricing?.category === 'service' || pricing?.category === 'group_service') {
    if (pricing.type === 'regular') return 'billable_service';
    if (pricing.subtype === 'free_tier') return 'free_tier';
    if (pricing.subtype === 'paid_exempt') return 'exempt_service';
    return 'unknown';
  }
  return pricing?.category && pricing.type ? 'other' : 'unknown';
}

interface MonthlyUsage {
  monthStart: Date;
  nextReset: Date;
  totalDelivered: number;
  freeService: number;
  billableService: number;
  freeEntry: number;
  unclassified: number;
}

@Injectable()
export class BillingService {
  constructor(private readonly prisma: PrismaService) {}

  async recordDelivery(transaction: Prisma.TransactionClient, phoneNumberId: string, id: string,
    timestamp: string | undefined, pricing?: WhatsAppPricing) {
    if (typeof timestamp !== 'string' || !/^\d{1,12}$/.test(timestamp)) return;
    const deliveredAt = new Date(Number(timestamp) * 1000);
    const messageKey = createHash('sha256').update(id).digest('hex');
    const classification = classify(pricing);
    await transaction.$executeRaw`INSERT INTO "WhatsAppBillingDelivery" ("phoneNumberId", "messageKey", "deliveredAt", classification)
      VALUES (${phoneNumberId}, ${messageKey}, ${deliveredAt}, ${classification})
      ON CONFLICT ("phoneNumberId", "messageKey") DO UPDATE SET classification = EXCLUDED.classification
      WHERE "WhatsAppBillingDelivery".classification = 'unknown' AND EXCLUDED.classification <> 'unknown'`;
  }

  async usage() {
    const phoneNumberId = process.env.WA_PHONE_NUMBER_ID;
    if (!phoneNumberId) throw new ServiceUnavailableException('WhatsApp phone number is not configured.');
    const timeZone = process.env.WA_BILLING_TIME_ZONE?.trim() || 'Asia/Dhaka';
    try {
      new Intl.DateTimeFormat('en', { timeZone });
    } catch {
      throw new ServiceUnavailableException('WhatsApp billing time zone is invalid.');
    }

    const [usage] = await this.prisma.$queryRaw<MonthlyUsage[]>`
      WITH local_month AS (
        SELECT date_trunc('month', timezone(${timeZone}, NOW())) AS start
      ), bounds AS (
        SELECT timezone(${timeZone}, start) AS "monthStart",
          timezone(${timeZone}, start + INTERVAL '1 month') AS "nextReset"
        FROM local_month
      )
      SELECT bounds."monthStart", bounds."nextReset", count(d."messageKey")::int AS "totalDelivered",
        (count(*) FILTER (WHERE d.classification = 'free_tier'))::int AS "freeService",
        (count(*) FILTER (WHERE d.classification = 'billable_service'))::int AS "billableService",
        (count(*) FILTER (WHERE d.classification = 'free_entry'))::int AS "freeEntry",
        (count(*) FILTER (WHERE d.classification = 'unknown'))::int AS unclassified
      FROM bounds LEFT JOIN "WhatsAppBillingDelivery" d ON d."phoneNumberId" = ${phoneNumberId}
        AND d."deliveredAt" >= bounds."monthStart" AND d."deliveredAt" < bounds."nextReset"
      GROUP BY bounds."monthStart", bounds."nextReset"`;
    return {
      ...usage, timeZone, freeTierLimit,
      remainingFree: usage.billableService > 0 ? 0 : Math.max(0, freeTierLimit - usage.freeService)
    };
  }
}
