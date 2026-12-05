import { Controller, Patch, Param, Req, Body } from '@nestjs/common';
import { ChatWorkflowService } from './chat-workflow.service.js';
import type { Request } from 'express';
import type { ChangeWorkflowDto } from './dto/change-workflow.dto.js';

@Controller()
export class ChatWorkflowController {
  constructor(private readonly service: ChatWorkflowService) {}

  @Patch('api/chats/:contact/workflow')
  changeWorkflow(@Req() request: Request, @Param("contact") contact: string, @Body() body: ChangeWorkflowDto | undefined) {
    return this.service.changeWorkflow(request, contact, body);
  }
}
