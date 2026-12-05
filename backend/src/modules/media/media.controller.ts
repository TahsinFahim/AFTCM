import { Controller, Get, Param, Req, Res } from '@nestjs/common';
import { MediaService } from './media.service.js';
import type { Request, Response } from 'express';

@Controller()
export class MediaController {
  constructor(private readonly service: MediaService) {}

  @Get('api/messages/:id/audio')
  playAudio(@Req() request: Request, @Param("id") id: string, @Res() response: Response) {
    return this.service.playAudio(request, id, response);
  }

  @Get('api/messages/:id/attachment')
  openAttachment(@Req() request: Request, @Param("id") id: string, @Res() response: Response) {
    return this.service.openAttachment(request, id, response);
  }
}
