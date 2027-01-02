# Entity-Relationship (ER) Diagram

This document details the complete data architecture and relationships for the **AI Customer Support and Action Agent** backend, based strictly on the Mongoose models defined in [`src/models/`](../src/models/).

---

## 1. Visual ER Diagram (Crow's Foot Notation)

```mermaid
erDiagram
    USER ||--o{ CONVERSATION : "initiates"
    USER ||--o{ TICKET : "creates"
    USER |o--o{ TICKET : "assigned to"
    USER ||--o{ TICKET_MESSAGE : "sends"
    USER |o--o{ CONVERSATION : "assigned to"
    USER ||--o{ CONVERSATION_MESSAGE : "sends"
    AGENT |o--o{ ACTION : "executes"
    CONVERSATION ||--o{ MESSAGE : "contains"
    CONVERSATION ||--o{ CONVERSATION_MESSAGE : "stores"
    CONVERSATION ||--o{ ACTION : "triggers"
    USER |o--o{ AI_ACTION_LOG : "acts"
    CONVERSATION |o--o{ AI_ACTION_LOG : "context for"
    TICKET |o--o{ AI_ACTION_LOG : "target for"
    ORDER |o--o{ TICKET : "linked to"
    REFUND |o--o{ TICKET : "linked to"
    TICKET ||--o{ TICKET_MESSAGE : "contains"

    USER {
        ObjectId _id PK
        string name
        string email UK "unique, lowercase, trimmed"
        string phone "optional"
        string role "enum: customer, admin"
        string status "enum: active, inactive"
        date createdAt
        date updatedAt
    }

    AGENT {
        ObjectId _id PK
        string name
        string type "enum: ai, human"
        string model "optional, e.g. gpt-4o, claude-3-5-sonnet"
        array capabilities "array of strings"
        boolean isActive "default: true"
        date createdAt
        date updatedAt
    }

    CONVERSATION {
        ObjectId _id PK
        ObjectId customer FK "ref: User, required"
        ObjectId assignedTo FK "ref: User, optional"
        ObjectId linkedTicket FK "ref: Ticket, optional"
        string channel "enum: web, api, widget, email, voice, other"
        string status "enum: active, resolved, archived, escalated"
        string title "optional, max 200 characters"
        object metadata
        date lastMessageAt "optional"
        number messageCount "default: 0"
        date createdAt
        date updatedAt
    }

    MESSAGE {
        ObjectId _id PK
        ObjectId conversation FK "ref: Conversation, required"
        string senderType "enum: customer, agent, system"
        ObjectId senderId "optional, polymorphic reference"
        string content "required"
        string contentType "enum: text, image, file"
        boolean isRead "default: false"
        date createdAt
        date updatedAt
    }

    CONVERSATION_MESSAGE {
        ObjectId _id PK
        ObjectId conversation FK "ref: Conversation, required"
        ObjectId sender FK "ref: User, optional"
        string senderRole "enum: customer, agent, admin, assistant, system"
        string role "enum: user, assistant, tool, system"
        string content "required, max 10000 characters"
        array toolCalls "optional validated calls"
        string toolCallId "optional"
        array attachments "validated HTTP/HTTPS URLs"
        boolean isInternal "default: false"
        object metadata
        date createdAt
        date updatedAt
    }

    TICKET {
        ObjectId _id PK
        string ticketNumber UK "required"
        ObjectId user FK "ref: User, required"
        ObjectId assignedTo FK "ref: User, optional"
        ObjectId order FK "ref: Order, optional"
        ObjectId refund FK "ref: Refund, optional"
        string subject "required"
        string description "required"
        string category "default: general"
        string priority "enum: low, medium, high, urgent"
        string status "enum: open, in_progress, pending_customer, resolved, closed"
        string resolutionNotes "optional"
        date createdAt
        date updatedAt
    }

    TICKET_MESSAGE {
        ObjectId _id PK
        ObjectId ticket FK "ref: Ticket, required"
        ObjectId sender FK "ref: User, required"
        string senderRole "enum: customer, agent, admin"
        string messageType "enum: reply, internal_note, system"
        string body "required, max 10000 characters"
        array attachments "validated HTTP/HTTPS URLs"
        boolean isInternal "default: false"
        date editedAt "optional"
        date createdAt
        date updatedAt
    }

    ACTION {
        ObjectId _id PK
        ObjectId conversation FK "ref: Conversation, required"
        ObjectId agent FK "ref: Agent, optional"
        string actionType "required"
        mixed input "optional, object payload"
        mixed output "optional, object payload"
        string status "enum: pending, success, failed"
        date executedAt "optional"
        date createdAt
        date updatedAt
    }

    AI_ACTION_LOG {
        ObjectId _id PK
        ObjectId actor FK "ref: User, optional"
        string actorRole "enum: customer, agent, admin, assistant, system"
        string actionName "required, max 120 characters"
        string category "enum: order, refund, ticket, conversation, knowledge, auth, system, other"
        string targetType "optional, max 60 characters"
        ObjectId targetId "optional"
        ObjectId conversation FK "ref: Conversation, optional"
        ObjectId ticket FK "ref: Ticket, optional"
        string status "enum: pending, succeeded, failed, denied, rolled_back"
        string riskLevel "enum: low, medium, high"
        object inputSummary
        object outputSummary
        string errorCode "optional, max 80 characters"
        string errorMessage "optional, max 1000 characters"
        number durationMs "minimum: 0"
        string idempotencyKey "optional, max 200 characters"
        object metadata
        date createdAt
        date updatedAt
    }

    KNOWLEDGE_ARTICLE {
        ObjectId _id PK
        string title "required"
        string content "required"
        string category "required"
        array tags "array of strings"
        string source "optional"
        string status "enum: draft, published, archived"
        date createdAt
        date updatedAt
    }
```

---

## 2. Relationship Cardinality & Specifications

| Parent Entity | Relationship | Child Entity | Foreign Key Field | Cardinality | Description |
| :--- | :---: | :--- | :--- | :---: | :--- |
| **User** | `||--o{` | **Conversation** | `Conversation.customer` | `1 : 0..*` | A user can initiate zero or many conversations. Each conversation belongs to exactly one customer. |
| **User** | `|o--o{` | **Conversation** | `Conversation.assignedTo` | `0..1 : 0..*` | An admin or agent user can be assigned to multiple conversations. |
| **User** | `||--o{` | **Ticket** | `Ticket.user` | `1 : 0..*` | A user can create zero or many support tickets. Each ticket must belong to a user. |
| **User** | `|o--o{` | **Ticket** | `Ticket.assignedTo` | `0..1 : 0..*` | An admin or agent user can be assigned to tickets; a ticket may be unassigned. |
| **User** | `||--o{` | **TicketMessage** | `TicketMessage.sender` | `1 : 0..*` | A user may author multiple replies or staff notes. |
| **Agent** | `|o--o{` | **Action** | `Action.agent` | `0..1 : 0..*` | An agent can execute automated actions. An action may also be system-triggered without a specific agent. |
| **Conversation** | `||--o{` | **Message** | `Message.conversation` | `1 : 0..*` | A conversation contains zero or more chronological messages. Each message belongs to exactly one conversation. |
| **Conversation** | `||--o{` | **ConversationMessage** | `ConversationMessage.conversation` | `1 : 0..*` | Each stored conversation message belongs to one conversation. |
| **User** | `|o--o{` | **ConversationMessage** | `ConversationMessage.sender` | `0..1 : 0..*` | User-authored messages reference their sender; assistant/system messages may have no sender. |
| **Conversation** | `||--o{` | **Action** | `Action.conversation` | `1 : 0..*` | A conversation can trigger zero or more actions (e.g., knowledge search, ticket escalation, API calls). |
| **User** | `|o--o{` | **AiActionLog** | `AiActionLog.actor` | `0..1 : 0..*` | A user may be the actor for logged automated actions; system-generated records may have no user actor. |
| **Conversation** | `|o--o{` | **AiActionLog** | `AiActionLog.conversation` | `0..1 : 0..*` | An action log may optionally refer to its conversation context. |
| **Ticket** | `|o--o{` | **AiActionLog** | `AiActionLog.ticket` | `0..1 : 0..*` | An action log may optionally refer to a related ticket. |
| **Ticket** | `|o--o{` | **Conversation** | `Conversation.linkedTicket` | `0..1 : 0..*` | A conversation may optionally link to a ticket belonging to the same customer. |
| **Order** | `|o--o{` | **Ticket** | `Ticket.order` | `0..1 : 0..*` | A ticket may optionally reference an order. |
| **Refund** | `|o--o{` | **Ticket** | `Ticket.refund` | `0..1 : 0..*` | A ticket may optionally reference a refund. |
| **Ticket** | `||--o{` | **TicketMessage** | `TicketMessage.ticket` | `1 : 0..*` | Each ticket message belongs to one ticket; a ticket may have many messages. |

---

## 3. Entity Attributes & Constraints

### 3.1 User (`users` collection)
* **`_id`** (`ObjectId`, PK): Unique document identifier.
* **`name`** (`String`, Required): Full user name.
* **`email`** (`String`, Required, UK): Unique, lowercase, and trimmed.
* **`phone`** (`String`, Optional): Contact number.
* **`role`** (`String`, Enum): `customer` (default), `admin`.
* **`status`** (`String`, Enum): `active` (default), `inactive`.
* **`createdAt` / `updatedAt`** (`Date`): Managed by `timestamps: true`.

### 3.2 Agent (`agents` collection)
* **`_id`** (`ObjectId`, PK): Unique agent identifier.
* **`name`** (`String`, Required): Name of the AI bot or human support representative.
* **`type`** (`String`, Required, Enum): `ai` (default), `human`.
* **`model`** (`String`, Optional): Underlying LLM identifier (e.g. `gpt-4o`, `gemini-1.5-pro`).
* **`capabilities`** (`[String]`): Supported actions, tools, and domains.
* **`isActive`** (`Boolean`, Default `true`): Operational state.
* **`createdAt` / `updatedAt`** (`Date`): Managed by `timestamps: true`.

### 3.3 Conversation (`conversations` collection)
* **`_id`** (`ObjectId`, PK): Unique conversation thread identifier.
* **`customer`** (`ObjectId`, FK, Required): Refers to [User](User.js). Indexed with `updatedAt`.
* **`channel`** (`String`, Enum): `web` (default), `api`, `widget`, `email`, `voice`, `other`.
* **`status`** (`String`, Enum): `active` (default), `resolved`, `archived`, `escalated`.
* **`title`** (`String`, Optional, Max 200 characters): Brief conversation summary.
* **`assignedTo`** (`ObjectId`, FK, Optional): Refers to [User](User.js), an active admin or agent.
* **`linkedTicket`** (`ObjectId`, FK, Optional): Refers to a [Ticket](Ticket.js) belonging to the same customer.
* **`metadata`** (`Object`, Default `{}`): Additional conversation context.
* **`lastMessageAt`** (`Date`, Optional): Timestamp of the most recent stored message.
* **`messageCount`** (`Number`, Default `0`): Number of stored conversation messages.
* **`createdAt` / `updatedAt`** (`Date`): Managed by `timestamps: true`.

### 3.4 Message (`messages` collection)
* **`_id`** (`ObjectId`, PK): Unique message identifier.
* **`conversation`** (`ObjectId`, FK, Required): Refers to [Conversation](Conversation.js). Compound-indexed with `createdAt`.
* **`senderType`** (`String`, Required, Enum): `customer`, `agent`, `system`.
* **`senderId`** (`ObjectId`, Optional): Dynamic/polymorphic identifier referencing either a `User` or `Agent` depending on `senderType` (unconstrained at schema level).
* **`content`** (`String`, Required): Message body.
* **`contentType`** (`String`, Enum): `text` (default), `image`, `file`.
* **`isRead`** (`Boolean`, Default `false`): Read/unread indicator.
* **`createdAt` / `updatedAt`** (`Date`): Managed by `timestamps: true`.

### 3.5 ConversationMessage (`conversationmessages` collection)
* **`_id`** (`ObjectId`, PK): Unique message identifier.
* **`conversation`** (`ObjectId`, FK, Required): Refers to [Conversation](Conversation.js), indexed with `createdAt`.
* **`sender`** (`ObjectId`, FK, Optional): Refers to [User](User.js); may be null for generated messages.
* **`senderRole`** (`String`, Required, Enum): `customer`, `agent`, `admin`, `assistant`, `system`.
* **`role`** (`String`, Required, Enum): `user`, `assistant`, `tool`, `system`.
* **`content`** (`String`, Required, Max 10,000 characters): Trimmed message content.
* **`toolCalls` / `toolCallId`**: Optional validated tool-call data; tool-role messages require a call ID.
* **`attachments`** (`Array`): Up to 10 objects with a validated HTTP/HTTPS `url` and optional `name` and `mimeType`.
* **`isInternal`** (`Boolean`, Default `false`): Internal messages are not included in customer history.
* **`metadata`** (`Object`, Default `{}`): Additional message context.
* **`createdAt` / `updatedAt`** (`Date`): Managed by `timestamps: true`.

### 3.6 Ticket (`tickets` collection)
* **`_id`** (`ObjectId`, PK): Unique ticket identifier.
* **`ticketNumber`** (`String`, Required, Unique): Human-readable ticket number.
* **`user`** (`ObjectId`, FK, Required): Refers to [User](User.js).
* **`assignedTo`** (`ObjectId`, FK, Optional): Refers to [User](User.js), an active admin or agent handling the ticket.
* **`subject`** (`String`, Required): Ticket subject/heading.
* **`description`** (`String`, Required): Detailed description of the customer issue.
* **`category`** (`String`, Default `general`): Ticket category.
* **`priority`** (`String`, Enum): `low`, `medium` (default), `high`, `urgent`.
* **`status`** (`String`, Enum): `open` (default), `in_progress`, `pending_customer`, `resolved`, `closed`.
* **`order`** (`ObjectId`, FK, Optional): Refers to the related [Order](../src/models/Order.js).
* **`refund`** (`ObjectId`, FK, Optional): Refers to the related [Refund](../src/models/Refund.js).
* **`resolutionNotes`** (`String`, Optional): Notes recorded while resolving the ticket.
* **`createdAt` / `updatedAt`** (`Date`): Managed by `timestamps: true`.

### 3.7 TicketMessage (`ticketmessages` collection)
* **`_id`** (`ObjectId`, PK): Unique message identifier.
* **`ticket`** (`ObjectId`, FK, Required): Refers to [Ticket](Ticket.js). Indexed with `createdAt` for chronological ticket history.
* **`sender`** (`ObjectId`, FK, Required): Refers to [User](User.js). Indexed with `createdAt`.
* **`senderRole`** (`String`, Required, Enum): `customer`, `agent`, `admin`.
* **`messageType`** (`String`, Enum): `reply` (default), `internal_note`, `system`.
* **`body`** (`String`, Required, Max 10,000 characters): Trimmed message body.
* **`attachments`** (`Array`): Up to 10 objects with a validated HTTP/HTTPS `url` and optional `name` and `mimeType`.
* **`isInternal`** (`Boolean`, Default `false`): Internal messages are not included in customer history.
* **`editedAt`** (`Date`, Optional): Set when the sender edits the body.
* **`createdAt` / `updatedAt`** (`Date`): Managed by `timestamps: true`.

### 3.8 KnowledgeArticle (`knowledgearticles` collection)
* **`_id`** (`ObjectId`, PK): Unique article identifier.
* **`title`** (`String`, Required): Article headline. Indexed for full-text search.
* **`content`** (`String`, Required): Markdown or HTML article body. Indexed for full-text search.
* **`category`** (`String`, Required): High-level knowledge grouping (e.g. `billing`, `troubleshooting`).
* **`tags`** (`[String]`): Keywords for search filtering.
* **`source`** (`String`, Optional): Source documentation URL or reference identifier.
* **`status`** (`String`, Enum): `draft` (default), `published`, `archived`.
* **`createdAt` / `updatedAt`** (`Date`): Managed by `timestamps: true`.
* *Design Note:* Completely standalone entity with no direct foreign key dependencies.

### 3.9 Action (`actions` collection)
* **`_id`** (`ObjectId`, PK): Unique action execution record.
* **`conversation`** (`ObjectId`, FK, Required): Refers to [Conversation](Conversation.js).
* **`agent`** (`ObjectId`, FK, Optional): Refers to [Agent](Agent.js) that triggered the action.
* **`actionType`** (`String`, Required): Action identifier (e.g., `refund_order`, `reset_password`, `search_kb`).
* **`input`** (`Mixed`, Optional): JSON input parameters for the executed tool.
* **`output`** (`Mixed`, Optional): JSON output payload or result returned by the tool.
* **`status`** (`String`, Enum): `pending` (default), `success`, `failed`.
* **`executedAt`** (`Date`, Optional): Execution completion timestamp.
* **`createdAt` / `updatedAt`** (`Date`): Managed by `timestamps: true`.

### 3.10 AiActionLog (`aiactionlogs` collection)
* **`_id`** (`ObjectId`, PK): Unique action-log identifier.
* **`actor`** (`ObjectId`, FK, Optional): Refers to [User](User.js); may be null for non-user actors.
* **`actorRole`** (`String`, Required, Enum): `customer`, `agent`, `admin`, `assistant`, `system`.
* **`actionName`** (`String`, Required, Max 120 characters): Trimmed action identifier.
* **`category`** (`String`, Enum): `order`, `refund`, `ticket`, `conversation`, `knowledge`, `auth`, `system`, `other`.
* **`targetType` / `targetId`**: Optional target descriptor and ObjectId.
* **`conversation` / `ticket`** (`ObjectId`, FK, Optional): Optional conversation and ticket context.
* **`status`** (`String`, Enum): `pending` (default), `succeeded`, `failed`, `denied`, `rolled_back`.
* **`riskLevel`** (`String`, Enum): `low` (default), `medium`, `high`.
* **`inputSummary` / `outputSummary` / `metadata`** (`Object`, Default `{}`): Bounded structured summaries; `passwordHash` keys are rejected.
* **`errorCode` / `errorMessage`**: Optional trimmed error details, limited to 80 and 1,000 characters respectively.
* **`durationMs`** (`Number`, Minimum `0`, Default `0`): Action duration.
* **`idempotencyKey`** (`String`, Optional, Max 200 characters): Optional request deduplication key.
* **Indexes**: actor + creation time; category + status + creation time; conversation + creation time.
* **`createdAt` / `updatedAt`** (`Date`): Managed by `timestamps: true`.

### 3.11 Secure Action Registry
* **Module**: [`src/actions/index.js`](../src/actions/index.js); internal CommonJS functions, not an HTTP collection.
* **`getOrderAction(ctx, input)`**: Reads an order after validating the actor and enforcing customer ownership; logs succeeded, denied, or failed outcomes.
* **`createRefundAction(ctx, input)`**: Applies the shared refund amount rounding, order-state, and cumulative-cap rules; creates a pending `Refund` and logs the result. A matching `idempotencyKey` replays a prior result, while different input for the same key is rejected. Simultaneous requests are not serialized.
* **`createTicketAction(ctx, input)`**: Creates a ticket for the authenticated actor or linked resource owner; checks linked order/conversation ownership and links the new ticket to its conversation.
* **Audit records**: All three actions create `AiActionLog` entries with allowlisted bounded summaries, action status, and result/error data. Result payloads omit credentials and password hashes.
* **Result contract**: `{ ok, code, actionName, data, actionLogId, error }`.

---

## Render Deployment

Deployment infrastructure is defined in the repository-root [`render.yaml`](../render.yaml);
the Node.js runtime is pinned in [`.node-version`](../.node-version). The Blueprint
uses `npm ci`, `npm start`, and `/api/v1/health`. Configure `MONGODB_URI`,
`JWT_SECRET`, and the explicit comma-separated `CORS_ORIGINS` in Render's environment
settings; do not commit these values. Use the intended deployment database, and keep
automated test suites restricted to `ai-customer-support-test`.

After deployment, verify the root and health endpoints at the Render service URL:

```bash
curl https://<service-name>.onrender.com/
curl https://<service-name>.onrender.com/api/v1/health
```

The health endpoint confirms HTTP process liveness; it is not a database query.
Render supplies the listening `PORT`, and the server only begins listening after
its initial MongoDB connection succeeds.

## 4. Key Architectural Considerations

1. **Standalone Knowledge Base:** `KnowledgeArticle` maintains zero foreign key references to other operational entities (`User`, `Conversation`), allowing it to serve as a fast, decoupled semantic retrieval and RAG knowledge store.
2. **Polymorphic Sender Handling in Messages:** `Message.senderId` is intentionally decoupled from a single static Mongoose `ref` because a message sender can be a customer (`User`), an AI/Human representative (`Agent`), or an automated system. The discriminator is `senderType`.
3. **Ticket Associations:** Tickets may optionally reference the related `Order` and `Refund`; customer ownership and staff assignment both reference `User`.
4. **Dashboard Summary:** `GET /api/v1/dashboard/summary` is a read-only, admin/agent-only aggregation over orders, refunds, tickets, conversations, and AI action logs. It does not create a separate collection; `days` and recent activity `limit` are validated and bounded by the controller.
5. **List Query Safety:** The order, refund, ticket, conversation, and AI action log list APIs share bounded pagination and allowlisted sorting. Search text is escaped, optional `from`/`to` dates are validated as a paired range, and customer ownership predicates are retained alongside every search/filter.
6. **Validation and Error Handling:** Route payloads reject unsupported fields and nested MongoDB operator/dotted keys. Invalid ObjectIds, Mongoose validation errors, and malformed JSON return HTTP 400; duplicate-key conflicts return 409. Unknown routes return a safe 404, while authentication and authorization retain 401/403. Error envelopes omit stack traces, database details, and credential fields.
7. **Environment and HTTP Hardening:** Startup validates environment values without logging secrets. CORS uses explicit origins (development defaults to localhost), `/api/v1` has a general per-IP limiter, and auth/AI action creation have stricter configurable limits. Rate-limit responses use HTTP 429 and the standard safe JSON error envelope. JSON and URL-encoded bodies share a 100 KB limit and baseline security headers are set for every response.
