import { Body, Controller, Get, HttpCode, Post, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import type { InstagramEvent } from './interfaces/instagram-event.interface.js';
import { InstagramService } from './instagram.service.js';

@Controller('webhooks/instagram')
export class InstagramController {
  constructor(private readonly instagram: InstagramService) {}

  @Get()
  verify(@Query('hub.mode') mode: string, @Query('hub.verify_token') token: string,
    @Query('hub.challenge') challenge: string) {
    return this.instagram.verify(mode, token, challenge);
  }

  @Post()
  @HttpCode(200)
  receive(@Req() request: Request & { rawBody?: Buffer }, @Body() event: InstagramEvent) {
    return this.instagram.receive(request, event);
  }
}
