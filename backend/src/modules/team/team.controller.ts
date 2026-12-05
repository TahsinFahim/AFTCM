import { Controller, Get, Post, Patch, Param, Req, Body, UseGuards } from '@nestjs/common';
import { TeamService } from './team.service.js';
import type { Request } from 'express';
import type { CreateMemberDto } from './dto/create-member.dto.js';
import type { UpdateMemberDto } from './dto/update-member.dto.js';
import { AdminGuard } from '../auth/guards/admin.guard.js';

@Controller()
export class TeamController {
  constructor(private readonly service: TeamService) {}

  @Get('api/team')
  @UseGuards(AdminGuard)
  team() {
    return this.service.team();
  }

  @Post('api/team')
  addMember(@Req() request: Request, @Body() body: CreateMemberDto) {
    return this.service.addMember(request, body);
  }

  @Patch('api/team/:id')
  setMemberActive(@Req() request: Request, @Param("id") id: string, @Body() body: UpdateMemberDto) {
    return this.service.setMemberActive(request, id, body);
  }
}
