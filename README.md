# Onehaatbd Inbox

Next.js serves the team inbox and privacy policy. NestJS receives WhatsApp webhooks and sends agent-written text replies. Prisma stores users, sessions, and messages in PostgreSQL.

## Run locally

Use Node.js 24 and a PostgreSQL database. Install packages with `npm.cmd ci`. Copy missing settings from `.env.example` into the private root `.env` without replacing the existing WhatsApp credentials.

- Set `DATABASE_URL` to the PostgreSQL connection string.
- Set `ADMIN_EMAIL` and `ADMIN_PASSWORD` to create the first administrator at API startup. Use a password of at least 12 characters. Once the account exists, remove both bootstrap values from the environment. Restarting the API does not reset the password of an existing account.

Run `npm.cmd run db:migrate`, then `npm.cmd start` for the API on port 3001. In another terminal run `npm.cmd run dev:web -- -p 3002` and open `http://localhost:3002/`. The old test server can continue to use port 3000 during the migration.

The admin can sign in, open **Team**, and create individual agent accounts. Agents can access all conversations. A new inbound message opens a 24-hour text reply window. Messages with an unconfirmed send status may have reached WhatsApp, so check before sending again. The API removes expired conversation records from the active database while it runs. Set backup retention separately when configuring PostgreSQL.

## Deploy

1. Deploy the NestJS backend with Node.js 24 and a managed PostgreSQL database. Run `npm run build:api`, apply `npm run db:migrate` before releasing, and start with `npm run start:api`. Set `HOST=0.0.0.0`, `NODE_ENV=production`, and the database and WhatsApp environment variables on the backend host.
2. Deploy the Next.js app to Vercel using this repository root. Override the build command to `npm run build:web` and use `web/.next` as the Next.js build output. Set `INBOX_API_URL` to the public HTTPS origin of the NestJS backend before building. Keep all WhatsApp credentials and database credentials on the backend.
3. In Meta, update the callback to the backend origin followed by `/webhooks/whatsapp`. Use the existing webhook verify token and confirm that the `messages` field is subscribed. The privacy policy lives at `/privacy-policy` on the Next.js deployment.

The legacy SQLite webhook is available with `npm run start:legacy`. Existing SQLite rows are not copied automatically into PostgreSQL. Keep the previous callback running until the new one is verified.
