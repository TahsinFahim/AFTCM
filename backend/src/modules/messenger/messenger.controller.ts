import { Body, Controller, Get, HttpCode, Post, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import type { MessengerEvent } from './interfaces/messenger-event.interface.js';
import { MessengerService } from './messenger.service.js';

@Controller('webhooks/messenger')
export class MessengerController {
  constructor(private readonly messenger: MessengerService) {}

  @Get()
  verify(@Query('hub.mode') mode: string, @Query('hub.verify_token') token: string,
    @Query('hub.challenge') challenge: string) {
    return this.messenger.verify(mode, token, challenge);
  }

  @Post()
  @HttpCode(200)
  receive(@Req() request: Request & { rawBody?: Buffer }, @Body() event: MessengerEvent) {
    return this.messenger.receive(request, event);
  }
}
