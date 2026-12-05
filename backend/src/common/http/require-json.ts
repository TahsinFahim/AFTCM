import type { Request } from 'express';
import { BadRequestException } from '@nestjs/common';

export function requireJson(request: Request) {
  if (!request.is('application/json')) throw new BadRequestException('JSON required');
}
