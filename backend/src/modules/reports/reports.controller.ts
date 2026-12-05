import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ReportsService } from './reports.service.js';
import type { ReportQueryDto } from './dto/report-query.dto.js';
import { AdminGuard } from '../auth/guards/admin.guard.js';

@Controller()
export class ReportsController {
  constructor(private readonly service: ReportsService) {}

  @Get('api/reports')
  @UseGuards(AdminGuard)
  reports(@Query("from") from: ReportQueryDto["from"], @Query("to") to: ReportQueryDto["to"],
    @Query('channel') channel?: string) {
    return this.service.reports(from, to, channel);
  }
}
