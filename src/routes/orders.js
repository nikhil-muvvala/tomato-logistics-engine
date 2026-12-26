import { Router } from 'express';
import { z } from 'zod';
import { and, eq, sql } from 'drizzle-orm';
import { db } from '../db/index.js';
import { orders, restaurants, riders } from '../db/schema.js';
import { redis, REDIS_KEYS } from '../redis/index.js';
import { authenticate, requireRole, assertOrderAccess } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import { AppError } from '../utils/errors.js';
import { ORDER_STATUS, validateTransition } from '../services/orderStateMachine.js';

const router = Router();

const createOrderSchema = z.object({
  restaurant_id: z.string().uuid(),
  items: z
    .array(
      z.object({
        name: z.string().min(1),
        qty: z.number().int().min(1),
        price: z.number().int().min(0),
      })
    )
    .min(1),
  delivery_lat: z.number().min(-90).max(90),
  delivery_lng: z.number().min(-180).max(180),
});

const updateStatusSchema = z.object({
  status: z.enum(['ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED', 'CANCELLED']),
});

router.post('/', authenticate, requireRole('customer', 'admin'), validate(createOrderSchema), async (req, res, next) => {
  try {
    const idempotencyKey = req.headers['idempotency-key'];
    if (!idempotencyKey || typeof idempotencyKey !== 'string') {
      throw new AppError(400, 'MISSING_IDEMPOTENCY_KEY', 'Idempotency-Key header is required');
    }

    const customerId = req.user.userId;

    const existing = await db
      .select()
      .from(orders)
      .where(and(eq(orders.customerId, customerId), eq(orders.idempotencyKey, idempotencyKey)))
      .limit(1);

    if (existing.length > 0) {
      return res.status(200).json(existing[0]);
    }

    const [restaurant] = await db
      .select()
      .from(restaurants)
      .where(eq(restaurants.id, req.body.restaurant_id))
      .limit(1);

    if (!restaurant) {
      throw new AppError(404, 'NOT_FOUND', 'Restaurant not found');
    }

    const total = req.body.items.reduce((sum, item) => sum + item.price * item.qty, 0);

    const inserted = await db
      .insert(orders)
      .values({
        customerId,
        restaurantId: req.body.restaurant_id,
        items: req.body.items,
        total,
        deliveryLat: req.body.delivery_lat,
        deliveryLng: req.body.delivery_lng,
        idempotencyKey,
        status: ORDER_STATUS.PLACED,
        paymentStatus: 'PENDING',
      })
      .onConflictDoNothing({ target: [orders.customerId, orders.idempotencyKey] })
      .returning();

    if (inserted.length === 0) {
      const [replay] = await db
        .select()
        .from(orders)
        .where(and(eq(orders.customerId, customerId), eq(orders.idempotencyKey, idempotencyKey)))
        .limit(1);
      return res.status(200).json(replay);
    }

    res.status(201).json(inserted[0]);
  } catch (err) {
    next(err);
  }
});

router.get('/:id', authenticate, async (req, res, next) => {
  try {
    const [order] = await db.select().from(orders).where(eq(orders.id, req.params.id)).limit(1);
    if (!order) {
      throw new AppError(404, 'NOT_FOUND', 'Order not found');
    }
    assertOrderAccess(order, req.user);
    res.json(order);
  } catch (err) {
    next(err);
  }
});

router.post('/:id/status', authenticate, validate(updateStatusSchema), async (req, res, next) => {
  try {
    const { status: nextStatus } = req.body;

    const updated = await db.transaction(async (tx) => {
      const [order] = await tx.select().from(orders).where(eq(orders.id, req.params.id)).limit(1);
      if (!order) {
        throw new AppError(404, 'NOT_FOUND', 'Order not found');
      }

      assertOrderAccess(order, req.user);
      validateTransition(order, nextStatus, req.user.role);

      const now = new Date();
      const patch = { status: nextStatus, updatedAt: now };
      if (nextStatus === ORDER_STATUS.READY) patch.readyAt = now;
      if (nextStatus === ORDER_STATUS.PICKED_UP) patch.pickedUpAt = now;
      if (nextStatus === ORDER_STATUS.DELIVERED) patch.deliveredAt = now;

      const [row] = await tx
        .update(orders)
        .set(patch)
        .where(and(eq(orders.id, order.id), eq(orders.status, order.status)))
        .returning();

      if (!row) {
        throw new AppError(409, 'CONFLICT', 'Order status changed concurrently');
      }

      if (
        (nextStatus === ORDER_STATUS.DELIVERED || nextStatus === ORDER_STATUS.CANCELLED) &&
        order.riderId
      ) {
        await tx
          .update(riders)
          .set({ activeOrdersCount: sql`GREATEST(${riders.activeOrdersCount} - 1, 0)` })
          .where(eq(riders.id, order.riderId));
      }

      return row;
    });

    await redis.publish(
      REDIS_KEYS.orderTrackChannel(updated.id),
      JSON.stringify({ type: 'status', orderId: updated.id, status: updated.status, updatedAt: updated.updatedAt })
    );

    if (updated.status === ORDER_STATUS.READY) {
      await redis.rpush(REDIS_KEYS.dispatchQueue, JSON.stringify({ orderId: updated.id, attempt: 0 }));
    }

    res.json(updated);
  } catch (err) {
    next(err);
  }
});

export default router;
