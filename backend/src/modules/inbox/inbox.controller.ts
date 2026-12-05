import { Controller, Get, Post, Param, Query, Req, Res, Body, HttpCode } from '@nestjs/common';
import { InboxService } from './inbox.service.js';
import type { Request, Response } from 'express';
import type { ListChatsDto } from './dto/list-chats.dto.js';
import type { SearchChatDto } from './dto/search-chat.dto.js';
import type { MarkSeenDto } from './dto/mark-seen.dto.js';

@Controller()
export class InboxController {
  constructor(private readonly service: InboxService) {}

  @Post('api/chats/:contact/open')
  @HttpCode(200)
  async open(@Req() request: Request, @Param('contact') contact: string, @Res({ passthrough: true }) response: Response) {
    const result = await this.service.open(request, contact);
    response.setHeader('Server-Timing', result.timing);
    return result.response;
  }

  @Get('api/chats')
  async chats(@Req() request: Request, @Res({ passthrough: true }) response: Response,
    @Query("scope") scope?: ListChatsDto["scope"], @Query() query?: Record<string, unknown>) {
    const started = performance.now();
    const page = await this.service.chats(request, scope, query);
    response.setHeader('Server-Timing', `inbox_list;dur=${(performance.now() - started).toFixed(1)}`);
    return page;
  }

  @Get('api/chats/:contact')
  chat(@Req() request: Request, @Param("contact") contact: string, @Query("q") query?: SearchChatDto["q"],
    @Query("paged") paged?: string, @Query("before") before?: string, @Query("summary") summary?: string) {
    return this.service.chat(request, contact, query, paged === '1', before, summary === '1');
  }

  @Post('api/chats/:contact/seen')
  @HttpCode(204)
  markSeen(@Req() request: Request, @Param("contact") contact: string, @Body("messageId") id: MarkSeenDto["messageId"]) {
    return this.service.markSeen(request, contact, id);
  }
}
