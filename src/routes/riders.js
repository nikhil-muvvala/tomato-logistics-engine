import { Router } from 'express';
import { z } from 'zod';
import { and, eq, gt, isNull, lt, ne, sql } from 'drizzle-orm';
import { db } from '../db/index.js';
import { dispatchOffers, orders, restaurants, riders } from '../db/schema.js';
import { redis, REDIS_KEYS } from '../redis/index.js';
import { authenticate, requireRole, assertRiderAccess } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import { AppError } from '../utils/errors.js';
import { estimateOrderEtaMinutes } from '../utils/geo.js';

const router = Router();

const locationSchema = z.object({
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
});

router.post(
  '/:id/location',
  authenticate,
  requireRole('rider', 'admin'),
  validate(locationSchema),
  async (req, res, next) => {
    try {
      const riderId = req.params.id;
      assertRiderAccess(riderId, req.user);
      const { lat, lng } = req.body;
      const now = new Date();

      await redis.geoadd(REDIS_KEYS.riderGeo, lng, lat, riderId);
      await redis.set(REDIS_KEYS.riderLastPing(riderId), now.toISOString(), 'EX', 60);

      await db
        .update(riders)
        .set({ lat, lng, isOnline: true, lastPingAt: now })
        .where(eq(riders.id, riderId));

      // Publish live location + ETA to any active orders for this rider
      const activeOrders = await db
        .select()
        .from(orders)
        .where(
          and(
            eq(orders.riderId, riderId),
            ne(orders.status, 'DELIVERED'),
            ne(orders.status, 'CANCELLED')
          )
        );

      for (const order of activeOrders) {
        const [restaurant] = await db
          .select()
          .from(restaurants)
          .where(eq(restaurants.id, order.restaurantId))
          .limit(1);
        const etaMinutes = estimateOrderEtaMinutes(order, { lat, lng }, restaurant || null);
        await redis.publish(
          REDIS_KEYS.orderTrackChannel(order.id),
          JSON.stringify({
            type: 'location',
            orderId: order.id,
            riderId,
            lat,
            lng,
            etaMinutes,
            timestamp: now.toISOString(),
          })
        );
      }

      res.json({ ok: true, riderId, lat, lng });
    } catch (err) {
      next(err);
    }
  }
);

router.get('/:id/offers', authenticate, requireRole('rider', 'admin'), async (req, res, next) => {
  try {
    const riderId = req.params.id;
    assertRiderAccess(riderId, req.user);
    const now = new Date();

    const rows = await db
      .select({
        offer_id: dispatchOffers.id,
        order_id: dispatchOffers.orderId,
      })
      .from(dispatchOffers)
      .where(
        and(
          eq(dispatchOffers.riderId, riderId),
          eq(dispatchOffers.status, 'PENDING'),
          gt(dispatchOffers.expiresAt, now)
        )
      );

    res.json({ offers: rows });
  } catch (err) {
    next(err);
  }
});

router.post(
  '/:id/offers/:offerId/accept',
  authenticate,
  requireRole('rider', 'admin'),
  async (req, res, next) => {
    try {
      const { id: riderId, offerId } = req.params;
      assertRiderAccess(riderId, req.user);
      const now = new Date();

      const result = await db.transaction(async (tx) => {
        const [offer] = await tx
          .select()
          .from(dispatchOffers)
          .where(and(eq(dispatchOffers.id, offerId), eq(dispatchOffers.riderId, riderId)))
          .limit(1);

        if (!offer) {
          throw new AppError(404, 'NOT_FOUND', 'Offer not found');
        }
        if (offer.status !== 'PENDING') {
          throw new AppError(409, 'OFFER_NOT_PENDING', `Offer is already ${offer.status}`);
        }
        if (offer.expiresAt <= now) {
          await tx
            .update(dispatchOffers)
            .set({ status: 'EXPIRED' })
            .where(eq(dispatchOffers.id, offer.id));
          throw new AppError(409, 'OFFER_EXPIRED', 'Offer has expired');
        }

        // Atomically claim rider capacity
        const [updatedRider] = await tx
          .update(riders)
          .set({ activeOrdersCount: sql`${riders.activeOrdersCount} + 1` })
          .where(and(eq(riders.id, riderId), lt(riders.activeOrdersCount, riders.capacity)))
          .returning();

        if (!updatedRider) {
          throw new AppError(409, 'CAPACITY_EXCEEDED', 'Rider has reached maximum capacity');
        }

        // Atomically assign order only if riderId is still NULL and order is READY
        const [updatedOrder] = await tx
          .update(orders)
          .set({ riderId, updatedAt: now })
          .where(
            and(
              eq(orders.id, offer.orderId),
              isNull(orders.riderId),
              eq(orders.status, 'READY')
            )
          )
          .returning();

        if (!updatedOrder) {
          throw new AppError(
            409,
            'ORDER_ALREADY_ASSIGNED',
            'Order is already assigned or no longer READY'
          );
        }

        await tx
          .update(dispatchOffers)
          .set({ status: 'ACCEPTED' })
          .where(eq(dispatchOffers.id, offer.id));

        await tx
          .update(dispatchOffers)
          .set({ status: 'EXPIRED' })
          .where(
            and(
              eq(dispatchOffers.orderId, offer.orderId),
              ne(dispatchOffers.id, offer.id),
              eq(dispatchOffers.status, 'PENDING')
            )
          );

        return { order: updatedOrder, rider: updatedRider };
      });

      const [restaurant] = await db
        .select()
        .from(restaurants)
        .where(eq(restaurants.id, result.order.restaurantId))
        .limit(1);
      const etaMinutes = estimateOrderEtaMinutes(
        result.order,
        result.rider,
        restaurant || null
      );

      await redis.publish(
        REDIS_KEYS.orderTrackChannel(result.order.id),
        JSON.stringify({
          type: 'assigned',
          orderId: result.order.id,
          riderId,
          etaMinutes,
          timestamp: now.toISOString(),
        })
      );

      res.json({ ok: true, orderId: result.order.id, riderId });
    } catch (err) {
      next(err);
    }
  }
);

export default router;
