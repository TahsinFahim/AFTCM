import { Controller, Get, Req, Res } from '@nestjs/common';
import { MaintenanceService } from './maintenance.service.js';
import type { Request, Response } from 'express';

@Controller()
export class MaintenanceController {
  constructor(private readonly service: MaintenanceService) {}

  @Get('health')
  health() { return 'OK'; }

  @Get('api/cron/cleanup')
  cleanup(@Req() request: Request, @Res({ passthrough: true }) response: Response) {
    return this.service.cleanup(request, response);
  }
}
