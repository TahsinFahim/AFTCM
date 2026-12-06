import { Controller, Patch, Post, Param, Req, Body, UploadedFile, UseInterceptors } from '@nestjs/common';
import { MessagingService } from './messaging.service.js';
import type { Request } from 'express';
import type { TextReplyDto } from './dto/text-reply.dto.js';
import type { EditMessageDto } from './dto/edit-message.dto.js';
import type { AttachmentReplyDto } from './dto/attachment-reply.dto.js';
import type { Upload } from './interfaces/outbound-message.interface.js';
import { FileInterceptor } from '@nestjs/platform-express';
import { maxAttachmentBytes } from './attachment.js';

@Controller()
export class MessagingController {
  constructor(private readonly service: MessagingService) {}

  @Post('api/chats/:contact')
  reply(@Req() request: Request, @Param("contact") contact: string, @Body() body: TextReplyDto) {
    return this.service.reply(request, contact, body);
  }

  @Patch('api/chats/:contact/edit')
  edit(@Req() request: Request, @Param('contact') contact: string, @Body() body: EditMessageDto) {
    return this.service.edit(request, contact, body);
  }

  @Patch('api/chats/:contact/reaction')
  react(@Req() request: Request, @Param('contact') contact: string, @Body('id') id: unknown, @Body('emoji') emoji: unknown) {
    return this.service.react(request, contact, id, emoji);
  }

  @Post('api/chats/:contact/attachment')
  @UseInterceptors(FileInterceptor('file', {
    limits: { fileSize: maxAttachmentBytes + 1, files: 1, fields: 4, fieldSize: 100 }
  }))
  sendAttachment(@Req() request: Request, @Param("contact") contact: string, @Body("id") id: AttachmentReplyDto["id"],
    @Body("voice") voice: AttachmentReplyDto["voice"], @Body("replyToId") replyToId: AttachmentReplyDto["replyToId"],
    @UploadedFile() file: Upload | undefined, @Body("batchId") batchId: unknown) {
    return this.service.sendAttachment(request, contact, id, voice, replyToId, file, batchId);
  }
}
