# API Reference

This reference documents the HTTP routes currently registered by the Express app.
Routes may evolve with the code; this document does not describe internal Mongoose
models as if they were public endpoints.

## Base URL, formats, and authentication

- API base path: `/api/v1` (for example, `http://localhost:5000/api/v1` in local development).
- The root welcome route is `GET /`, outside the API base path.
- Send JSON request bodies with `Content-Type: application/json`; responses are JSON.
  The app also parses `application/x-www-form-urlencoded` bodies. Request bodies are
  limited to 100 KB.
- Authenticated endpoints require
  `Authorization: Bearer <JWT_TOKEN>`. Obtain a token from register or login.
  Tokens use HS256 and the configured expiration. The API returns a safe user view;
  `passwordHash` is never returned.
- Roles are `customer`, `agent`, and `admin`. Customers are restricted to their own
  records. Staff-only routes require an agent or admin.
- Unknown body/query fields and MongoDB operator/dotted keys are rejected. Invalid
  query values, ObjectIds, enums, and payloads normally return `400`.

### CORS and rate limits

CORS allows only exact origins in `CORS_ORIGINS`. An origin not on the allowlist
receives `403`; requests without an `Origin` header are allowed for server-to-server
clients. CORS rejection occurs before API routing, so it can also reject a request
that has a valid bearer token.

The default general API limit is 100 requests per client IP per 15 minutes. Register
and login additionally have a 10-per-window limit; `POST /api/v1/ai-actions` has a
30-per-window limit. These limits are configurable and in-memory per process. A
limited request returns `429` with a `Retry-After` header and the standard error
envelope. Rate-limit headers include `RateLimit-Limit`, `RateLimit-Remaining`, and
`RateLimit-Reset`.

## Common response and error formats

Successful responses include `status: "success"` and endpoint-specific fields. A
typical error is:

```json
{
  "status": "fail",
  "message": "Invalid request"
}
```

Errors do not contain stack traces, database details, or credentials. Common status
codes:

| HTTP | Meaning |
| --- | --- |
| `400` | Invalid JSON, unsupported field/query parameter, invalid ObjectId, enum, or other request validation failure |
| `401` | Missing, malformed, invalid, or expired bearer token; or invalid login credentials |
| `403` | Disallowed CORS origin, inactive account, role restriction, or ownership violation |
| `404` | Unknown route or requested resource not found |
| `409` | Duplicate data, such as an already-registered email |
| `413` | Request body exceeds 100 KB |
| `422` | The central error mapper recognizes this status and returns a safe error envelope; ordinary route validation currently reports `400` instead |
| `429` | Rate limit exceeded; includes `Retry-After` |
| `500` | Unexpected internal error; message is `An unexpected error occurred` |

Examples:

`400 Bad Request`:

```json
{ "status": "fail", "message": "Invalid request" }
```

`401 Unauthorized`:

```json
{ "status": "fail", "message": "Authentication required. Please provide a Bearer token." }
```

`403 Forbidden`:

```json
{ "status": "fail", "message": "Forbidden" }
```

`404 Not Found`:

```json
{ "status": "fail", "message": "Route not found" }
```

`422 Unprocessable Entity` (recognized by the mapper; not emitted by current routes):

```json
{ "status": "fail", "message": "Request validation failed" }
```

`429 Too Many Requests`:

```http
HTTP/1.1 429 Too Many Requests
Retry-After: 60
Content-Type: application/json

{"status":"fail","message":"Too many requests. Please try again later."}
```

`500 Internal Server Error`:

```json
{ "status": "error", "message": "An unexpected error occurred" }
```

The error middleware maps Mongoose validation and cast errors to `400`, duplicate
key conflicts to `409`, malformed JSON to `400`, and oversized bodies to `413`.
Although the mapper has a safe `422` envelope, no current route explicitly uses
`422`; **TODO:** adopt `422` only if a future API contract distinguishes semantic
validation failures from malformed requests.

### Path identifiers

`:id` is the resource ObjectId for orders, refunds, tickets, conversations, and AI
action logs. In nested ticket-message routes, `:id` is the ticket ObjectId and
`:messageId` is the ticket-message ObjectId. Invalid identifiers return `400`;
well-formed identifiers that do not match a resource return `404` (or `403` when
the resource exists but is owned by someone else).

## Resource shapes

Identifiers below are MongoDB ObjectIds. Documents generally include `_id`,
`createdAt`, and `updatedAt`; populated references are safe summaries.

```json
{
  "order": {
    "_id": "ObjectId",
    "user": "ObjectId or safe user summary",
    "items": [{ "name": "Desk lamp", "sku": "LAMP-1", "quantity": 1, "unitPrice": 39.5 }],
    "currency": "USD",
    "totalAmount": 39.5,
    "status": "pending",
    "notes": null,
    "createdAt": "ISO-8601 timestamp",
    "updatedAt": "ISO-8601 timestamp"
  }
}
```

Order statuses: `pending`, `confirmed`, `processing`, `shipped`, `delivered`,
`cancelled`.

```json
{
  "refund": {
    "_id": "ObjectId",
    "order": "ObjectId or safe order summary",
    "user": "ObjectId or safe user summary",
    "amount": 12.5,
    "currency": "USD",
    "reason": "Duplicate charge",
    "status": "pending",
    "reviewedBy": null,
    "reviewNotes": null,
    "createdAt": "ISO-8601 timestamp",
    "updatedAt": "ISO-8601 timestamp"
  }
}
```

Refund statuses: `pending`, `approved`, `rejected`, `processed`.

```json
{
  "ticket": {
    "_id": "ObjectId",
    "ticketNumber": "TKT-generated-number",
    "user": "ObjectId or safe user summary",
    "assignedTo": null,
    "subject": "Delivery question",
    "description": "Please check the delivery status.",
    "category": "general",
    "priority": "medium",
    "status": "open",
    "order": null,
    "refund": null,
    "resolutionNotes": null,
    "createdAt": "ISO-8601 timestamp",
    "updatedAt": "ISO-8601 timestamp"
  }
}
```

Ticket statuses: `open`, `in_progress`, `pending_customer`, `resolved`, `closed`.
Priorities: `low`, `medium`, `high`, `urgent`.

```json
{
  "conversation": {
    "_id": "ObjectId",
    "customer": "ObjectId or safe user summary",
    "channel": "web",
    "status": "active",
    "title": "Order help",
    "assignedTo": null,
    "linkedTicket": null,
    "metadata": {},
    "lastMessageAt": null,
    "messageCount": 0,
    "createdAt": "ISO-8601 timestamp",
    "updatedAt": "ISO-8601 timestamp"
  },
  "conversationMessage": {
    "_id": "ObjectId",
    "conversation": "ObjectId",
    "sender": "ObjectId or safe user summary",
    "senderRole": "customer",
    "role": "user",
    "content": "Hello",
    "toolCalls": [],
    "toolCallId": null,
    "attachments": [],
    "isInternal": false,
    "metadata": {},
    "createdAt": "ISO-8601 timestamp",
    "updatedAt": "ISO-8601 timestamp"
  }
}
```

Conversation channels: `web`, `api`, `widget`, `email`, `voice`, `other`.
Statuses: `active`, `resolved`, `archived`, `escalated`. Message roles are `user`,
`assistant`, `tool`, `system`; sender roles are `customer`, `agent`, `admin`,
`assistant`, `system`.

```json
{
  "ticketMessage": {
    "_id": "ObjectId",
    "ticket": "ObjectId",
    "sender": "ObjectId or safe user summary",
    "senderRole": "customer",
    "messageType": "reply",
    "body": "I can provide more details.",
    "attachments": [],
    "isInternal": false,
    "editedAt": null,
    "createdAt": "ISO-8601 timestamp",
    "updatedAt": "ISO-8601 timestamp"
  }
}
```

Ticket message types: `reply`, `internal_note`, `system`.

```json
{
  "aiActionLog": {
    "_id": "ObjectId",
    "actor": "ObjectId or safe user summary",
    "actorRole": "customer",
    "actionName": "lookup_order",
    "category": "order",
    "targetType": "order",
    "targetId": "ObjectId",
    "conversation": "ObjectId or safe conversation summary",
    "ticket": "ObjectId or safe ticket summary",
    "status": "pending",
    "riskLevel": "low",
    "inputSummary": {},
    "outputSummary": {},
    "errorCode": null,
    "errorMessage": null,
    "durationMs": 0,
    "idempotencyKey": null,
    "metadata": {},
    "createdAt": "ISO-8601 timestamp",
    "updatedAt": "ISO-8601 timestamp"
  }
}
```

Action categories: `order`, `refund`, `ticket`, `conversation`, `knowledge`, `auth`,
`system`, `other`. Statuses: `pending`, `succeeded`, `failed`, `denied`,
`rolled_back`. Risk levels: `low`, `medium`, `high`.

Paginated list endpoints return:

```json
{
  "status": "success",
  "results": 1,
  "pagination": {
    "page": 1,
    "limit": 10,
    "total": 1,
    "totalPages": 1,
    "hasPreviousPage": false,
    "hasNextPage": false
  },
  "resourceName": []
}
```

Page defaults to `1` and is bounded to `1..10000`; limit defaults to `10` and is
bounded to `1..100`. Sort uses an allowlisted field, optionally prefixed with `-`
for descending order. Most resource lists default to newest first; conversations
default to most recently updated first. Message lists are chronological and do not
accept a sort parameter.

The five main resource lists return pagination metadata with `page`, `limit`,
`total`, `totalPages`, `hasPreviousPage`, and `hasNextPage`. Nested ticket and
conversation message lists return `page`, `limit`, `total`, and `totalPages`.

For the five main resource lists (orders, refunds, tickets, conversations, and AI
action logs), `from` and `to` must be supplied together as ISO-8601 dates or
datetimes, with a maximum range of 366 days. `search` is a literal, case-insensitive
search of at most 100 printable characters. Unsupported query names and invalid
filters return `400`. Customers remain ownership-scoped when filters or searches
are applied.

## Root and health

| Method and path | Access | Success |
| --- | --- | --- |
| `GET /` | Public | `200` welcome envelope with `endpoints.health` |
| `GET /api/v1/health` | Public | `200` process health and environment metadata |

`GET /` accepts no query parameters. Health response:

```json
{
  "status": "success",
  "message": "Welcome to the AI Customer Support and Action Agent API",
  "endpoints": { "health": "/api/v1/health" }
}
```

Health response:

```json
{
  "status": "success",
  "message": "AI Customer Support Agent Backend is operational",
  "timestamp": "ISO-8601 timestamp",
  "uptime": "seconds",
  "environment": "development"
}
```

## Authentication

### `POST /api/v1/auth/register`

Public customer registration. JSON body:

| Field | Requirement |
| --- | --- |
| `name` | Required non-empty string |
| `email` | Required valid email |
| `password` | Required string, at least 6 characters |
| `phone` | Optional string or `null` |

The public payload cannot choose `role` or `status`; role is set to `customer`.
Returns `201` with `{ status, message, token, user }`. Duplicate email returns
`409`; invalid fields return `400`.

### `POST /api/v1/auth/login`

Public JSON body: `{ "email": "customer@example.test", "password": "..." }`.
Returns `200` with `{ status, message, token, user }`. Invalid credentials return
`401`; inactive accounts return `403`; invalid email/password fields return `400`.
The example address is illustrative, not a configured account.

### `GET /api/v1/auth/me`

Bearer JWT required. Returns `200` with `{ status, user }`, where `user` contains
`id`, `name`, `email`, `phone`, `role`, `status`, and `createdAt`.

## Orders

All order routes require a bearer JWT. Customers see and may request only their own
orders; agents and admins can access all orders.

| Method and path | Access | Request and success response |
| --- | --- | --- |
| `POST /api/v1/orders` | Authenticated | JSON `{ items, currency?, notes? }`; returns `201` `{ status, message, order }` |
| `GET /api/v1/orders` | Authenticated | Filters below; returns `200` paginated `{ orders }` |
| `GET /api/v1/orders/:id` | Owner or staff | Returns `200` `{ status, order }` |
| `PATCH /api/v1/orders/:id/status` | Agent/admin | JSON `{ "status": "confirmed" }`; returns `200` `{ status, message, order }` |

For order creation, `items` is a non-empty array of `{ name, sku?, quantity,
unitPrice }`. `name` is non-empty; `sku` is a string or null; `quantity` is an
integer of at least 1; `unitPrice` is a finite number of at least 0. The server
computes `totalAmount`; clients cannot set `user`, `status`, or `totalAmount`.
`currency` is an optional three-letter code (defaults to USD); `notes` is an
optional string or null. New orders start as `pending`.

List filters: `status`, `currency`, `minTotal`, `maxTotal`, `from`, `to`, `search`,
`page`, `limit`, `sort`. Search covers item name, SKU, and notes. Sort fields:
`createdAt`, `updatedAt`, `totalAmount`, `status`; default `-createdAt`.

Order status transitions:

| Current status | Allowed next status |
| --- | --- |
| `pending` | `confirmed`, `processing`, `cancelled` |
| `confirmed` | `processing`, `shipped`, `cancelled` |
| `processing` | `shipped`, `delivered`, `cancelled` |
| `shipped` | `delivered` |
| `delivered`, `cancelled` | None |

Invalid ID/status/transition returns `400`; unknown order returns `404`; a customer
attempting to access another customer's order receives `403`.

## Refunds

All refund routes require a bearer JWT. Customers are scoped to their own refunds;
agents and admins can access all.

| Method and path | Access | Request and success response |
| --- | --- | --- |
| `POST /api/v1/refunds` | Authenticated | JSON `{ orderId, amount, reason }`; returns `201` `{ status, message, refund }` |
| `GET /api/v1/refunds` | Authenticated | Filters below; returns `200` paginated `{ refunds }` |
| `GET /api/v1/refunds/:id` | Owner or staff | Returns `200` `{ status, refund }` |
| `PATCH /api/v1/refunds/:id/status` | Agent/admin | JSON `{ status, reviewNotes? }`; returns `200` `{ status, message, refund }` |

`orderId` must be a valid ObjectId, `amount` a finite number greater than zero
(rounded to cents), and `reason` a non-empty string. Cancelled or zero-total orders
cannot be refunded. The sum of pending, approved, and processed refund requests
cannot exceed the order total. A customer's refund request must reference their own
order.

List filters: `status`, `orderId`, `currency`, `minAmount`, `maxAmount`, `from`,
`to`, `search`, `page`, `limit`, `sort`. Search covers the reason. Sort fields:
`createdAt`, `updatedAt`, `amount`, `status`; default `-createdAt`.

Refund status transitions: `pending` to `approved` or `rejected`; `approved` to
`processed`; `rejected` and `processed` are terminal. `reviewNotes` may be a string
or null. Invalid values/transitions return `400`; missing order/refund returns
`404`; ownership violations return `403`.

## Tickets and ticket messages

All ticket routes require a bearer JWT. Customers access their own tickets;
agents/admins can view and update tickets across customers.

| Method and path | Access | Request and success response |
| --- | --- | --- |
| `POST /api/v1/tickets` | Authenticated | JSON `{ subject, description, priority?, category?, orderId?, refundId? }`; returns `201` `{ status, message, ticket }` |
| `GET /api/v1/tickets` | Authenticated | Filters below; returns `200` paginated `{ tickets }` |
| `GET /api/v1/tickets/:id` | Owner or staff | Returns `200` `{ status, ticket }` |
| `PATCH /api/v1/tickets/:id` | Owner or staff | Partial JSON update; returns `200` `{ status, message, ticket }` |
| `PATCH /api/v1/tickets/:id/assign` | Agent/admin | JSON `{ assigneeId }`; returns `200` `{ status, message, ticket }` |
| `POST /api/v1/tickets/:id/messages` | Owner or staff | JSON message body below; returns `201` `{ status, message, ticketMessage }` |
| `GET /api/v1/tickets/:id/messages` | Owner or staff | `page`, `limit`; returns `200` chronological messages and pagination |
| `GET /api/v1/tickets/:id/messages/:messageId` | Owner or staff | Returns `200` `{ status, ticketMessage }` |
| `PATCH /api/v1/tickets/:id/messages/:messageId` | Message sender | JSON `{ body }`; returns `200` `{ status, message, ticketMessage }` |
| `DELETE /api/v1/tickets/:id/messages/:messageId` | Agent/admin | Empty body; returns `200` `{ status, message }` |

Ticket creation requires non-empty `subject` and `description`. Optional `priority`
is `low`, `medium`, `high`, or `urgent` (default `medium`); `category` is a
non-empty string (default `general`). `orderId` and `refundId` must identify
existing resources; customers may attach only their own. Ticket status starts as
`open`.

Ticket list filters: `status`, `priority`, `assignedTo` (ObjectId or `unassigned`),
`category`, `from`, `to`, `search`, `page`, `limit`, `sort`. Search covers subject,
description, and ticket number. Sort fields: `createdAt`, `updatedAt`,
`ticketNumber`, `status`, `priority`; default `-createdAt`.

Customers may update only `description` and `priority`, and only while their ticket
is `open`. Staff may update `subject`, `description`, `category`, `priority`,
`status`, and `resolutionNotes`. Allowed ticket transitions are:
`open` -> `in_progress`, `pending_customer`, `resolved`;
`in_progress` -> `open`, `pending_customer`, `resolved`;
`pending_customer` -> `open`, `in_progress`, `resolved`;
`resolved` -> `in_progress`, `closed`; `closed` is terminal. Assignment requires an
existing active agent/admin user.

Ticket message creation accepts:

```json
{
  "body": "I still need help with this issue.",
  "messageType": "reply",
  "isInternal": false,
  "attachments": [
    { "url": "https://files.example.test/receipt.pdf", "name": "receipt.pdf", "mimeType": "application/pdf" }
  ]
}
```

`body` is required and at most 10,000 characters. `messageType` is `reply`,
`internal_note`, or `system` (default `reply`). `isInternal` is boolean.
`attachments` is optional, up to 10 items; each has an HTTP/HTTPS `url` and optional
`name`/`mimeType` strings (each at most 255 characters). Customers can create
public replies only; they cannot create internal notes or other message types.
Customers do not see internal messages. Only the original sender may edit a message;
internal messages are hidden as `404` from customers. Ticket-message lists sort by
creation time ascending; pagination uses `page` and `limit` (same bounds as above).

## Conversations and support chat

Conversation and message routes are the implemented support-chat HTTP interface;
there is no separate `/chat` route. All require a bearer JWT. Customers are
restricted to their own conversations; staff may access conversations across
customers and create new conversations for active customer accounts.

| Method and path | Access | Request and success response |
| --- | --- | --- |
| `POST /api/v1/conversations` | Authenticated | JSON `{ customerId?, channel?, title?, metadata? }`; returns `201` `{ status, message, conversation }` |
| `GET /api/v1/conversations` | Authenticated | Filters below; returns `200` paginated `{ conversations }` |
| `GET /api/v1/conversations/:id` | Owner or staff | Returns `200` `{ status, conversation }` |
| `PATCH /api/v1/conversations/:id` | Owner or staff | Partial JSON update; returns `200` `{ status, message, conversation }` |
| `PATCH /api/v1/conversations/:id/archive` | Agent/admin | Empty body; returns `200` `{ status, message, conversation }` |
| `POST /api/v1/conversations/:id/messages` | Owner or staff | Message body below; returns `201` `{ status, message, conversationMessage }` |
| `GET /api/v1/conversations/:id/messages` | Owner or staff | `page`, `limit`; returns `200` chronological messages and pagination |

When a customer creates a conversation, `customerId` may be omitted (self) or must
equal their own ID. Staff must supply an active customer's `customerId`. `channel`
defaults to `web`; `title` is optional and at most 200 characters; `metadata` must
be an object.

Conversation list filters: `customer`, `status`, `assignedTo` (ObjectId or
`unassigned`), `channel`, `from`, `to`, `search`, `page`, `limit`, `sort`. Search
covers title. Sort fields: `createdAt`, `updatedAt`, `lastMessageAt`, `status`,
`title`; default `-updatedAt`.

Customers may update `title` only. Staff may update `title`, `channel`, `status`,
`assignedTo`, `linkedTicket`, and `metadata`. An assignee must be an active
agent/admin. A linked ticket must belong to the conversation customer. Archiving
sets status to `archived`.

Conversation message body:

```json
{
  "content": "Can you check my order?",
  "role": "user",
  "isInternal": false,
  "metadata": {},
  "attachments": [],
  "toolCalls": []
}
```

`content` is required, non-empty, and at most 10,000 characters. Roles are `user`,
`assistant`, `tool`, or `system`; default is `user` for customers and `assistant`
for staff. Customers can submit `user` role only and cannot set `isInternal: true`.
`senderRole` is derived from the authenticated user; if supplied, it must match.
`metadata` must be an object. Up to 10 HTTP/HTTPS attachments are accepted, each
with `url` and optional `name`/`mimeType` strings of at most 255 characters.

`toolCalls` is an optional array with at most 20 entries of
`{ id, name, arguments }`; `id` and `name` are non-empty strings of at most 200
characters, and `arguments` is an object or string no larger than 10,000 serialized
characters. Tool calls are allowed only on `assistant` messages. A `tool` message
requires `toolCallId` (at most 200 characters); that field is rejected for other
roles. System/tool messages are marked internal. Customer message lists omit
internal messages; staff can see them. Message history is chronological and uses
`page`/`limit`.

## AI action logs

The HTTP API logs action metadata; actual secure action functions are an internal
CommonJS module and are not HTTP routes. All AI action-log routes require a bearer
JWT.

| Method and path | Access | Request and success response |
| --- | --- | --- |
| `POST /api/v1/ai-actions` | Authenticated | JSON body below; returns `201` `{ status, message, aiActionLog }` |
| `GET /api/v1/ai-actions` | Authenticated | Filters below; returns `200` paginated `{ aiActionLogs }` |
| `GET /api/v1/ai-actions/:id` | Owner or staff | Returns `200` `{ status, aiActionLog }` |
| `PATCH /api/v1/ai-actions/:id` | Agent/admin | Partial result/status update; returns `200` `{ status, message, aiActionLog }` |

Creation accepts only `actionName` (required, 1-120 characters), `category`
(optional, defaults to `other`), `targetType` (optional, at most 60 characters),
`targetId` (optional ObjectId), `conversation` and `ticket` (optional existing
ObjectIds), `riskLevel` (optional, defaults to `low`), `inputSummary`, optional
`idempotencyKey` (at most 200 characters), and `metadata`. Summary/metadata values
must be JSON objects no larger than 10,000 serialized characters and cannot contain
a `passwordHash` key. `actor`, `actorRole`, `status`, `outputSummary`, and other
server-managed fields are not accepted. The authenticated actor is recorded and the
initial status is `pending`. Customers cannot create `system` category or `high`
risk logs, and referenced conversations/tickets must belong to them.

List filters: `actor`, `category`, `status`, `riskLevel`, `conversation`, `ticket`,
`from`, `to`, `search`, `page`, `limit`, `sort`. Customers are always scoped to
their own actor ID; requesting another actor ID returns `403`. Search covers
`actionName`, `targetType`, and `errorCode`. Sort fields: `createdAt`, `updatedAt`,
`actionName`, `category`, `status`, `riskLevel`, `durationMs`; default `-createdAt`.

Only agents/admins can update logs. Allowed fields are `status`, `outputSummary`,
`errorCode` (at most 80 characters or null), `errorMessage` (at most 1,000
characters or null), and finite non-negative `durationMs`. Status transitions:
`pending` -> `succeeded`, `failed`, `denied`, or `rolled_back`; `failed` ->
`rolled_back`; other states are terminal.

## Dashboard summary

### `GET /api/v1/dashboard/summary`

Requires an agent or admin bearer token. Query parameters:

| Parameter | Constraint |
| --- | --- |
| `days` | Optional integer from 1 to 90; default 30 |
| `limit` | Optional integer from 1 to 20; default 10; caps recent AI activity |

Returns `200` with this structure:

```json
{
  "status": "success",
  "summary": {
    "period": { "from": "ISO-8601 timestamp", "to": "ISO-8601 timestamp" },
    "overview": {
      "orders": 0,
      "refunds": 0,
      "tickets": 0,
      "conversations": 0,
      "aiActionLogs": 0
    },
    "orders": {
      "totalCount": 0,
      "nonCancelledOrderTotalByCurrency": [],
      "statusBreakdown": []
    },
    "refunds": {
      "totalCount": 0,
      "pendingCount": 0,
      "statusBreakdown": [],
      "currencyBreakdown": []
    },
    "tickets": {
      "totalCount": 0,
      "openCount": 0,
      "highPriorityOpenCount": 0,
      "statusBreakdown": [],
      "priorityBreakdown": []
    },
    "conversations": {
      "totalCount": 0,
      "activeCount": 0,
      "statusBreakdown": []
    },
    "aiActions": {
      "totalCount": 0,
      "statusBreakdown": [],
      "riskBreakdown": [],
      "recent": []
    }
  }
}
```

The period ends at the request time and starts `days` earlier. Order currency
totals exclude cancelled orders; refund currency breakdowns include requested,
active, and pending amounts. Recent AI entries contain only `id`, `actionName`,
`category`, `status`, `riskLevel`, `durationMs`, and `createdAt`; action
input/output summaries are not returned. Invalid query values return `400`;
customers receive `403`.

## Environment variable formats

This table documents accepted formats and validation constraints, not configured
values. Do not put secrets or live environment values in this document.

| Name | Format and validation |
| --- | --- |
| `NODE_ENV` | One of `development`, `test`, or `production` |
| `MONGODB_URI` | MongoDB URI using `mongodb://` or `mongodb+srv://`; required outside test mode |
| `JWT_SECRET` | Opaque high-entropy string; required outside test mode and at least 32 characters in production |
| `JWT_EXPIRES_IN` | Integer duration, optionally followed by `s`, `m`, `h`, `d`, `w`, or `y` |
| `CORS_ORIGINS` | Comma-separated explicit `http://` or `https://` origins; no paths, credentials, wildcards, query, or fragment; required in production |
| `PORT` | Decimal integer from 1 through 65535 |
| `RATE_LIMIT_WINDOW_MS` | Integer milliseconds from 1000 through 86400000 |
| `API_RATE_LIMIT_MAX` | Positive integer from 1 through 100000 |
| `AUTH_RATE_LIMIT_MAX` | Positive integer from 1 through 10000 |
| `AI_ACTION_RATE_LIMIT_MAX` | Positive integer from 1 through 10000 |

## Curl examples

Set `BASE_URL` to the service base URL and `TOKEN` to the JWT returned by login or
registration. Keep real tokens in a local shell variable; do not commit them.

```bash
BASE_URL="http://localhost:5000"

# Public health check
curl "$BASE_URL/api/v1/health"

# Register a customer (or use POST /api/v1/auth/login)
curl -X POST "$BASE_URL/api/v1/auth/register" \
  -H "Content-Type: application/json" \
  -d '{"name":"Jordan Example","email":"jordan@example.test","password":"change-this","phone":null}'

# Create an order
curl -X POST "$BASE_URL/api/v1/orders" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"items":[{"name":"Desk lamp","sku":"LAMP-1","quantity":1,"unitPrice":39.5}],"currency":"USD","notes":"Leave at the front desk"}'

# Filter and paginate the caller's own orders
curl "$BASE_URL/api/v1/orders?status=pending&page=1&limit=10&sort=-createdAt" \
  -H "Authorization: Bearer $TOKEN"

# Start a support conversation and add a customer message
curl -X POST "$BASE_URL/api/v1/conversations" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"channel":"web","title":"Help with my order"}'

curl -X POST "$BASE_URL/api/v1/conversations/CONVERSATION_ID/messages" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"content":"Can you check my order?","role":"user"}'
```

Replace `CONVERSATION_ID` with the `_id` returned from conversation creation.
Examples use reserved `.test` addresses and placeholder identifiers; they are not
real accounts or credentials.

## Not currently implemented as HTTP endpoints

- **TODO:** No standalone `/api/v1/chat` or LLM completion endpoint is registered.
  Use the conversation/message endpoints for stored support chat; AI orchestration
  is not exposed here.
- **TODO:** No KnowledgeArticle search/CRUD or generic `/api/v1/actions` endpoint is
  registered. Secure action functions are internal code, not public routes.
