import { Injectable, BadRequestException, ConflictException } from '@nestjs/common';
import type { Request } from 'express';
import { Prisma, PrismaService } from '../../database/prisma.service.js';
import { AuthService } from '../auth/auth.service.js';
import { requireJson } from '../../common/http/require-json.js';
import type { CreateMemberDto } from './dto/create-member.dto.js';
import type { UpdateMemberDto } from './dto/update-member.dto.js';
import { credentials, passwordHash } from '../auth/password.js';
import { userFields } from '../auth/interfaces/authenticated-user.interface.js';
import type { TeamMember } from './interfaces/team-member.interface.js';

@Injectable()
export class TeamService {
  constructor(private readonly prisma: PrismaService, private readonly auth: AuthService) {}

  async team(): Promise<TeamMember[]> {
    return this.prisma.user.findMany({ select: userFields, orderBy: { name: 'asc' } });
  }

  async addMember(request: Request, body: CreateMemberDto) {
    requireJson(request);
    await this.auth.requireAdmin(request);
    const { email, password } = credentials(body);
    if (typeof body.name !== 'string' || !body.name.trim() || body.name.length > 100) throw new BadRequestException('Enter a name.');
    try {
      return await this.prisma.user.create({ select: userFields, data: { email, name: body.name.trim(), passwordHash: passwordHash(password) } });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') throw new ConflictException('Email already exists.');
      throw error;
    }
  }

  async setMemberActive(request: Request, id: string, body: UpdateMemberDto) {
    requireJson(request);
    await this.auth.requireAdmin(request);
    if (typeof body?.active !== 'boolean') throw new BadRequestException();
    const active = body.active;
    await this.prisma.$transaction(async transaction => {
      const result = await transaction.user.updateMany({ where: { id, admin: false }, data: { active } });
      if (!result.count) throw new BadRequestException('Team member not found.');
      if (!active) {
        await transaction.session.deleteMany({ where: { userId: id } });
        await transaction.chatWorkflow.updateMany({ where: { assignedToId: id }, data: { assignedToId: null } });
      }
    });
    return { ok: true };
  }

}
