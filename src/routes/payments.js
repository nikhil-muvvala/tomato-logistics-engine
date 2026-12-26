import { Router } from 'express';
import crypto from 'node:crypto';
import { eq } from 'drizzle-orm';
import { db } from '../db/index.js';
import { orders, paymentEvents } from '../db/schema.js';
import { env } from '../config/env.js';
import { AppError } from '../utils/errors.js';

const router = Router();

function verifyWebhookSignature(signatureHeader, rawBody, secret) {
  if (!signatureHeader || typeof signatureHeader !== 'string') return false;

  const parts = Object.fromEntries(
    signatureHeader.split(',').map((part) => {
      const [k, v] = part.split('=');
      return [k?.trim(), v?.trim()];
    })
  );

  const timestamp = parts.t;
  const sig = parts.v1;
  if (!timestamp || !sig) return false;

  // Reject stale timestamps (> 5 minutes)
  const nowSec = Math.floor(Date.now() / 1000);
  if (Math.abs(nowSec - Number(timestamp)) > 300) {
    return false;
  }

  const expected = crypto
    .createHmac('sha256', secret)
    .update(`${timestamp}.${rawBody}`)
    .digest('hex');

  const sigBuf = Buffer.from(sig, 'hex');
  const expectedBuf = Buffer.from(expected, 'hex');
  if (sigBuf.length !== expectedBuf.length) return false;

  return crypto.timingSafeEqual(sigBuf, expectedBuf);
}

router.post('/webhook', async (req, res, next) => {
  try {
    const sigHeader = req.headers['x-signature'];
    const rawBody = req.rawBody;

    if (!rawBody || !verifyWebhookSignature(sigHeader, rawBody, env.paymentWebhookSecret)) {
      throw new AppError(401, 'INVALID_SIGNATURE', 'Invalid or expired webhook signature');
    }

    const { id: eventId, type, data } = req.body || {};
    if (!eventId || !type || !data?.order_id) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Invalid webhook payload');
    }

    const existing = await db
      .select()
      .from(paymentEvents)
      .where(eq(paymentEvents.id, eventId))
      .limit(1);

    if (existing.length > 0) {
      return res.status(200).json({ received: true, idempotent: true });
    }

    const result = await db.transaction(async (tx) => {
      const [order] = await tx
        .select()
        .from(orders)
        .where(eq(orders.id, data.order_id))
        .limit(1);

      if (!order) {
        throw new AppError(404, 'NOT_FOUND', 'Order not found');
      }

      if (type === 'payment.succeeded' && Number(data.amount) !== order.total) {
        throw new AppError(400, 'AMOUNT_MISMATCH', 'Payment amount does not match order total');
      }

      const inserted = await tx
        .insert(paymentEvents)
        .values({
          id: eventId,
          orderId: data.order_id,
          type,
          amount: Number(data.amount ?? 0),
        })
        .onConflictDoNothing({ target: paymentEvents.id })
        .returning();

      if (inserted.length === 0) {
        return { idempotent: true };
      }

      if (type === 'payment.succeeded') {
        await tx
          .update(orders)
          .set({ paymentStatus: 'SUCCEEDED', updatedAt: new Date() })
          .where(eq(orders.id, data.order_id));
      }
      return { idempotent: false };
    });

    res.status(200).json({ received: true, ...(result?.idempotent ? { idempotent: true } : {}) });
  } catch (err) {
    next(err);
  }
});

export default router;
