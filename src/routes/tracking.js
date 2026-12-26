import { Router } from 'express';
import { eq } from 'drizzle-orm';
import { db } from '../db/index.js';
import { orders, restaurants, riders } from '../db/schema.js';
import { createRedisSubscriber, REDIS_KEYS } from '../redis/index.js';
import { authenticate, assertOrderAccess } from '../middleware/auth.js';
import { AppError } from '../utils/errors.js';
import { estimateOrderEtaMinutes } from '../utils/geo.js';

const router = Router();

router.get('/:id/track', authenticate, async (req, res, next) => {
  try {
    const orderId = req.params.id;
    const [order] = await db.select().from(orders).where(eq(orders.id, orderId)).limit(1);
    if (!order) {
      throw new AppError(404, 'NOT_FOUND', 'Order not found');
    }
    assertOrderAccess(order, req.user);

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    let rider = null;
    if (order.riderId) {
      const [r] = await db.select().from(riders).where(eq(riders.id, order.riderId)).limit(1);
      rider = r || null;
    }

    const [restaurant] = await db
      .select()
      .from(restaurants)
      .where(eq(restaurants.id, order.restaurantId))
      .limit(1);

    const initialEta = estimateOrderEtaMinutes(order, rider, restaurant || null);

    res.write(
      `data: ${JSON.stringify({
        type: 'snapshot',
        orderId: order.id,
        status: order.status,
        riderId: order.riderId,
        lat: rider?.lat ?? null,
        lng: rider?.lng ?? null,
        etaMinutes: initialEta,
      })}\n\n`
    );

    const sub = createRedisSubscriber();
    const channel = REDIS_KEYS.orderTrackChannel(orderId);
    await sub.subscribe(channel);

    sub.on('message', (_ch, message) => {
      res.write(`data: ${message}\n\n`);
    });

    const heartbeat = setInterval(() => {
      res.write(': heartbeat\n\n');
    }, 15000);

    req.on('close', async () => {
      clearInterval(heartbeat);
      await sub.unsubscribe(channel);
      await sub.quit();
      res.end();
    });
  } catch (err) {
    next(err);
  }
});

export default router;
