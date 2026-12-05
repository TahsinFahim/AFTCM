import { Controller, Get, Post, HttpCode, Req, Res, Body, UseGuards } from '@nestjs/common';
import { AuthService } from './auth.service.js';
import type { Request, Response } from 'express';
import type { LoginDto } from './dto/login.dto.js';
import { SessionGuard } from './guards/session.guard.js';
import type { SessionRequest } from './guards/session.guard.js';

@Controller()
export class AuthController {
  constructor(private readonly service: AuthService) {}

  @Post('api/login')
  @HttpCode(200)
  login(@Req() request: Request, @Body() body: LoginDto | undefined, @Res({ passthrough: true }) response: Response) {
    return this.service.login(request, body, response);
  }

  @Post('api/logout')
  @HttpCode(200)
  logout(@Req() request: Request, @Res({ passthrough: true }) response: Response) {
    return this.service.logout(request, response);
  }

  @Get('api/me')
  @UseGuards(SessionGuard)
  me(@Req() request: SessionRequest) { return request.user; }
}
