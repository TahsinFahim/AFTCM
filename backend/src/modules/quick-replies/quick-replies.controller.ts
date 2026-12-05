import { Body, Controller, Get, Post, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { requireJson } from '../../common/http/require-json.js';
import { AuthService } from '../auth/auth.service.js';
import { AdminGuard } from '../auth/guards/admin.guard.js';
import type { CreateQuickReplyDto } from './dto/create-quick-reply.dto.js';
import { QuickRepliesService } from './quick-replies.service.js';

@Controller('api/quick-replies')
export class QuickRepliesController {
  constructor(private readonly service: QuickRepliesService, private readonly auth: AuthService) {}

  @Get()
  async list(@Req() request: Request) {
    await this.auth.currentUser(request);
    return this.service.list();
  }

  @Post()
  @UseGuards(AdminGuard)
  create(@Req() request: Request, @Body() body: CreateQuickReplyDto) {
    requireJson(request);
    return this.service.create(body);
  }
}
