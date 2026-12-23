import { and, eq, inArray, isNull, lt, notInArray } from 'drizzle-orm';
import { db } from '../db/index.js';
import { dispatchOffers, orders, restaurants, riders } from '../db/schema.js';
import { createRedisSubscriber, redis, REDIS_KEYS } from '../redis/index.js';

const OFFER_TTL_MS = 30_000;
const SEARCH_RADIUS_KM = 15;

let running = false;
let workerRedis = null;
let sweepTimer = null;

async function processDispatchJob(orderId) {
  const [order] = await db.select().from(orders).where(eq(orders.id, orderId)).limit(1);
  if (!order || order.status !== 'READY' || order.riderId) {
    return;
  }

  const [restaurant] = await db
    .select()
    .from(restaurants)
    .where(eq(restaurants.id, order.restaurantId))
    .limit(1);

  if (!restaurant) return;

  // Exclude riders who already have an offer for this order
  const priorOffers = await db
    .select({ riderId: dispatchOffers.riderId })
    .from(dispatchOffers)
    .where(eq(dispatchOffers.orderId, orderId));
  const excludedIds = new Set(priorOffers.map((o) => o.riderId));

  // Query nearest riders from Redis GEO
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

  const availableRiders = await db
    .select()
    .from(riders)
    .where(
      and(
        inArray(riders.id, candidateIds),
        eq(riders.isOnline, true),
        lt(riders.activeOrdersCount, riders.capacity)
      )
    );

  // Preserve nearest-first order from Redis GEO
  const byId = new Map(availableRiders.map((r) => [r.id, r]));
  const chosen = candidateIds.map((id) => byId.get(id)).find(Boolean);
  if (!chosen) return;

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

  // 1. Expire timed-out offers (>30s) and re-queue unassigned READY orders
  const expired = await db
    .update(dispatchOffers)
    .set({ status: 'EXPIRED' })
    .where(and(eq(dispatchOffers.status, 'PENDING'), lt(dispatchOffers.expiresAt, now)))
    .returning();

  const orderIdsToRetry = [...new Set(expired.map((e) => e.orderId))];
  for (const orderId of orderIdsToRetry) {
    await redis.rpush(REDIS_KEYS.dispatchQueue, JSON.stringify({ orderId }));
  }

  // 2. Mark riders silent for >60s as offline
  const cutoff = new Date(Date.now() - 60_000);
  await db
    .update(riders)
    .set({ isOnline: false })
    .where(and(eq(riders.isOnline, true), lt(riders.lastPingAt, cutoff)));
}

export function startDispatchWorker() {
  if (running) return;
  running = true;
  workerRedis = createRedisSubscriber();

  const loop = async () => {
    while (running) {
      try {
        const item = await workerRedis.blpop(REDIS_KEYS.dispatchQueue, 2);
        if (item && item[1]) {
          const { orderId } = JSON.parse(item[1]);
          await processDispatchJob(orderId);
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
