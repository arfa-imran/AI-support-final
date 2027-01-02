# AI Customer Support and Action Agent - Backend

This repository contains the Express.js backend for the **AI Customer Support and Action Agent**. It provides a scalable, modular foundation for handling customer support inquiries, executing AI-driven automated actions, and exposing RESTful API endpoints.

---

## 📁 Project Architecture & Folder Structure

```text
AI-Customer-Support-Agent/
├── src/
│   ├── config/             # Configuration & environment variable loaders
│   │   └── env.js          # Centralized environment variable loader
│   ├── controllers/        # Request controllers handling business logic
│   │   └── health.controller.js # Health-check controller
│   ├── middlewares/        # Custom Express middlewares
│   │   ├── errorHandler.js # Centralized error handler
│   │   ├── notFoundHandler.js # 404 Route Not Found handler
│   │   ├── requestValidation.js # Request body/query shape guards
│   │   ├── rateLimit.js   # Bounded in-memory API rate limiters
│   │   └── securityHeaders.js # HTTP security headers
│   ├── routes/             # Express API route declarations
│   │   ├── health.routes.js # Route for health status checks
│   │   └── index.js        # Root API router aggregator (v1)
│   ├── app.js              # Express application setup & middleware configuration
│   └── server.js           # Server entry point & graceful shutdown lifecycle
├── .env                    # Local environment variables (not committed)
├── .env.example            # Template for environment configuration
├── .gitignore              # Files and directories ignored by Git
├── package.json            # Node.js project manifest & scripts
└── README.md               # Project documentation
```

---

## 🚀 Getting Started

### Prerequisites

- **Node.js** (pinned to v22.22.0 by `.node-version`; Mongoose 9 requires v20.19.0 or higher)
- **npm** (v9.x or higher)

### Installation

1. Clone or open the repository.
2. Install dependencies:
   ```bash
   npm install
   ```

3. Ensure environment variables are configured in `.env`:
   ```env
   PORT=5000
   NODE_ENV=development
   MONGODB_URI=mongodb+srv://<user>:<password>@<cluster>/<database>
   JWT_SECRET=GENERATE_A_UNIQUE_RANDOM_SECRET_32_CHARS_MINIMUM
   JWT_EXPIRES_IN=7d
   CORS_ORIGINS=http://localhost:3000,http://localhost:5173
   ```
   Do not commit `.env`. In development and production, the server requires a valid
   MongoDB URI and explicitly configured JWT secret; production requires a secret of
   at least 32 characters and an explicit CORS origin allowlist. Defaults are limited
   to local development CORS origins and port 5000.

### Security Configuration

| Variable | Default | Contract |
| --- | --- | --- |
| `PORT` | `5000` | Integer from 1 to 65535 |
| `NODE_ENV` | `development` | `development`, `test`, or `production` |
| `MONGODB_URI` | none | `mongodb://` or `mongodb+srv://`; required outside test mode |
| `JWT_SECRET` | none | Required outside test mode; production requires at least 32 characters |
| `JWT_EXPIRES_IN` | `7d` | Integer duration, optionally suffixed by `s`, `m`, `h`, `d`, `w`, or `y` |
| `CORS_ORIGINS` | Localhost ports 3000 and 5173 in development | Comma-separated explicit HTTP/HTTPS origins; production must set this |
| `RATE_LIMIT_WINDOW_MS` | `900000` | Shared window length in milliseconds |
| `API_RATE_LIMIT_MAX` | `100` | Requests per client IP per window across `/api/v1` |
| `AUTH_RATE_LIMIT_MAX` | `10` | Requests per client IP per window for register/login |
| `AI_ACTION_RATE_LIMIT_MAX` | `30` | Requests per client IP per window for AI action-log creation |

Origins not in the CORS allowlist receive a safe `403` JSON response; requests without
an `Origin` header are allowed for server-to-server clients. Rate-limit responses use
the standard `{ "status": "fail", "message": "Too many requests. Please try again later." }`
envelope, include `Retry-After`, and return `429`. These limits are in-memory and
per-process; multi-instance deployments need a shared rate-limit store for a global
quota. JSON and URL-encoded bodies are both limited to 100 KB. The app also disables
the Express signature header and sets baseline content-type, framing, referrer, and
cross-domain policy headers.

Automated integration tests must explicitly connect with `dbName:
'ai-customer-support-test'` and verify the connected database name before creating
fixtures. They must never target `ai-customer-support`.

## ☁️ Deploying on Render

The root [`render.yaml`](./render.yaml) is a Render Blueprint for a Node web service.
It pins Node.js through [`.node-version`](./.node-version), installs from the lockfile
with `npm ci`, starts with the existing `npm start` script, and uses
`/api/v1/health` for Render's HTTP health check. `package.json` does not declare an
`engines` range; the root version file provides the Render runtime pin without
changing the package manifest.

1. Push this repository to a Git provider and create a Render Blueprint from it.
2. When prompted, provide `MONGODB_URI`, `JWT_SECRET`, and `CORS_ORIGINS`. These
   Blueprint variables use `sync: false`, so enter them in Render's environment
   settings; never commit them. Use the intended deployment database URI, not the
   automated-test database.
3. Set `CORS_ORIGINS` to exact frontend origins including `https://`, separated by
   commas and without paths or wildcards. Add each required local or deployed origin
   explicitly.
4. Ensure the configured MongoDB Atlas network access permits connections from the
   deployed service, following Atlas's restricted network-access guidance.
5. Deploy and check the service's public URL:

   ```bash
   curl https://<service-name>.onrender.com/
   curl https://<service-name>.onrender.com/api/v1/health
   ```

   The root response should advertise `/api/v1/health`; the health response should
   return HTTP 200 and `status: "success"`. The health handler reports process
   liveness, not a live database probe. The server connects to MongoDB before it
   begins listening, so startup fails if the initial database connection cannot be
   established.

Render supplies `PORT` at runtime; do not set a fixed production port. Configure
`NODE_ENV=production`; the Blueprint supplies the documented rate-limit defaults.
The limits use in-memory per-process storage. Do not run live database tests against
a deployed service; automated suites remain isolated to `ai-customer-support-test`.

---

## ⚙️ Available Scripts

In the project root, you can run:

- **`npm run dev`**: Starts the server in development mode with **Nodemon**, automatically restarting whenever file changes are detected.
- **`npm start`**: Starts the server in production mode using native `node`.

---

## 📡 API Endpoints

For the complete route catalog, request/response contracts, filters, access rules,
and curl examples, see the [API reference](./docs/api.md).
For collection schemas, indexes, ownership relationships, and the ER diagram, see
the [database reference](./docs/database.md).

### 1. Root / Welcome
- **Method:** `GET`
- **URL:** `http://localhost:5000/`
- **Response:**
  ```json
  {
    "status": "success",
    "message": "Welcome to the AI Customer Support and Action Agent API",
    "endpoints": {
      "health": "/api/v1/health"
    }
  }
  ```

### 2. Health Check
- **Method:** `GET`
- **URL:** `http://localhost:5000/api/v1/health`
- **Response:**
  ```json
  {
    "status": "success",
    "message": "AI Customer Support Agent Backend is operational",
    "timestamp": "2026-11-17T20:45:00.000Z",
    "uptime": "12.34s",
    "environment": "development"
  }
  ```

### 3. Tickets (Bearer authentication required)

| Method | URL | Access |
| --- | --- | --- |
| `POST` | `/api/v1/tickets` | Authenticated user; customers can attach only their own orders/refunds |
| `GET` | `/api/v1/tickets` | Customers see their own tickets; admin/agent can view all with filters and pagination |
| `GET` | `/api/v1/tickets/:id` | Ticket owner or staff |
| `PATCH` | `/api/v1/tickets/:id` | Owner can edit limited fields while open; admin/agent can update ticket fields and status |
| `PATCH` | `/api/v1/tickets/:id/assign` | Admin/agent; assignee must be an active admin or agent |
| `POST` | `/api/v1/tickets/:id/messages` | Ticket owner can reply; admin/agent can also create internal notes |
| `GET` | `/api/v1/tickets/:id/messages` | Owner sees public messages; admin/agent can see internal notes; supports pagination |
| `GET` | `/api/v1/tickets/:id/messages/:messageId` | Ticket owner or staff; internal notes are hidden from customers |
| `PATCH` | `/api/v1/tickets/:id/messages/:messageId` | Sender can edit their own message body |
| `DELETE` | `/api/v1/tickets/:id/messages/:messageId` | Admin/agent only |

### 4. Conversations (Bearer authentication required)

| Method | URL | Access |
| --- | --- | --- |
| `POST` | `/api/v1/conversations` | Customer creates for self; staff supplies a customer ID |
| `GET` | `/api/v1/conversations` | Customers see their own; staff can filter by customer, status, and assignee |
| `GET` | `/api/v1/conversations/:id` | Owner or staff |
| `PATCH` | `/api/v1/conversations/:id` | Owner may update title; staff may update status, assignment, and linked ticket |
| `PATCH` | `/api/v1/conversations/:id/archive` | Admin/agent only; archives without deleting conversation history |
| `POST` | `/api/v1/conversations/:id/messages` | Owner or staff; customers cannot set internal or assistant/system/tool roles |
| `GET` | `/api/v1/conversations/:id/messages` | Owner sees public messages; staff can see internal messages; chronological pagination |

### 5. AI Action Logs (Bearer authentication required)

| Method | URL | Access |
| --- | --- | --- |
| `POST` | `/api/v1/ai-actions` | Authenticated actor is derived from the session; new logs begin as pending |
| `GET` | `/api/v1/ai-actions` | Customers see their own logs; admin/agent can filter by actor, category, status, risk, conversation, or ticket |
| `GET` | `/api/v1/ai-actions/:id` | Owner customer or staff |
| `PATCH` | `/api/v1/ai-actions/:id` | Admin/agent only; validates status transitions and result/error fields |

### 6. Secure Action Functions (Internal)

The CommonJS action registry in `src/actions/index.js` is intended for authenticated
application code and future AI orchestration; it does not add public HTTP routes.
Pass the authenticated actor context as the first argument:

```js
const {
  getOrderAction,
  createRefundAction,
  createTicketAction,
} = require('./src/actions');

const result = await getOrderAction(req.user, { orderId });
```

Each function returns `{ ok, code, actionName, data, actionLogId, error }` and records
its outcome in `AiActionLog`. Customers can access only their own orders and linked
resources; agent/admin contexts may access orders across customers. Refund actions
reuse the refund API's amount rounding, order-state, and cumulative-cap policy.
Refund `idempotencyKey` replays a previously completed matching action and rejects
key reuse with different input; it does not serialize simultaneous requests.
Returned data and audit summaries are allowlisted and omit user credentials.

| Function | Purpose |
| --- | --- |
| `getOrderAction(ctx, { orderId })` | Retrieve a safe order summary with ownership enforcement |
| `createRefundAction(ctx, { orderId, amount, reason, idempotencyKey? })` | Submit a policy-checked refund request |
| `createTicketAction(ctx, { subject, description, priority?, category?, conversationId?, orderId? })` | Create a ticket for the authenticated actor or linked resource owner |

### 7. Dashboard Summary (Bearer authentication required)

| Method | URL | Access |
| --- | --- | --- |
| `GET` | `/api/v1/dashboard/summary` | Admin/agent only; read-only aggregate metrics |

Optional query parameters: `days` (1–90, default 30) and `limit` (1–20, default 10)
for the recent AI action activity list. The response summarizes orders and non-cancelled
order totals by currency, refunds and pending amounts by currency, active/high-priority
tickets, conversations, and AI action status/risk counts. Recent activity includes only
allowlisted log fields and never returns log input/output summaries.

### List Query Contract

The order, refund, ticket, conversation, and AI action log list endpoints accept
`page` (default 1, maximum 10,000), `limit` (default 10, maximum 100), and an
allowlisted `sort` field. A leading `-` sorts descending; default order is newest
first (conversations use `updatedAt`). All return `results` and `pagination` metadata,
including total pages and whether previous/next pages exist.

All five lists accept a literal, case-insensitive `search` (maximum 100 characters)
and an optional paired `from`/`to` ISO-8601 date range, limited to 366 days. Search
text is escaped before regex matching. Invalid dates, unsupported query parameters,
operator-shaped values, and out-of-range pagination return 400.
Allowed sort fields are orders (`createdAt`, `updatedAt`, `totalAmount`, `status`),
refunds (`createdAt`, `updatedAt`, `amount`, `status`), tickets (`createdAt`,
`updatedAt`, `ticketNumber`, `status`, `priority`), conversations (`createdAt`,
`updatedAt`, `lastMessageAt`, `status`, `title`), and action logs (`createdAt`,
`updatedAt`, `actionName`, `category`, `status`, `riskLevel`, `durationMs`).

| List | Supported filters |
| --- | --- |
| Orders | `status`, `currency`, `minTotal`, `maxTotal` |
| Refunds | `status`, `orderId`, `currency`, `minAmount`, `maxAmount` |
| Tickets | `status`, `priority`, `assignedTo` (`unassigned` or user ID), `category` |
| Conversations | `customer`, `status`, `assignedTo` (`unassigned` or user ID), `channel` |
| AI action logs | `actor`, `category`, `status`, `riskLevel`, `conversation`, `ticket` |

Customers remain scoped to their own orders, refunds, tickets, conversations, and
action logs; search and filters are combined with that ownership constraint.

### Validation and Error Responses

Write endpoints accept only their documented fields; malformed payload shapes,
unsupported fields, and nested MongoDB operator/dotted keys are rejected with HTTP
`400`. List and summary endpoints validate query names and values before querying.
Invalid ObjectIds and Mongoose validation/cast errors return `400`; duplicate-key
conflicts return `409`; malformed JSON returns `400`; and unknown routes return a
safe `404` envelope. Authentication and authorization retain their `401`/`403`
responses. Error responses use `{ "status": "fail", "message": "..." }` (or
`status: "error"` for unexpected server errors) and do not include stack traces,
database details, or credential fields.

---

## 🛡️ Middlewares Configured

1. **CORS (`cors`)**: Allows only the configured origin allowlist; disallowed origins receive 403.
2. **Security Headers**: Sets baseline browser security headers and disables the Express signature header.
3. **API Rate Limiting**: Applies general, auth, and AI action creation limits with safe 429 responses.
4. **JSON Parser (`express.json`)**: Parses request bodies up to 100 KB.
5. **URL-Encoded Parser (`express.urlencoded`)**: Parses URL-encoded bodies with the same 100 KB limit.
6. **404 Not Found Handler**: Catches invalid API routes and returns a safe JSON error.
7. **Global Error Handler**: Maps validation, cast, duplicate-key, and parser errors to safe HTTP responses without stacks or database details.

 [API Documentation](docs/api.md)
  [Database Documentation & ER Diagram](docs/database.md)
---

## 🗺️ Roadmap (Upcoming Modules)

- [ ] **Database Integration**: MongoDB connection via Mongoose schemas.
- [ ] **Authentication & Security**: JWT-based authentication and role-based access control (RBAC).
- [ ] **AI Support Agent Core**: LLM integration for conversational customer support and intent classification.
- [ ] **Action Execution Engine**: Tool and API calling pipeline for automated ticket resolution and customer actions.

## Parcel tracking in chat

1. Create a free API account at https://api.17track.net and copy the Security Key.
2. Add `TRACK17_API_KEY=your_key` to `backend/.env` (and to Render environment variables).
3. Restart the backend. In the customer chat, send e.g. `TCS 123456789012` or paste a courier tracking link.

Test without a database or key: `node --test tests/tracking.test.js`.
`GET /api/v1/tracking/carriers` (login required) lists all stores and courier companies.
