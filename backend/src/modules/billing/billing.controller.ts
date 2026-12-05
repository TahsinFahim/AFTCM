import { Controller, Get, UseGuards } from '@nestjs/common';
import { AdminGuard } from '../auth/guards/admin.guard.js';
import { BillingService } from './billing.service.js';

@Controller('api/billing-usage')
@UseGuards(AdminGuard)
export class BillingController {
  constructor(private readonly billing: BillingService) {}

  @Get()
  usage() {
    return this.billing.usage();
  }
}
