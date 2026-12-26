# Tomato Live — Order Dispatch & Live Tracking Backend

Backend service for **Tomato Live**, built with **Node.js**, **Express**, **PostgreSQL (Drizzle ORM)**, and **Redis**.

- **Live API**: https://tomato-logistics-engine-production.up.railway.app
- **OpenAPI Docs**: https://tomato-logistics-engine-production.up.railway.app/docs

## Features Implemented
- **M1 Auth & Roles**: JWT authentication (`customer`, `restaurant`, `rider`, `admin`), Zod request validation, consistent error format, rate limiting, and OpenAPI docs at `/docs`.
- **M2 Order State Machine & Idempotency**: `PLACED → ACCEPTED → READY → PICKED_UP → DELIVERED` (plus `CANCELLED`), `Idempotency-Key` header enforcement on `POST /api/orders`.
- **M3 Rider Locations**: High-frequency GPS pings (`POST /api/riders/:id/location`) stored in Redis GEO (`riders:geo`) with 60-second offline detection.
- **M4 Async Dispatch Worker**: Queue-driven (`BLPOP` on `dispatch:queue`) nearest-rider matching, 30-second offer timeout & retry, and atomic PostgreSQL transactions preventing double assignment or capacity overflow.
- **M5 Live Tracking & ETA**: Server-Sent Events (`GET /api/orders/:id/track`) streaming real-time status, rider coordinates, and Haversine ETA updates via Redis Pub/Sub.
- **M6 Payment Webhook**: `POST /api/payments/webhook` with HMAC-SHA256 `X-Signature` verification, 5-minute replay protection, and idempotent event processing.
- **M7 AI Support**: `POST /api/support/ask` grounded in real order data with delay reason classification (`PAYMENT_PENDING`, `KITCHEN_PREP_DELAY`, `DISPATCH_WAIT`, `TRANSIT_DELAY`, `ON_TIME`).
- **Eval Hooks & Simulator**: `POST /api/eval/actors` (gated by `ENABLE_EVAL_HOOKS=true`) and `npm run simulate` (200 orders, 100 moving riders).

## Setup

1. **Start PostgreSQL and Redis**:
   ```bash
   docker compose up -d
   ```

2. **Configure environment**:
   ```bash
   cp .env.example .env
   ```

3. **Install dependencies & push schema**:
   ```bash
   npm install
   npm run db:push
   ```

4. **Run the server**:
   ```bash
   npm run dev
   ```
   OpenAPI docs are available at `http://localhost:3000/docs`.

5. **Run tests & simulator**:
   ```bash
   npm test
   npm run simulate
   ```

## Test Logins
Register or login via `/api/auth/register` and `/api/auth/login` (or seed all roles at once via `POST /api/eval/actors` when `ENABLE_EVAL_HOOKS=true`):
```bash
# Register a customer
curl -X POST https://tomato-logistics-engine-production.up.railway.app/api/auth/register \
  -H "Content-Type: application/json" \
  -d '{"email":"customer@tomato.test","password":"password123","name":"Test Customer","role":"customer"}'

# Register a restaurant
curl -X POST https://tomato-logistics-engine-production.up.railway.app/api/auth/register \
  -H "Content-Type: application/json" \
  -d '{"email":"restaurant@tomato.test","password":"password123","name":"Test Kitchen","role":"restaurant","lat":12.9716,"lng":77.5946}'

# Register a rider
curl -X POST https://tomato-logistics-engine-production.up.railway.app/api/auth/register \
  -H "Content-Type: application/json" \
  -d '{"email":"rider@tomato.test","password":"password123","name":"Test Rider","role":"rider","capacity":2}'

# Login (works for any registered user, including seeded admin)
curl -X POST https://tomato-logistics-engine-production.up.railway.app/api/auth/login \
  -H "Content-Type: application/json" \
  -d '{"email":"customer@tomato.test","password":"password123"}'
```
> **Note**: Public `admin` self-registration is intentionally disabled for security. Seed an admin account directly in PostgreSQL (`users` table with `role = 'admin'`).

## Feature Status
- **M1 Auth & Roles**: Complete (JWT, Zod validation, consistent JSON errors, ownership checks, rate limiting, OpenAPI `/docs` with request schemas)
- **M2 Order State Machine & Idempotency**: Complete (`PLACED → ACCEPTED → READY → PICKED_UP → DELIVERED`, `CANCELLED` role rules, parallel-safe `Idempotency-Key`)
- **M3 Rider Locations**: Complete (Redis GEO + 60s offline detection)
- **M4 Async Dispatch**: Complete (`BLMOVE` queue, pending-offer capacity accounting, 30s offer timeout, 90s re-offer window, stuck-order sweep, atomic capacity & zero double-assignment)
- **M5 Live Tracking & ETA**: Complete (SSE `/api/orders/:id/track` via Redis Pub/Sub; multi-leg Haversine ETA including prep time and rider → restaurant → customer legs)
- **M6 Payment Webhook**: Complete (HMAC-SHA256 `X-Signature`, amount check, parallel-safe idempotent `payment_events`)
- **M7 AI Support**: Complete (`POST /api/support/ask` with Gemini `functionDeclarations` tool calls `get_order_status` and `classify_delay_reason`, grounded PostgreSQL execution, and deterministic question-aware fallback)

## AI Usage Log
- Used AI assistance (Antigravity) for scaffolding Express routes, Drizzle schema, Redis dispatch worker, multi-leg ETA, Gemini tool calls, Vitest unit/integration/concurrency tests, and Railway deployment configuration. Unit/integration/concurrency tests (`npm test`) and local simulator (`npm run simulate`) were run locally; `/health`, `/docs`, and core API endpoints were smoke-tested against the live Railway deployment.
