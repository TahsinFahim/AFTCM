# Onehaatbd WhatsApp backend

The NestJS application in `backend/` receives WhatsApp webhooks, serves the inbox API, and stores data in PostgreSQL through Prisma.

## Run locally

From `backend/`, install dependencies with `npm ci`. Use `backend/.env.example` to configure PostgreSQL, WhatsApp, and an optional first admin. Apply pending migrations with `npm run db:migrate`, then run `npm run dev`. The local health endpoint is `http://127.0.0.1:3001/health`.

## Deploy to Vercel

Import the repository into a single backend project. Set its Production Branch to `main`, Root Directory to `backend`, Framework Preset to NestJS, and Node.js version to 24.x. Leave Build Command and Output Directory overrides off.

Set the backend environment variables in Vercel. Use the pooled Neon URL for `DATABASE_URL`, the WhatsApp settings for the intended number, and a random `CRON_SECRET` for scheduled cleanup. Set `ADMIN_EMAIL` and `ADMIN_PASSWORD` to bootstrap the first inbox administrator if needed.

Create a new deployment from `main`, then check `/health`. Use `/webhooks/whatsapp` on the production domain as the Meta callback.
