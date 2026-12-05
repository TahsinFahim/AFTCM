import { Controller, Get, Post, Param, Query, Req, Body, HttpCode } from '@nestjs/common';
import { InboxService } from './inbox.service.js';
import type { Request } from 'express';
import type { ListChatsDto } from './dto/list-chats.dto.js';
import type { SearchChatDto } from './dto/search-chat.dto.js';
import type { MarkSeenDto } from './dto/mark-seen.dto.js';

@Controller()
export class InboxController {
  constructor(private readonly service: InboxService) {}

  @Get('api/chats')
  chats(@Req() request: Request, @Query("scope") scope?: ListChatsDto["scope"], @Query() query?: Record<string, unknown>) {
    return this.service.chats(request, scope, query);
  }

  @Get('api/chats/:contact')
  chat(@Req() request: Request, @Param("contact") contact: string, @Query("q") query?: SearchChatDto["q"],
    @Query("paged") paged?: string, @Query("before") before?: string) {
    return this.service.chat(request, contact, query, paged === '1', before);
  }

  @Post('api/chats/:contact/seen')
  @HttpCode(204)
  markSeen(@Req() request: Request, @Param("contact") contact: string, @Body("messageId") id: MarkSeenDto["messageId"]) {
    return this.service.markSeen(request, contact, id);
  }
}
