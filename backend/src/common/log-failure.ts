import { BadRequestException } from '@nestjs/common';
import { Prisma } from '../database/prisma.service.js';

export function logFailure(operation: string, error: unknown) {
  let reason = 'unexpected error';
  if (!process.env.DATABASE_URL) reason = 'DATABASE_URL is missing';
  else if (error instanceof BadRequestException) reason = 'invalid administrator bootstrap credentials';
  else if (error instanceof Prisma.PrismaClientKnownRequestError) reason = error.code;
  else if (error instanceof Prisma.PrismaClientInitializationError) reason = error.errorCode ?? 'Prisma initialization failed';
  console.error(`${operation}: ${reason}`);
}
