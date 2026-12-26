import { and, eq, gt, inArray, isNull, lt } from 'drizzle-orm';
import { db } from '../db/index.js';
import { dispatchOffers, orders, restaurants, riders } from '../db/schema.js';
import { createRedisSubscriber, redis, REDIS_KEYS } from '../redis/index.js';

const OFFER_TTL_MS = 30_000;
const SEARCH_RADIUS_KM = 15;
const PROCESSING_QUEUE = `${REDIS_KEYS.dispatchQueue}:processing`;

let running = false;
let workerRedis = null;
let sweepTimer = null;

export async function processDispatchJob(orderId) {
  const [order] = await db.select().from(orders).where(eq(orders.id, orderId)).limit(1);
  if (!order || order.status !== 'READY' || order.riderId) {
    return;
  }

  // Idempotency: if a valid PENDING offer already exists, do not create another
  const existingPending = await db
    .select()
    .from(dispatchOffers)
    .where(
      and(
        eq(dispatchOffers.orderId, orderId),
        eq(dispatchOffers.status, 'PENDING'),
        gt(dispatchOffers.expiresAt, new Date())
      )
    )
    .limit(1);

  if (existingPending.length > 0) {
    return;
  }

  const [restaurant] = await db
    .select()
    .from(restaurants)
    .where(eq(restaurants.id, order.restaurantId))
    .limit(1);

  if (!restaurant) return;

  const priorOffers = await db
    .select({ riderId: dispatchOffers.riderId })
    .from(dispatchOffers)
    .where(
      and(
        eq(dispatchOffers.orderId, orderId),
        gt(dispatchOffers.expiresAt, new Date(Date.now() - 90_000))
      )
    );
  const excludedIds = new Set(priorOffers.map((o) => o.riderId));

  const nearby = await redis.georadius(
    REDIS_KEYS.riderGeo,
    restaurant.lng,
    restaurant.lat,
    SEARCH_RADIUS_KM,
    'km',
    'ASC'
  );

  const candidateIds = nearby.filter((id) => !excludedIds.has(id));
  if (candidateIds.length === 0) {
    return;
  }

  // Filter out stale riders whose 60s Redis ping key has expired
  const pingChecks = await Promise.all(
    candidateIds.map((id) => redis.exists(REDIS_KEYS.riderLastPing(id)))
  );
  const freshCandidateIds = candidateIds.filter((_, idx) => pingChecks[idx] === 1);

  if (freshCandidateIds.length === 0) {
    return;
  }

  const availableRiders = await db
    .select()
    .from(riders)
    .where(
      and(
        inArray(riders.id, freshCandidateIds),
        eq(riders.isOnline, true),
        lt(riders.activeOrdersCount, riders.capacity)
      )
    );

  const byId = new Map(availableRiders.map((r) => [r.id, r]));

  // Count active PENDING offers per candidate rider so one rider doesn't hoard offers
  const pendingRows = await db
    .select({ riderId: dispatchOffers.riderId })
    .from(dispatchOffers)
    .where(
      and(
        inArray(dispatchOffers.riderId, freshCandidateIds),
        eq(dispatchOffers.status, 'PENDING'),
        gt(dispatchOffers.expiresAt, new Date())
      )
    );
  const pendingCounts = new Map();
  for (const row of pendingRows) {
    pendingCounts.set(row.riderId, (pendingCounts.get(row.riderId) || 0) + 1);
  }

  const chosen = freshCandidateIds
    .map((id) => byId.get(id))
    .find((r) => r && r.activeOrdersCount + (pendingCounts.get(r.id) || 0) < r.capacity);

  if (!chosen) {
    return;
  }

  const expiresAt = new Date(Date.now() + OFFER_TTL_MS);
  await db.insert(dispatchOffers).values({
    orderId,
    riderId: chosen.id,
    status: 'PENDING',
    expiresAt,
  });
}

async function sweepExpiredOffersAndOfflineRiders() {
  const now = new Date();

  const expired = await db
    .update(dispatchOffers)
    .set({ status: 'EXPIRED' })
    .where(and(eq(dispatchOffers.status, 'PENDING'), lt(dispatchOffers.expiresAt, now)))
    .returning();

  const orderIdsToRetry = [...new Set(expired.map((e) => e.orderId))];
  for (const orderId of orderIdsToRetry) {
    await redis.rpush(REDIS_KEYS.dispatchQueue, JSON.stringify({ orderId }));
  }

  const cutoff = new Date(Date.now() - 60_000);
  await db
    .update(riders)
    .set({ isOnline: false })
    .where(and(eq(riders.isOnline, true), lt(riders.lastPingAt, cutoff)));

  // Re-queue any unassigned READY orders that have no active PENDING offer
  const unassignedReady = await db
    .select({ id: orders.id })
    .from(orders)
    .where(and(eq(orders.status, 'READY'), isNull(orders.riderId)));

  for (const o of unassignedReady) {
    const activeOffer = await db
      .select({ id: dispatchOffers.id })
      .from(dispatchOffers)
      .where(
        and(
          eq(dispatchOffers.orderId, o.id),
          eq(dispatchOffers.status, 'PENDING'),
          gt(dispatchOffers.expiresAt, now)
        )
      )
      .limit(1);
    if (activeOffer.length === 0) {
      await redis.rpush(REDIS_KEYS.dispatchQueue, JSON.stringify({ orderId: o.id }));
    }
  }
}

async function recoverInFlightJobs() {
  // Re-queue any jobs left in processing list from a previous crash
  while (true) {
    const item = await redis.rpoplpush(PROCESSING_QUEUE, REDIS_KEYS.dispatchQueue);
    if (!item) break;
  }
}

export function startDispatchWorker() {
  if (running) return;
  running = true;
  workerRedis = createRedisSubscriber();

  recoverInFlightJobs().catch((err) => console.error('Recovery error:', err.message));

  const loop = async () => {
    while (running) {
      try {
        const raw = await workerRedis.blmove(
          REDIS_KEYS.dispatchQueue,
          PROCESSING_QUEUE,
          'LEFT',
          'RIGHT',
          2
        );
        if (raw) {
          const { orderId } = JSON.parse(raw);
          await processDispatchJob(orderId);
          await redis.lrem(PROCESSING_QUEUE, 1, raw);
        }
      } catch (err) {
        if (running) {
          console.error('Dispatch worker error:', err.message);
        }
      }
    }
  };

  loop();
  sweepTimer = setInterval(() => {
    sweepExpiredOffersAndOfflineRiders().catch((err) =>
      console.error('Sweep error:', err.message)
    );
  }, 5000);
}

export async function stopDispatchWorker() {
  running = false;
  if (sweepTimer) clearInterval(sweepTimer);
  if (workerRedis) {
    await workerRedis.quit();
    workerRedis = null;
  }
}
