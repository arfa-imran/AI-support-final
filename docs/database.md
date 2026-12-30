# Database Reference

## Overview

The backend uses MongoDB through Mongoose. The model registry defines the 12
collections listed below; collection names are Mongoose's default pluralized names.
All schemas enable `timestamps`, so documents receive `createdAt` and `updatedAt`.
Mongoose also supplies the standard `_id` ObjectId and `__v` version key unless
serialization or connection configuration changes them.

This document describes the declared schemas and indexes, not a snapshot of any
database. MongoDB references (`ref`) are application-level ObjectId references;
they do not create relational foreign keys or automatic cascade behavior. No
database URI, secret, token, or live environment value is included here.

## Environment-variable formats

The formats and validation below are taken from the environment parser. They are
not configured values.

| Name | Format and validation |
| --- | --- |
| `NODE_ENV` | One of `development`, `test`, or `production` |
| `MONGODB_URI` | MongoDB connection URI using the standard or SRV scheme; required outside test mode |
| `JWT_SECRET` | String; required outside test mode and at least 32 characters in production (use a high-entropy value) |
| `JWT_EXPIRES_IN` | Integer duration, optionally suffixed by `s`, `m`, `h`, `d`, `w`, or `y` |
| `CORS_ORIGINS` | Comma-separated explicit HTTP(S) origins without paths, credentials, wildcards, queries, or fragments; required in production |
| `PORT` | Decimal integer from 1 through 65535 |
| `RATE_LIMIT_WINDOW_MS` | Integer milliseconds from 1000 through 86400000 |
| `API_RATE_LIMIT_MAX` | Integer from 1 through 100000 |
| `AUTH_RATE_LIMIT_MAX` | Integer from 1 through 10000 |
| `AI_ACTION_RATE_LIMIT_MAX` | Integer from 1 through 10000 |

`MONGODB_URI` and `JWT_SECRET` are required outside test mode. Production also
requires an explicit CORS allowlist. This reference intentionally gives formats
only, not examples of configured values.

## Schema conventions

- `ObjectId` fields with `ref` point to another Mongoose model. The reference alone
  does not enforce that the target exists or that the caller owns it.
- `Mixed` means `mongoose.Schema.Types.Mixed`; object/array shape validation is
  described where the model declares it.
- `optional` means the schema does not mark a field as required; fields with a
  default may still be stored as null, an empty array, or an empty object.
- Indexes listed below include explicit schema indexes and `index: true` /
  `unique: true` field options. MongoDB must build/retain them for the constraints
  and query performance to apply.

## Collection catalog

### `users` — `User`

| Field | Type | Required/default | Constraints and references |
| --- | --- | --- | --- |
| `name` | String | Required | Trimmed |
| `email` | String | Required | Unique; lowercase and trimmed; matches `/^\S+@\S+\.\S+$/` |
| `phone` | String | Optional, `null` | Trimmed |
| `passwordHash` | String | Required | `select: false`; never expose in API responses |
| `role` | String | `customer` | Enum: `customer`, `admin`, `agent` |
| `status` | String | `active` | Enum: `active`, `inactive` |

**Indexes:** unique ascending `email` index (from `unique: true`).

### `agents` — `Agent`

| Field | Type | Required/default | Constraints and references |
| --- | --- | --- | --- |
| `user` | ObjectId | Optional | Ref `User`; partial unique index applies when this is an ObjectId |
| `name` | String | Required | Trimmed |
| `type` | String | `ai` | Required enum: `ai`, `human` |
| `model` | String | Optional, `null` | Trimmed |
| `capabilities` | Array of String | `[]` | — |
| `isActive` | Boolean | `true` | — |

**Indexes:** `{ type: 1, isActive: 1 }`; unique partial `{ user: 1 }` where `user`
has BSON type `objectId`.

### `conversations` — `Conversation`

| Field | Type | Required/default | Constraints and references |
| --- | --- | --- | --- |
| `customer` | ObjectId | Required | Ref `User`; indexed |
| `channel` | String | `web` | Enum: `web`, `api`, `widget`, `email`, `voice`, `other` |
| `status` | String | `active` | Enum: `active`, `resolved`, `archived`, `escalated`; indexed |
| `title` | String | Optional, `null` | Trimmed; maximum 200 characters |
| `assignedTo` | ObjectId | Optional, `null` | Ref `User`; indexed |
| `linkedTicket` | ObjectId | Optional, `null` | Ref `Ticket` |
| `metadata` | Mixed/object | `{}` | Validator rejects null and arrays |
| `lastMessageAt` | Date | Optional, `null` | — |
| `messageCount` | Number | `0` | Minimum 0 |

**Indexes:** `{ customer: 1 }`, `{ status: 1 }`, `{ assignedTo: 1 }`,
`{ customer: 1, updatedAt: -1 }`, `{ status: 1, lastMessageAt: -1 }`.

### `conversationmessages` — `ConversationMessage`

Embedded schemas for attachments and tool calls have `_id: false`.

| Field | Type | Required/default | Constraints and references |
| --- | --- | --- | --- |
| `conversation` | ObjectId | Required | Ref `Conversation`; indexed |
| `sender` | ObjectId | Optional, `null` | Ref `User` |
| `senderRole` | String | Required | Enum: `customer`, `agent`, `admin`, `assistant`, `system` |
| `role` | String | Required | Enum: `user`, `assistant`, `tool`, `system` |
| `content` | String | Required | Trimmed; maximum 10000 characters |
| `toolCalls` | Array of embedded objects | `[]` | Maximum 20; each has required `id` and `name` (trimmed, max 200) and required Mixed `arguments` |
| `toolCallId` | String | Required when `role` is `tool` | Trimmed; maximum 200 characters |
| `attachments` | Array of embedded objects | `[]` | Maximum 10; each requires HTTP(S) `url`; optional trimmed `name` and `mimeType` max 255 |
| `isInternal` | Boolean | `false` | — |
| `metadata` | Mixed/object | `{}` | Validator rejects null and arrays |

**Indexes:** `{ conversation: 1 }`; `{ conversation: 1, createdAt: 1 }`.

### `messages` — `Message`

| Field | Type | Required/default | Constraints and references |
| --- | --- | --- | --- |
| `conversation` | ObjectId | Required | Ref `Conversation`; indexed |
| `senderType` | String | Required | Enum: `customer`, `agent`, `system` |
| `senderId` | ObjectId | Optional, `null` | Indexed; no Mongoose `ref` is declared |
| `content` | String | Required | Trimmed |
| `contentType` | String | `text` | Enum: `text`, `image`, `file` |
| `isRead` | Boolean | `false` | Indexed |

**Indexes:** `{ conversation: 1 }`, `{ senderId: 1 }`, `{ isRead: 1 }`,
`{ conversation: 1, createdAt: 1 }`.

**TODO:** This model is exported by the registry but no current source usage was
found. Confirm whether it is a legacy message model or should be wired into a
service before relying on it.

### `tickets` — `Ticket`

| Field | Type | Required/default | Constraints and references |
| --- | --- | --- | --- |
| `ticketNumber` | String | Required | Unique; trimmed |
| `user` | ObjectId | Required | Ref `User`; indexed |
| `assignedTo` | ObjectId | Optional, `null` | Ref `User`; indexed |
| `subject` | String | Required | Trimmed |
| `description` | String | Required | Trimmed |
| `category` | String | `general` | Trimmed; no schema enum or max length |
| `priority` | String | `medium` | Enum: `low`, `medium`, `high`, `urgent`; indexed |
| `status` | String | `open` | Enum: `open`, `in_progress`, `pending_customer`, `resolved`, `closed`; indexed |
| `order` | ObjectId | Optional, `null` | Ref `Order` |
| `refund` | ObjectId | Optional, `null` | Ref `Refund` |
| `resolutionNotes` | String | Optional, `null` | Trimmed |

**Indexes:** unique `ticketNumber`; `{ user: 1 }`, `{ assignedTo: 1 }`,
`{ priority: 1 }`, `{ status: 1 }`; `{ user: 1, createdAt: -1 }`,
`{ assignedTo: 1, createdAt: -1 }`, `{ status: 1, createdAt: -1 }`.

### `ticketmessages` — `TicketMessage`

Attachment subdocuments have `_id: false`.

| Field | Type | Required/default | Constraints and references |
| --- | --- | --- | --- |
| `ticket` | ObjectId | Required | Ref `Ticket`; indexed |
| `sender` | ObjectId | Required | Ref `User`; indexed |
| `senderRole` | String | Required | Enum: `customer`, `agent`, `admin` |
| `messageType` | String | `reply` | Enum: `reply`, `internal_note`, `system` |
| `body` | String | Required | Trimmed; maximum 10000 characters |
| `attachments` | Array of embedded objects | `[]` | Maximum 10; each requires HTTP(S) `url`; optional trimmed `name` and `mimeType` max 255 |
| `isInternal` | Boolean | `false` | — |
| `editedAt` | Date | Optional, `null` | — |

**Indexes:** `{ ticket: 1 }`, `{ sender: 1 }`, `{ ticket: 1, createdAt: 1 }`,
`{ sender: 1, createdAt: 1 }`.

### `orders` — `Order`

Order item subdocuments have `_id: false`.

| Field | Type | Required/default | Constraints and references |
| --- | --- | --- | --- |
| `user` | ObjectId | Required | Ref `User`; indexed |
| `items` | Array of embedded objects | Required | At least one item |
| `items[].name` | String | Required | Trimmed |
| `items[].sku` | String | Optional, `null` | Trimmed |
| `items[].quantity` | Number | Required | Integer; minimum 1 |
| `items[].unitPrice` | Number | Required | Minimum 0 |
| `currency` | String | `USD` | Uppercase, trimmed; three letters |
| `totalAmount` | Number | Required | Minimum 0 |
| `status` | String | `pending` | Enum: `pending`, `confirmed`, `processing`, `shipped`, `delivered`, `cancelled`; indexed |
| `notes` | String | Optional, `null` | Trimmed |

**Indexes:** `{ user: 1 }`, `{ status: 1 }`, `{ user: 1, createdAt: -1 }`,
`{ status: 1, createdAt: -1 }`.

Order creation computes `totalAmount` from the submitted items in the controller;
the schema itself only requires a non-negative amount.

### `refunds` — `Refund`

| Field | Type | Required/default | Constraints and references |
| --- | --- | --- | --- |
| `order` | ObjectId | Required | Ref `Order`; indexed |
| `user` | ObjectId | Required | Ref `User`; indexed |
| `amount` | Number | Required | Finite and greater than 0 |
| `currency` | String | `USD` | Uppercase, trimmed; three letters |
| `reason` | String | Required | Trimmed |
| `status` | String | `pending` | Enum: `pending`, `approved`, `rejected`, `processed`; indexed |
| `reviewedBy` | ObjectId | Optional, `null` | Ref `User` |
| `reviewNotes` | String | Optional, `null` | Trimmed |

**Indexes:** `{ order: 1 }`, `{ user: 1 }`, `{ status: 1 }`,
`{ user: 1, createdAt: -1 }`, `{ order: 1, createdAt: -1 }`,
`{ status: 1, createdAt: -1 }`.

The refund API applies additional rules: it rejects cancelled/zero-total orders and
prevents pending, approved, and processed refund totals from exceeding the order
total. These are controller/service checks, not schema-level constraints.

### `knowledgearticles` — `KnowledgeArticle`

| Field | Type | Required/default | Constraints and references |
| --- | --- | --- | --- |
| `title` | String | Required | Trimmed |
| `content` | String | Required | — |
| `category` | String | Required | Trimmed; indexed |
| `tags` | Array of String | `[]` | Indexed |
| `source` | String | Optional, `null` | Trimmed |
| `status` | String | `draft` | Enum: `draft`, `published`, `archived`; indexed |

**Indexes:** `{ category: 1 }`, `{ tags: 1 }`, `{ status: 1 }`; text index
`{ title: "text", content: "text", tags: "text" }`.

**TODO:** The model is registered but no HTTP or source-level read/write usage was
found. Define its ownership, publication workflow, and retention policy before
documenting a public lifecycle.

### `actions` — `Action`

| Field | Type | Required/default | Constraints and references |
| --- | --- | --- | --- |
| `conversation` | ObjectId | Required | Ref `Conversation`; indexed |
| `agent` | ObjectId | Optional, `null` | Ref `Agent`; indexed |
| `actionType` | String | Required | Trimmed; indexed |
| `input` | Mixed | `{}` | — |
| `output` | Mixed | `{}` | — |
| `status` | String | `pending` | Enum: `pending`, `success`, `failed`; indexed |
| `executedAt` | Date | Optional, `null` | — |

**Indexes:** `{ conversation: 1 }`, `{ agent: 1 }`, `{ actionType: 1 }`,
`{ status: 1 }`, `{ conversation: 1, createdAt: 1 }`.

**TODO:** The model is registered but no current source usage or HTTP route was
found. Clarify whether it is a legacy action record or an active persistence model.

### `aiactionlogs` — `AiActionLog`

| Field | Type | Required/default | Constraints and references |
| --- | --- | --- | --- |
| `actor` | ObjectId | Optional, `null` | Ref `User`; indexed |
| `actorRole` | String | Required | Enum: `customer`, `agent`, `admin`, `assistant`, `system` |
| `actionName` | String | Required | Trimmed; maximum 120 characters; indexed |
| `category` | String | `other` | Enum: `order`, `refund`, `ticket`, `conversation`, `knowledge`, `auth`, `system`, `other`; indexed |
| `targetType` | String | Optional, `null` | Trimmed; maximum 60 characters |
| `targetId` | ObjectId | Optional, `null` | No `ref` declared |
| `conversation` | ObjectId | Optional, `null` | Ref `Conversation`; indexed |
| `ticket` | ObjectId | Optional, `null` | Ref `Ticket` |
| `status` | String | `pending` | Enum: `pending`, `succeeded`, `failed`, `denied`, `rolled_back`; indexed |
| `riskLevel` | String | `low` | Enum: `low`, `medium`, `high` |
| `inputSummary` | Mixed/object | `{}` | Plain object; serialized size at most 10000 characters |
| `outputSummary` | Mixed/object | `{}` | Plain object; serialized size at most 10000 characters |
| `errorCode` | String | Optional, `null` | Trimmed; maximum 80 characters |
| `errorMessage` | String | Optional, `null` | Trimmed; maximum 1000 characters |
| `durationMs` | Number | `0` | Finite; minimum 0 |
| `idempotencyKey` | String | Optional, `null` | Trimmed; maximum 200 characters |
| `metadata` | Mixed/object | `{}` | Plain object; serialized size at most 10000 characters |

**Indexes:** `{ actor: 1 }`, `{ actionName: 1 }`, `{ category: 1 }`,
`{ conversation: 1 }`, `{ status: 1 }`; `{ actor: 1, createdAt: -1 }`,
`{ category: 1, status: 1, createdAt: -1 }`,
`{ conversation: 1, createdAt: -1 }`.

The API derives `actor` and `actorRole` from the authenticated principal and starts
new logs as `pending`. It rejects `passwordHash` keys in supplied summaries.
`targetType`/`targetId` are descriptive and polymorphic; no target reference or
foreign-key validation is declared by the schema.

## Relationships and access/ownership

| Relationship | Schema reference | Access or integrity note |
| --- | --- | --- |
| User to Agent | `Agent.user` optional unique `User` ref | Partial unique index permits at most one linked Agent record per User; the field may be absent |
| User to Order | `Order.user` required `User` ref | Order API scopes customers to their own orders; agent/admin can access across users |
| User and Order to Refund | `Refund.user` and required `Refund.order` refs | Refund API checks the customer owns the order; staff can review statuses |
| User to Ticket | `Ticket.user` required `User` ref | Customers access their own tickets; staff can access across users |
| User to assigned Ticket/Conversation | `Ticket.assignedTo`, `Conversation.assignedTo` optional `User` refs | API assignment requires an active agent/admin account |
| Order/Refund to Ticket | `Ticket.order`, `Ticket.refund` optional refs | Ticket creation checks attached resource ownership for customers |
| User to Conversation | `Conversation.customer` required `User` ref | Customers access their own conversations; staff can work across customers |
| Ticket to Conversation | `Conversation.linkedTicket` optional `Ticket` ref | API verifies the linked ticket belongs to the conversation customer |
| Conversation to conversation messages | `ConversationMessage.conversation` required ref | Customer message reads omit internal messages; staff can read internal messages |
| User to conversation messages | `ConversationMessage.sender` optional ref | Sender role is stored separately; `role` describes the message/AI/tool role |
| Conversation to legacy messages | `Message.conversation` required ref | `Message.senderId` has no declared Mongoose ref; see the model TODO |
| Conversation to actions | `Action.conversation` required ref | Optional `Action.agent` points to an Agent; see the model TODO |
| Ticket to ticket messages | `TicketMessage.ticket` required ref | Ticket owner sees public messages; internal notes are hidden from customers |
| User to ticket messages | `TicketMessage.sender` required ref | The sender role enum is `customer`, `agent`, or `admin` |
| User/Conversation/Ticket to action logs | Optional refs on `AiActionLog.actor`, `.conversation`, `.ticket` | Customers are scoped to their own actor/log and linked resources; staff can filter across actors |

Reference existence and ownership are checked by application controllers where
implemented; MongoDB does not enforce foreign keys, cascade deletes, or all
cross-document ownership rules. The User API serializer and schema selection keep
`passwordHash` out of ordinary reads and responses.

## ER diagram

The diagram uses the schema references above. It contains the registered entities;
embedded item, attachment, and tool-call objects are shown as attributes rather
than separate collections. A missing edge means no Mongoose `ref` is declared.

```mermaid
erDiagram
    USER ||--o{ ORDER : places
    ORDER ||--o{ REFUND : has
    USER ||--o{ REFUND : requests
    USER |o--o{ REFUND : reviews
    USER |o--o| AGENT : optionally_links
    USER ||--o{ TICKET : owns
    USER |o--o{ TICKET : assigned_to
    ORDER |o--o{ TICKET : linked_order
    REFUND |o--o{ TICKET : linked_refund
    USER ||--o{ CONVERSATION : customer
    USER |o--o{ CONVERSATION : assigned_to
    TICKET |o--o{ CONVERSATION : linked_ticket
    CONVERSATION ||--o{ CONVERSATION_MESSAGE : contains
    USER |o--o{ CONVERSATION_MESSAGE : sends
    CONVERSATION ||--o{ MESSAGE : contains
    TICKET ||--o{ TICKET_MESSAGE : contains
    USER ||--o{ TICKET_MESSAGE : sends
    CONVERSATION ||--o{ ACTION : records
    AGENT |o--o{ ACTION : executes
    USER |o--o{ AI_ACTION_LOG : actor
    CONVERSATION |o--o{ AI_ACTION_LOG : context
    TICKET |o--o{ AI_ACTION_LOG : context

    USER {
        ObjectId _id PK
        string name
        string email UK
        string phone
        string passwordHash "select false"
        string role "customer admin agent"
        string status "active inactive"
        Date createdAt
        Date updatedAt
    }

    AGENT {
        ObjectId _id PK
        ObjectId user FK "optional unique partial"
        string name
        string type "ai human"
        string model
        Array capabilities
        boolean isActive
        Date createdAt
        Date updatedAt
    }

    ORDER {
        ObjectId _id PK
        ObjectId user FK
        Array items "embedded order items"
        string currency
        number totalAmount
        string status
        string notes
        Date createdAt
        Date updatedAt
    }

    REFUND {
        ObjectId _id PK
        ObjectId order FK
        ObjectId user FK
        number amount
        string currency
        string reason
        string status
        ObjectId reviewedBy FK
        string reviewNotes
        Date createdAt
        Date updatedAt
    }

    TICKET {
        ObjectId _id PK
        string ticketNumber UK
        ObjectId user FK
        ObjectId assignedTo FK
        string subject
        string description
        string category
        string priority
        string status
        ObjectId order FK
        ObjectId refund FK
        string resolutionNotes
        Date createdAt
        Date updatedAt
    }

    TICKET_MESSAGE {
        ObjectId _id PK
        ObjectId ticket FK
        ObjectId sender FK
        string senderRole
        string messageType
        string body
        Array attachments
        boolean isInternal
        Date editedAt
        Date createdAt
        Date updatedAt
    }

    CONVERSATION {
        ObjectId _id PK
        ObjectId customer FK
        string channel
        string status
        string title
        ObjectId assignedTo FK
        ObjectId linkedTicket FK
        Mixed metadata
        Date lastMessageAt
        number messageCount
        Date createdAt
        Date updatedAt
    }

    CONVERSATION_MESSAGE {
        ObjectId _id PK
        ObjectId conversation FK
        ObjectId sender FK
        string senderRole
        string role
        string content
        Array toolCalls
        string toolCallId
        Array attachments
        boolean isInternal
        Mixed metadata
        Date createdAt
        Date updatedAt
    }

    MESSAGE {
        ObjectId _id PK
        ObjectId conversation FK
        string senderType
        ObjectId senderId
        string content
        string contentType
        boolean isRead
        Date createdAt
        Date updatedAt
    }

    ACTION {
        ObjectId _id PK
        ObjectId conversation FK
        ObjectId agent FK
        string actionType
        Mixed input
        Mixed output
        string status
        Date executedAt
        Date createdAt
        Date updatedAt
    }

    KNOWLEDGE_ARTICLE {
        ObjectId _id PK
        string title
        string content
        string category
        Array tags
        string source
        string status
        Date createdAt
        Date updatedAt
    }

    AI_ACTION_LOG {
        ObjectId _id PK
        ObjectId actor FK
        string actorRole
        string actionName
        string category
        string targetType
        ObjectId targetId
        ObjectId conversation FK
        ObjectId ticket FK
        string status
        string riskLevel
        Mixed inputSummary
        Mixed outputSummary
        string errorCode
        string errorMessage
        number durationMs
        string idempotencyKey
        Mixed metadata
        Date createdAt
        Date updatedAt
    }
```
