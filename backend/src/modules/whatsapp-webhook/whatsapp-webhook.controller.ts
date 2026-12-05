import { Controller, Get, Post, HttpCode, Query, Req, Body } from '@nestjs/common';
import { WhatsAppWebhookService } from './whatsapp-webhook.service.js';
import type { Request } from 'express';
import type { WhatsAppEvent } from './interfaces/whatsapp-event.interface.js';

@Controller()
export class WhatsAppWebhookController {
  constructor(private readonly service: WhatsAppWebhookService) {}

  @Get('webhooks/whatsapp')
  verify(@Query("hub.mode") mode: string, @Query("hub.verify_token") token: string, @Query("hub.challenge") challenge: string) {
    return this.service.verify(mode, token, challenge);
  }

  @Post('webhooks/whatsapp')
  @HttpCode(200)
  receive(@Req() request: Request & { rawBody?: Buffer }, @Body() event: WhatsAppEvent) {
    return this.service.receive(request, event);
  }
}
