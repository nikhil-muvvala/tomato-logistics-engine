# Architecture — Tomato Live

## System Overview

```mermaid
flowchart LR
  C[Customer / Restaurant / Rider] --> API[Express API]
  API --> PG[(PostgreSQL + Drizzle ORM)]
  API --> R[(Redis: GEO, Queue, Pub/Sub)]
  R -->|BLPOP dispatch:queue| W[Async Dispatch Worker]
  W --> PG
  R -->|Pub/Sub order:track:id| SSE[SSE Tracking Gateway]
  SSE --> C
```

## Key Design Decisions & Trade-offs

1. **Concurrency-Safe Dispatch (Zero Double Assignment)**
   - When an order transitions to `READY`, the API pushes `{ orderId }` onto Redis `dispatch:queue` and returns immediately.
   - The background worker pops from `dispatch:queue`, queries Redis GEO (`GEORADIUS`) for the nearest online riders, and creates a `PENDING` `dispatch_offers` row with a 30s `expiresAt`.
   - When a rider calls `POST /api/riders/:id/offers/:offerId/accept`, PostgreSQL executes an atomic transaction:
     - Updates `riders.active_orders_count = active_orders_count + 1` **only if** `active_orders_count < capacity`.
     - Updates `orders.rider_id = riderId` **only if** `rider_id IS NULL`.
     - Marks the offer `ACCEPTED` and expires competing `PENDING` offers for that order.
   - If a rider accepts after the 30s timeout, the transaction rejects with `409 OFFER_EXPIRED`.

2. **High-Frequency Location Writes**
   - Rider GPS pings (`POST /api/riders/:id/location`) write to Redis GEO (`GEOADD`) and a 60s TTL key (`SETEX`), keeping spatial queries O(log N) and avoiding heavy geospatial table scans on PostgreSQL.
   - A periodic 5s sweep marks riders with `lastPingAt < now - 60s` as offline.

3. **Real-Time Tracking (SSE + Redis Pub/Sub)**
   - `GET /api/orders/:id/track` sends an initial snapshot and subscribes to `order:track:<orderId>` on Redis Pub/Sub, streaming status changes, rider coordinates, and updated Haversine ETA.

## Data Model (PostgreSQL + Drizzle ORM)
- `users`: `id`, `email`, `passwordHash`, `role` (`customer | restaurant | rider | admin`), `name`
- `restaurants`: `id`, `ownerId → users.id`, `name`, `lat`, `lng`
- `riders`: `id`, `userId → users.id`, `capacity`, `activeOrdersCount`, `isOnline`, `lastPingAt`, `lat`, `lng`
- `orders`: `id`, `customerId → users.id`, `restaurantId → restaurants.id`, `riderId → riders.id`, `status`, `total`, `items`, `deliveryLat`, `deliveryLng`, `idempotencyKey`, `paymentStatus`, `delayReason`
- `dispatch_offers`: `id`, `orderId → orders.id`, `riderId → riders.id`, `status`, `expiresAt`
- `payment_events`: `id` (webhook event ID), `orderId → orders.id`, `type`, `amount`
