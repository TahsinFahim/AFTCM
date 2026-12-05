import { Injectable, ForbiddenException, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import type { Request, Response } from 'express';
import { PrismaService } from '../../database/prisma.service.js';
import { requireJson } from '../../common/http/require-json.js';
import { day } from '../../config/retention.config.js';
import { adminCredentials } from '../../config/env.config.js';
import { equal } from '../../common/security/constant-time.js';
import { logFailure } from '../../common/log-failure.js';
import { credentials, passwordHash } from './password.js';
import { userFields } from './interfaces/authenticated-user.interface.js';
import type { AuthenticatedUser } from './interfaces/authenticated-user.interface.js';
import type { LoginDto } from './dto/login.dto.js';

const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const cookie = { httpOnly: true, sameSite: 'strict' as const, secure: process.env.NODE_ENV === 'production', path: '/' };
function sessionId(request: Request) {
  const token = request.headers.cookie?.match(/(?:^|;\s*)inbox_session=([a-f0-9]{64})(?:;|$)/)?.[1];
  return token ? hash(token) : undefined;
}

@Injectable()
export class AuthService {
  constructor(private readonly prisma: PrismaService) {}

  async login(request: Request, body: LoginDto | undefined, response: Response) {
    requireJson(request);
    const { email, password } = credentials(body);
    if (email === adminCredentials().email?.trim().toLowerCase()) {
      try {
        await this.ensureAdmin();
      } catch (error) {
        logFailure('Administrator setup failed', error);
        throw new ServiceUnavailableException('Administrator setup is unavailable.');
      }
    }
    const account = await this.prisma.user.findUnique({ where: { email } });
    const expected = account?.passwordHash ?? ('0'.repeat(32) + ':' + '0'.repeat(128));
    if (!equal(passwordHash(password, expected.split(':')[0]), expected) || !account?.active) throw new UnauthorizedException('Invalid login');
    const token = randomBytes(32).toString('hex');
    await this.prisma.session.create({ data: { id: hash(token), userId: account.id, expiresAt: new Date(Date.now() + day) } });
    response.cookie('inbox_session', token, { ...cookie, maxAge: day });
    return { name: account.name, admin: account.admin };
  }

  async logout(request: Request, response: Response) {
    requireJson(request);
    const id = sessionId(request);
    if (id) await this.prisma.session.deleteMany({ where: { id } });
    response.clearCookie('inbox_session', cookie);
    return { ok: true };
  }

  async currentUser(request: Request): Promise<AuthenticatedUser> {
    const id = sessionId(request);
    if (!id) throw new UnauthorizedException();
    const session = await this.prisma.session.findUnique({ where: { id }, include: { user: { select: userFields } } });
    if (!session?.user.active || session.expiresAt <= new Date()) throw new UnauthorizedException();
    return session.user;
  }

  async requireAdmin(request: Request) {
    if (!(await this.currentUser(request)).admin) throw new ForbiddenException();
  }

  private adminSetup?: Promise<void>;

  ensureAdmin() {
    return this.adminSetup ??= this.createAdmin().catch(error => {
      this.adminSetup = undefined;
      throw error;
    });
  }

  private async createAdmin() {
    const { email: ADMIN_EMAIL, password: ADMIN_PASSWORD } = adminCredentials();
    if (!ADMIN_EMAIL && !ADMIN_PASSWORD) return;
    const { email, password } = credentials({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD });
    await this.prisma.user.upsert({
      where: { email }, update: {}, create: { email, name: 'Admin', passwordHash: passwordHash(password), admin: true }
    });
  }
}
