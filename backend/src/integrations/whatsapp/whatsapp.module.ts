import { Module } from '@nestjs/common';
import { WhatsAppClient } from './whatsapp.client.js';

@Module({ providers: [WhatsAppClient], exports: [WhatsAppClient] })
export class WhatsAppModule {}
