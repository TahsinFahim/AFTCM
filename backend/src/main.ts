import 'reflect-metadata';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { pathToFileURL } from 'node:url';
import { NestFactory } from '@nestjs/core';
import type { Express } from 'express';
import { AppModule } from './app.module.js';
import { logFailure } from './common/log-failure.js';
import { serverConfig } from './config/env.config.js';
import { AuthService } from './modules/auth/auth.service.js';
import { MaintenanceService } from './modules/maintenance/maintenance.service.js';

async function createApp() {
  const app = await NestFactory.create(AppModule, { rawBody: true, abortOnError: false });
  app.getHttpAdapter().getInstance().disable('x-powered-by');
  return app;
}

async function initializeHandler(): Promise<Express> {
  const app = await createApp();
  await app.init();
  return app.getHttpAdapter().getInstance();
}

let handler: ReturnType<typeof initializeHandler> | undefined;
export default async function handleRequest(request: IncomingMessage, response: ServerResponse) {
  handler ??= initializeHandler().catch(error => {
    handler = undefined;
    throw error;
  });
  try {
    const dispatch = await handler;
    dispatch(request, response);
  } catch (error) {
    logFailure('Inbox HTTP handler failed', error);
    if (!response.headersSent) response.writeHead(503);
    if (!response.writableEnded) response.end();
  }
}

async function bootstrap() {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is missing');
  const app = await createApp();
  const maintenance = app.get(MaintenanceService);
  try {
    await app.get(AuthService).ensureAdmin();
    await maintenance.prune();
    app.enableShutdownHooks();
    const { port, host } = serverConfig();
    await app.listen(port, host);
  } catch (error) {
    await app.close();
    throw error;
  }
  setInterval(() => { void maintenance.prune().catch(error => logFailure('Inbox cleanup failed', error)); }, 60_000).unref();
}

if (process.env.VERCEL !== '1' && process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void bootstrap().catch(async error => {
    logFailure('Inbox API failed to start', error);
    process.exitCode = 1;
  });
}
