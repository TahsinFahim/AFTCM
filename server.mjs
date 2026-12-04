import { createHmac, timingSafeEqual } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { createServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';

const { WA_APP_SECRET: appSecret, WA_WEBHOOK_VERIFY_TOKEN: verifyToken,
  WA_PHONE_NUMBER_ID: phoneId, PORT = '3000' } = process.env;
if (!appSecret || !verifyToken || !phoneId) {
  throw new Error('The webhook requires WA_APP_SECRET, WA_WEBHOOK_VERIFY_TOKEN and WA_PHONE_NUMBER_ID.');
}

mkdirSync('data', { recursive: true });
const database = new DatabaseSync('data/inbox.sqlite');
database.exec(`
  PRAGMA journal_mode = WAL;
  CREATE TABLE IF NOT EXISTS whatsapp_events (
    event_key TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    payload TEXT NOT NULL
  );
`);
const insertEvent = database.prepare('INSERT OR IGNORE INTO whatsapp_events VALUES (?, ?, ?)');

function storeEvents(payload) {
  if (payload.object !== 'whatsapp_business_account') return;
  database.exec('BEGIN');
  try {
    for (const entry of payload.entry ?? []) {
      for (const change of entry.changes ?? []) {
        const value = change.value;
        if (change.field !== 'messages' || value?.metadata?.phone_number_id !== phoneId) continue;
        for (const message of value.messages ?? []) {
          if (message.id) insertEvent.run(`message:${message.id}`, 'message', JSON.stringify(message));
        }
        for (const status of value.statuses ?? []) {
          if (status.id && status.status) {
            insertEvent.run(`status:${status.id}:${status.status}:${status.timestamp}`, 'status', JSON.stringify(status));
          }
        }
      }
    }
    database.exec('COMMIT');
  } catch (error) {
    database.exec('ROLLBACK');
    throw error;
  }
}

createServer(async (request, response) => {
  const url = new URL(request.url, 'http://localhost');
  if (url.pathname === '/' && request.method === 'GET') {
    return response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(`
      <!doctype html>
      <html lang="en">
        <head>
          <meta charset="utf-8">
          <meta name="viewport" content="width=device-width, initial-scale=1">
          <title>WhatsApp webhook</title>
        </head>
        <body>
          <main>
            <h1>WhatsApp webhook is running</h1>
            <p>The team inbox is still in development.</p>
            <a href="/health">Check server health</a>
          </main>
        </body>
      </html>
    `);
  }
  if (url.pathname === '/health' && request.method === 'GET') {
    return response.writeHead(200).end('OK');
  }
  if (url.pathname !== '/webhooks/whatsapp') return response.writeHead(404).end();
  if (request.method === 'GET') {
    const query = url.searchParams;
    if (query.get('hub.mode') === 'subscribe' && query.get('hub.verify_token') === verifyToken &&
        query.has('hub.challenge')) {
      return response.writeHead(200, { 'Content-Type': 'text/plain' }).end(query.get('hub.challenge'));
    }
    return response.writeHead(403).end();
  }
  if (request.method !== 'POST') return response.writeHead(405).end();
  try {
    const chunks = [];
    let size = 0;
    for await (const chunk of request.iterator({ destroyOnReturn: false })) {
      size += chunk.length;
      if (size > 1024 * 1024) {
        request.resume();
        return response.writeHead(413).end();
      }
      chunks.push(chunk);
    }
    const body = Buffer.concat(chunks);
    const signature = request.headers['x-hub-signature-256'];
    const expected = createHmac('sha256', appSecret).update(body).digest();
    if (!/^sha256=[a-f0-9]{64}$/i.test(signature ?? '') ||
        !timingSafeEqual(expected, Buffer.from(signature.slice(7), 'hex'))) {
      return response.writeHead(401).end();
    }
    let payload;
    try {
      payload = JSON.parse(body);
    } catch {
      return response.writeHead(400).end();
    }
    if (!payload || typeof payload !== 'object') return response.writeHead(400).end();
    storeEvents(payload);
    response.writeHead(200).end('OK');
  } catch {
    console.error('WhatsApp webhook could not be processed.');
    response.writeHead(500).end();
  }
}).listen(Number(PORT), '127.0.0.1', () => console.log(`Webhook listening on port ${PORT}`));
