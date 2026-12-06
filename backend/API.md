# Onehaatbd Inbox Backend API

This reference describes the NestJS API used by the Onehaatbd team inbox.

## Base URLs and authentication

- Local backend default is `http://127.0.0.1:3001`. Direct backend endpoints use `/api/` except health and the Meta webhook.
- The browser uses same-origin `/inbox-api/`. The Next.js proxy forwards allowlisted requests to the corresponding backend `/api/` endpoint, including the session cookie.
- Sign in with `POST /api/login`. The response sets the `inbox_session` cookie with `HttpOnly`, `SameSite=Strict` and a 24-hour lifetime. Production also sets `Secure`. Include the cookie on subsequent requests.
- Authenticated routes require an active account. Admin routes check the role on the server. Inbox history and media also check conversation visibility.
- Use `Content-Type: application/json` for JSON writes. File uploads use `multipart/form-data`. Timestamps in responses are UTC ISO 8601 strings.

## Authentication

| Method and path | Request | Success |
| --- | --- | --- |
| `POST /api/login` | `{ "email": "agent@example.com", "password": "<password>" }`. Password length is 12–128 characters. | `200`, sets cookie and returns `{ name, admin }`. |
| `GET /api/me` | Session cookie. | `200`, returns `{ id, email, name, admin, active }`. |
| `POST /api/logout` | JSON request with the session cookie. An empty object is sufficient. | `200`, deletes the session, clears the cookie and returns `{ ok: true }`. |

## Conversations and messages

`:contact` is the WhatsApp contact identifier. URL-encode path parameters when building requests.

| Method and path | Request | Success |
| --- | --- | --- |
| `GET /api/chats` | Use `paged=1` for pagination. Optional `filter`, `search`, `scope=assigned`, `selected` and `before`. | `200`, paginated conversation list and counts. The legacy request without `paged=1` returns an array. |
| `POST /api/chats/:contact/open` | Active session and JSON body `{}`. Checks visibility and auto-assigns an open, unassigned conversation. | `200`, returns `{ chat, items, nextCursor }` with the conversation summary and latest 100 messages. |
| `GET /api/chats/:contact` | Use `paged=1`, optional `before` and `q`. Add `summary=1` to an unfiltered first page to refresh the thread with its summary. | `200`, up to 100 messages in chronological order. The legacy request without `paged=1` returns an array. |
| `POST /api/chats/:contact/seen` | `{ "messageId": "<incoming-message-id>" }` using the inbox message ID. | `204`, advances the current user's read cursor. |
| `PATCH /api/chats/:contact/workflow` | `{ action, assigneeId? }`. See actions below. | `200`, returns `assignedToId` and `resolvedAt`. Some successful branches also include `assignedToName`. |

### Conversation list

`GET /api/chats?paged=1&filter=All` returns a page of up to 50 conversations. Supported filters are `All`, `Mine`, `Unassigned`, `Unread` and `Resolved`. The standard list includes the current user's assigned chats and unassigned chats. Admins use `scope=assigned` for All Assigned. That scope includes resolved assigned chats and takes precedence over `filter`.

`search` matches the contact name, identifier and latest message preview. `selected` optionally requests the summary for one visible conversation, including when it is outside the page. `before` accepts the previous response's `nextCursor`.

```json
{
  "items": [],
  "selected": null,
  "counts": {
    "mine": 0,
    "unassigned": 0,
    "all": 0,
    "unread": 0,
    "assignedUnread": 0
  },
  "nextCursor": null
}
```

Conversation summaries include `contact`, `contactName`, `body`, `createdAt`, `latestIncomingId`, `latestIncomingAt`, `unreadCount`, `resolvedAt`, `assignedToId` and `assignedToName`. On the first page, counts cover the full authorized scope before search and pagination. `unread` and `assignedUnread` count conversations with unread messages. Each row's `unreadCount` counts messages. `counts` is `null` on later pages.

### Message history

Start with `GET /api/chats/:contact?paged=1`. Pass the returned `nextCursor` as `before` to fetch the next batch of up to 100 older messages. Keep `q` unchanged while paging through search results. Search accepts up to 100 characters and checks message bodies and attachment filenames. A `null` cursor means there are no more retained results.

The paginated response is `{ items, nextCursor }`. Message fields used by the inbox include `id`, `whatsappId`, `body`, `incoming`, `status`, `createdAt`, `sender` and `replyTo`. Available media is described by `audioAvailable` or `attachment`. Cursor strings are opaque. The backend orders history by `(createdAt, id)` and displays only messages within the 20-day retention period.

### Workflow actions

| Action | Behavior |
| --- | --- |
| `open` | Opens the conversation and auto-assigns an open, unassigned conversation to the current user. |
| `claim` | Explicitly claims an open conversation for the current user. |
| `assign` | Admin only. Pass an active team member's ID as `assigneeId`, or `null` to unassign. |
| `resolve` | Admin or assigned agent resolves a conversation. |
| `reopen` | Admin or assigned agent reopens a conversation. An agent can also reopen an unassigned conversation. |

Ownership conflicts can return `409`. Use `POST /api/chats/:contact/open` on entry, then `GET /api/chats/:contact?paged=1&summary=1` to refresh without repeating auto-assignment. The browser refreshes the conversation list separately.

### Performance timing

In browser Network tools, inspect `Server-Timing` on the open and list responses. The open endpoint reports `auth`, `assignment` and `history_and_summary`. The list endpoint reports `inbox_list`. The frontend proxy adds `proxy_upstream`, which includes the upstream trip and can overlap backend timings. In the Performance panel, `inbox-chat-ready` measures navigation to the rendered thread, including cached opens. Compare first-load, uncached-open and repeat-open timings separately.

## Replies and media

Sending requires an open conversation, an authorized sender and an active 24-hour WhatsApp reply window. The client generates a UUID for each send and reuses it on retry.

| Method and path | Request | Success |
| --- | --- | --- |
| `POST /api/chats/:contact` | `{ id, text, replyToId? }`. Text length is 1–4,096 characters after trimming. | `201`, returns `{ id }`. |
| `POST /api/chats/:contact/attachment` | Multipart fields `id`, `file`, optional `replyToId`, `voice` and `batchId`. Include `X-Inbox-Upload: 1`. The file limit is 4,000,000 bytes. | `201`, returns `{ id, status }`. |
| `GET /api/messages/:id/audio` | Session cookie and optional HTTP `Range` header. | Audio stream. |
| `GET /api/messages/:id/attachment` | Session cookie and optional HTTP `Range` header. Use `preview=pdf` for an inline PDF. | Image, video or document stream. Document downloads use attachment disposition by default. |

`replyToId` is the stored inbox message ID. The quoted message must belong to the same conversation and have a WhatsApp message ID. Use `voice=true` for supported OGG voice notes. Media playback and downloads are available for up to seven days, subject to upstream media availability. Delivery updates arrive asynchronously through the webhook.

For an image album, send one upload per file with a distinct `id` and the same UUID `batchId`. The history response exposes the batch as `attachmentBatchId`. Inbox groups those images for display. Each upload has its own delivery status.

## Team, quick replies and reports

| Method and path | Access | Request and successful response |
| --- | --- | --- |
| `GET /api/team` | Admin | `200`, array of `{ id, email, name, admin, active }`. |
| `POST /api/team` | Admin | Send `{ email, password, name }`. Returns the created user fields with `201`. Duplicate email returns `409`. |
| `PATCH /api/team/:id` | Admin | Send `{ "active": false }` or `true` for an agent. Returns `{ ok: true }`. Deactivation revokes sessions and releases assigned chats. |
| `GET /api/quick-replies` | Active session | `200`, array of `{ shortcut, label, body }`. |
| `POST /api/quick-replies` | Admin | Send `{ shortcut, label, body }`. Returns the created shortcut with `201`. Label and body limits are 80 and 4,096 characters. Duplicate shortcut returns `409`. |
| `GET /api/reports?from=YYYY-MM-DD&to=YYYY-MM-DD` | Admin | `200`, returns `summary` with incoming, outgoing, delivered and failed counts, plus `staff` entries with reply counts. The inclusive UTC date range is limited to 20 days. |

## Monthly WhatsApp billing usage

`GET /api/billing-usage` requires an admin session. It returns delivery counts for the configured business number, the monthly free tier, the estimated remaining allowance and the next reset. Set `WA_BILLING_TIME_ZONE` to the Messaging account's IANA timezone. The default is `Asia/Dhaka`.

The inbox counts distinct delivered webhook events with Meta pricing metadata. Free entry point deliveries and exempt replies are outside the monthly free tier. Historical webhook events received before tracking began are unavailable to this dashboard. Compare with WhatsApp Manager for account-wide billing.

## Webhook and operations

### Messenger setup

In the backend Vercel project's Production environment, set `MESSENGER_PAGE_ID`,
`MESSENGER_PAGE_ACCESS_TOKEN`, and a random `MESSENGER_WEBHOOK_VERIFY_TOKEN`.
The signing secret defaults to `WA_APP_SECRET` when both channels use the same Meta app.
Set `MESSENGER_APP_SECRET` for a separate Messenger app. The Graph version defaults to
`WA_GRAPH_VERSION` and can be set with `MESSENGER_GRAPH_VERSION`.

After deploying, configure the Messenger callback at `/webhooks/messenger` on the
public backend. Use the same verify token and subscribe the configured Page to the
`messages`, `message_deliveries`, and `message_reads` fields. Test within the standard 24-hour reply window.

Messenger conversations use an opaque channel-prefixed contact key scoped to the Page.
The chat and report list APIs accept `channel=whatsapp` or `channel=messenger`. Omit the
parameter for both. Messenger supports text and media replies from the same chat endpoints
as WhatsApp. Both channels accept JPG, PNG, PDF, MP3, Ogg Opus, M4A and MP4 uploads up
to 4 MB. Incoming Messenger attachments use the authenticated audio and attachment routes.
Playback depends on availability at Meta and the configured media retention period.
Quoted replies include `reply_to` in the Messenger request when the original
provider message ID is available. Older Messenger messages retain the quote
within the inbox.

### Instagram setup

Set `INSTAGRAM_ACCOUNT_ID`, `INSTAGRAM_ACCESS_TOKEN`, and
`INSTAGRAM_WEBHOOK_VERIFY_TOKEN` in the backend environment. Unified Login is
the default and uses `graph.facebook.com`. Set `INSTAGRAM_LOGIN_MODE=instagram`
for a legacy Instagram Login token on `graph.instagram.com`. The Graph API
version can be overridden using `INSTAGRAM_GRAPH_VERSION`. The signing secret
uses `WA_APP_SECRET` for the shared Meta app or `INSTAGRAM_APP_SECRET` for a
separate app.

Configure `/webhooks/instagram` as the callback, subscribe to `messages` and `messaging_seen`, then
enable the webhook subscription for the Instagram account. The inbox supports
incoming DMs and text replies within 24 hours. Instagram reports sent and read
in the inbox. Quoted replies retain the quote within the inbox for Unified Login.
Attachments appear as placeholders.
Chat lists and reports accept `channel=instagram`.

Use the direct backend URL for these routes.

| Method and path | Caller and behavior |
| --- | --- |
| `GET /health` | Public liveness endpoint. Returns `200 OK` with body `OK`. |
| `GET /webhooks/whatsapp` | Meta verification. Uses `hub.mode`, `hub.verify_token` and `hub.challenge`. Returns the challenge on success. |
| `POST /webhooks/whatsapp` | Meta sends the raw JSON body signed with `X-Hub-Signature-256`. The handler processes incoming messages and delivery updates for the configured phone number. Success returns `200` with body `OK`. |
| `GET /api/cron/cleanup` | Vercel Cron sends `Authorization: Bearer <CRON_SECRET>`. Returns `{ ok: true }` after pruning expired data. |

## Error responses

Backend HTTP exceptions generally return JSON containing `statusCode` and `message`. Common codes are `400` for invalid input or a closed reply window, `401` for invalid credentials or an expired session, `403` for forbidden access, `404` for unavailable resources and `409` for conflicts. The frontend proxy can return `405` for an unsupported method or `502` when it cannot complete the upstream request.
