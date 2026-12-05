import { randomBytes, scryptSync } from 'node:crypto';
import { BadRequestException } from '@nestjs/common';
import type { LoginDto } from './dto/login.dto.js';

export function passwordHash(password: string, salt = randomBytes(16).toString('hex')) {
  return salt + ':' + scryptSync(password, salt, 64).toString('hex');
}

export function credentials(body: LoginDto | undefined) {
  const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : '';
  const password = typeof body?.password === 'string' ? body.password : '';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254 || password.length < 12 || password.length > 128) {
    throw new BadRequestException('Enter a valid email and a password of 12–128 characters.');
  }
  return { email, password };
}
