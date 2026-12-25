# Communication Center

## Overview

The Communication Center domain handles outbound email to church members.
There is no text message service: the API refuses `sms`, and older SMS records stay readable.
It covers composing and dispatching messages, managing reusable templates, tracking per-recipient
delivery status, and respecting per-member opt-in preferences for each channel.

All message sending is asynchronous: the API creates the message record and recipient rows, then
dispatches delivery in the background without blocking the HTTP response. Mail goes out
over SMTP; see [Email in the deployment guide](../deployment.md#email).

---

## API Endpoints

All endpoints require a valid JWT session cookie (`steward_session`).

### Messages

**Base path:** `/api/messages`

| Method | Path | Permission | Description |
|---|---|---|---|
| POST | `/api/messages` | `communications.send` | Create and dispatch a message |
| GET | `/api/messages` | `communications.view` | List messages (paginated) |
| GET | `/api/messages/:id` | `communications.view` | Get a single message |
| GET | `/api/messages/:id/recipients` | `communications.view` | List recipients with delivery status |
| GET | `/api/messages/:id/stats` | `communications.view` | Delivery stats (pending/sent/failed counts) |
| POST | `/api/messages/:id/resend` | `communications.send` | Send again to those marked failed |
| GET | `/api/messages/sending-status` | `communications.send` | `{ unsubscribeLink }`: whether messages will have one |

**POST /api/messages request body:**

```json
{
  "channel": "email",
  "subject": "Sunday Service Reminder",
  "body": "Hi {{firstName}}, join us this Sunday!",
  "target": { "type": "all" }
}
```

The `target` field is a discriminated union:

| target.type | Extra fields | Meaning |
|---|---|---|
| `all` | none | All active members |
| `memberIds` | `memberIds: string[]` | Specific members by ID |
| `status` | `status: active | inactive | visitor` | All members of a given status |

Only members with an email address are included. The endpoint returns 400 for no recipients or for
`"channel": "sms"`, and 503 when email is not set up.

**GET /api/messages query params:**

| Param | Type | Notes |
|---|---|---|
| `channel` | `email` or `sms` | Optional filter |
| `page` | `Int` | Default 1 |
| `limit` | `Int` | Default 20, max 100 |

**GET /api/messages/:id/stats response:**

```json
{ "pending": 0, "sent": 42, "failed": 3, "total": 45, "unknown": 1, "cannotEmail": 1 }
```

`unknown` and `cannotEmail` are parts of `failed`: those who may have the message after all, and those who
have no email address, have email turned off, or are marked inactive now (also if they were inactive when the
message was addressed to them). Send again leaves the second group out until that changes.

**POST /api/messages/:id/resend** takes `{ "includeUnknown": true }` (default false) and returns
`{ "sending": 2, "unknown": 1 }`, where `unknown` is how many were left out. It never sends to anyone marked
sent, keeps to each member's email switch, and can be pressed again safely. A result stays unknown until a later
try gets through, even if other tries fail in between. 409 when there is nobody to send to.

### Message Templates

**Base path:** `/api/message-templates`

| Method | Path | Permission | Description |
|---|---|---|---|
| POST | `/api/message-templates` | `communications.send` | Create a template |
| GET | `/api/message-templates` | `communications.view` | List templates (paginated) |
| GET | `/api/message-templates/:id` | `communications.view` | Get a single template |
| PUT | `/api/message-templates/:id` | `communications.send` | Update a template |
| DELETE | `/api/message-templates/:id` | `communications.send` | Delete a template |

**Create template request body:**

```json
{
  "name": "Sunday Reminder",
  "channel": "email",
  "subject": "See you Sunday!",
  "body": "Hi {{firstName}}, we look forward to seeing you this Sunday!"
}
```

### Opt-In Preferences

| Method | Path | Permission | Description |
|---|---|---|---|
| GET | `/api/members/:id/opt-in` | `members.read` | Get opt-in status for both channels |
| PUT | `/api/members/:id/opt-in` | `members.write` | Update opt-in status |

**GET response and PUT request body:**

```json
{ "email": true, "sms": false }
```

Missing preferences default to opted-in (true). A PUT only needs to include channels being changed.
The GET and PUT responses also carry `unsubscribedAt` (see [Unsubscribing](#unsubscribing)), which no PUT changes.

---

## Message Flow

1. Client calls POST /api/messages with channel, body, and target.
2. The API resolves the target to a list of member IDs with valid contact info for the channel.
3. A Message record is created with status tracking via MessageRecipient rows (one per member).
4. An audit log entry (`MESSAGE_QUEUED`) is written immediately.
5. The HTTP response is returned (201) with the Message record and recipient count.
6. Delivery runs asynchronously (fire-and-forget promise) via `deliverMessage()`.
7. Each pending recipient is claimed in the database, emailed over one connection, and its delivery status
   updated, so that two runs or two servers never send it twice. A dropped connection is retried once, unless
   the server may already have taken the message. After a failure that would repeat (server unreachable,
   sign-in refused), the rest are marked failed as "Not tried" with the reason. A message the server had but
   never answered for is marked failed as "may or may not have arrived".
   There is no queue. A message with recipients still `pending` on which no send has started for 5 minutes was
   interrupted (checked at startup and every minute). Whoever was being sent to is marked "may or may not have
   arrived", and the others "not sent". Use **Send again** on the message. This compares times stamped by the app
   server with the database's clock, so keep the two in step (NTP): minutes of difference would judge wrongly.

**Variable substitution** is applied to the message body for each recipient:

| Variable | Replaced With |
|---|---|
| `{{firstName}}` | Member first name |
| `{{lastName}}` | Member last name |
| `{{email}}` | Member email address |

Substitution is case-insensitive. Unknown variables are left as-is.

---

## Delivery Status Tracking

Each MessageRecipient row tracks per-recipient status:

| Status | Meaning |
|---|---|
| `pending` | Delivery not yet attempted |
| `sent` | The mail server accepted the message |
| `failed` | Delivery failed; errorMessage field contains the reason |

A member who has opted out of a channel is marked as failed with
errorMessage = "Member opted out of this channel".

A member with no contact info for the channel is also marked failed.

---

## Templates

Templates store reusable subject + body pairs for a specific channel.
To compose a message from a template, fetch the template and copy its subject and body into
POST /api/messages. There is no direct template-to-send endpoint; templates are used client-side
as starting content for the compose UI.

The body can include the same merge fields as direct messages (`{{firstName}}`, `{{lastName}}`, `{{email}}`).

---

## Opt-In Management

Opt-in preferences are stored per member per channel in the `OptInPreference` table.
If no preference row exists for a member+channel combination, the member is treated as opted in.

The enforcement happens inside `processMessageDelivery()`:

1. Before attempting delivery, the code checks OptInPreference for the member and channel.
2. If a preference row exists and isOptedIn = false, the recipient is marked failed immediately
   without calling the provider.
3. If no preference row exists, delivery proceeds (default = opted in).

To opt a member out, send:

```http
PUT /api/members/:id/opt-in
```
```json
{ "email": false }
```

---

## Unsubscribing

Every church-wide email (a message from Communications, including Send again) ends with the reader's own link to
`/public/unsubscribe/<token>`. Schedule notices and reminders have no link and still go to someone who unsubscribed.

- The token names the church, the member and a hash of the address the mail went to, signed with a key derived from
  `JWT_SECRET`. It holds no readable address (the hash can be guessed by someone who has the link) and does not
  expire. Changing `JWT_SECRET` stops every link already sent from working, which also ends the way back
  for those who unsubscribed: they stay unsubscribed, and there is no staff override.
- Opening the link shows a page with a button and changes nothing, because mail scanners open links. The button
  unsubscribes without sign-in, also for a read-only or unpaid church. The same page offers **Subscribe again**.
  The page needs no JavaScript.
- On an `https` address the email also carries `List-Unsubscribe` and `List-Unsubscribe-Post`, so a mail program
  can offer one-click unsubscribing (RFC 8058).
- Unsubscribing records two facts, and staff edits change neither:
  - **the person:** `opt_in_preferences.bulk_unsubscribed_at`, which follows the record wherever staff move it;
  - **the address the mail went to:** a row in `stopped_addresses`, ignoring case and surrounding spaces.
- Anyone is skipped, guests included, if their record is unsubscribed or their address is stopped. Staff see which on
  the member and on messages, and cannot change either. It is checked again as each message is sent.
- **Subscribe again** takes back only what that link stands for: the date on its own record and its own address. If
  the address the church has for the reader now was stopped by another press, the page says so.
- An address is stopped only if somebody pressed at it. So an unsubscribed person stays off however often staff edit
  their record, and a newcomer at some other address they were moved to is not blocked by it.
- **Two people who share an inbox** are both stopped by one press. If the other one then subscribes again, the one who
  pressed stays off.
- **An address given to a different person stays stopped** until somebody presses **Subscribe again** on a link sent
  to that address. If the newcomer has none, give them a different address. There is no staff override.
- **Known limit:** if staff correct the address of somebody who unsubscribed, and later enter them again as a *new*
  record with the corrected address, mail can start again, because nobody ever pressed at that address. The link in it
  stops it. Likewise, when somebody presses **Subscribe again** at a shared address, that address is free for
  everybody: a *new* record entered there gets mail again, also for the person who had stopped.
- The address hash is SHA-256 of `orgId:address`, without a secret key, so changing `JWT_SECRET` does not start mail
  again. A hash of an address can be guessed by someone holding the database or a link: treat it as personal data.
- After a send, the message page says how many chosen people were left out because they unsubscribed.
- The link starts with the church's own address on a hosted install, otherwise with `CORS_ORIGIN`. If that is
  unset or is `localhost`, messages go out without a link, and the server log, Admin Settings > Email and the
  Compose page say so. With a list, the first usable entry is used; an entry with `*` is never used. A private
  address (no dot, `.local`, a private IP range) still gets a link, with a warning that it works only on that network.

---

## Sending

`backend/src/lib/mail.ts` is the only place email is sent. Messages are plain text. A send gives up after
15 seconds, but once the server has the message it gets up to 60 seconds to answer. A request that sends
several stays within 55 seconds. A recipient must be a single address, and names and subjects are kept on one line.

Schedule publishing and slot assignment record `notifiedAt` only for a delivered notice and tell the person
who did it how many were not emailed. Notices and reminders skip members who turned email off.

Reminders are sent after the page of a **published** period has loaded, for slots from today on (in the
church's timezone), inside the calendar's reminder window. Someone told inside that window gets no
reminder. Each reminder is claimed in the database before it is sent, so it is not sent twice. The claim is
given back only if the message certainly did not go: one that may have arrived counts as sent, and a server
stopped in the middle of a send leaves that reminder unsent. An address whose mailbox does not exist is not
tried again until it changes or the server restarts.

---

## Permission Keys

| Key | Grants |
|---|---|
| `communications.view` | Read messages, templates, and delivery status |
| `communications.send` | Create and dispatch messages; manage templates |

---

## Key Files

| File | Purpose |
|---|---|
| `backend/src/routes/messages.ts` | Message compose, list, recipients, stats |
| `backend/src/routes/message-templates.ts` | Template CRUD |
| `backend/src/routes/opt-in.ts` | Per-member per-channel opt-in read/update |
| `backend/src/routes/unsubscribe.ts` | The page behind the unsubscribe link |
| `backend/src/lib/unsubscribe.ts` | Signs and reads the link |
| `backend/src/lib/mail.ts` | SMTP sending and configuration |
| `backend/src/lib/schedule-mail.ts` | Serving notices and reminders |
