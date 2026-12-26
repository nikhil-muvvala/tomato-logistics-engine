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
Register or login via `/api/auth/register` and `/api/auth/login` (or seed actors via `POST /api/eval/actors` when `ENABLE_EVAL_HOOKS=true`):
```bash
# Register a customer
curl -X POST https://tomato-logistics-engine-production.up.railway.app/api/auth/register \
  -H "Content-Type: application/json" \
  -d '{"email":"customer@tomato.test","password":"password123","name":"Test Customer","role":"customer"}'

# Login
curl -X POST https://tomato-logistics-engine-production.up.railway.app/api/auth/login \
  -H "Content-Type: application/json" \
  -d '{"email":"customer@tomato.test","password":"password123"}'
```

## Feature Status
- **M1 Auth & Roles**: Complete (JWT, Zod validation, consistent JSON errors, rate limiting, OpenAPI `/docs`)
- **M2 Order State Machine & Idempotency**: Complete (`PLACED → ACCEPTED → READY → PICKED_UP → DELIVERED`, `CANCELLED`, `Idempotency-Key`)
- **M3 Rider Locations**: Complete (Redis GEO + 60s offline detection)
- **M4 Async Dispatch**: Complete (`BLMOVE` queue, 30s offer timeout, stuck-order sweep, atomic capacity & zero double-assignment)
- **M5 Live Tracking & ETA**: Complete (SSE `/api/orders/:id/track` via Redis Pub/Sub; Haversine ETA from rider to customer)
- **M6 Payment Webhook**: Complete (HMAC-SHA256 `X-Signature`, amount check, idempotent `payment_events`)
- **M7 AI Support**: Partial (`POST /api/support/ask` grounded in PostgreSQL + delay classification + Gemini/deterministic fallback; no LLM tool-calling loop)

## AI Usage Log
- Used AI assistance (Antigravity) for scaffolding Express routes, Drizzle schema, Redis dispatch worker, Vitest unit/integration tests, and Railway deployment configuration. Unit/integration tests (`npm test`) and local simulator (`npm run simulate`) were run locally; `/health`, `/docs`, and core API endpoints were smoke-tested against the live Railway deployment.
