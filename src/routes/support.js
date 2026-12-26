import { Router } from 'express';
import { z } from 'zod';
import { eq } from 'drizzle-orm';
import { GoogleGenAI } from '@google/genai';
import { db } from '../db/index.js';
import { orders, riders } from '../db/schema.js';
import { env } from '../config/env.js';
import { authenticate, assertOrderAccess } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import { AppError } from '../utils/errors.js';
import { estimateEtaMinutes } from '../utils/geo.js';

const router = Router();

const askSchema = z.object({
  order_id: z.string().uuid(),
  question: z.string().min(1),
});

function classifyDelayReason(order) {
  const ageMinutes = (Date.now() - new Date(order.createdAt).getTime()) / 60000;
  if (order.status === 'PLACED' && order.paymentStatus !== 'SUCCEEDED') {
    return 'PAYMENT_PENDING';
  }
  if (order.status === 'ACCEPTED' && ageMinutes > 15) {
    return 'KITCHEN_PREP_DELAY';
  }
  if (order.status === 'READY' && !order.riderId) {
    return 'DISPATCH_WAIT';
  }
  if (order.status === 'PICKED_UP' && ageMinutes > 35) {
    return 'TRANSIT_DELAY';
  }
  return 'ON_TIME';
}

async function getOrderContext(orderId) {
  const [order] = await db.select().from(orders).where(eq(orders.id, orderId)).limit(1);
  if (!order) return null;

  let rider = null;
  if (order.riderId) {
    const [r] = await db.select().from(riders).where(eq(riders.id, order.riderId)).limit(1);
    rider = r || null;
  }

  const etaMinutes = rider
    ? estimateEtaMinutes(rider.lat, rider.lng, order.deliveryLat, order.deliveryLng)
    : null;
  const delayReason = classifyDelayReason(order);

  return {
    id: order.id,
    status: order.status,
    paymentStatus: order.paymentStatus,
    riderId: order.riderId,
    etaMinutes,
    delayReason,
    createdAt: order.createdAt,
  };
}

router.post('/ask', authenticate, validate(askSchema), async (req, res, next) => {
  try {
    const { order_id: orderId, question } = req.body;
    const [orderRow] = await db.select().from(orders).where(eq(orders.id, orderId)).limit(1);
    if (!orderRow) {
      throw new AppError(404, 'NOT_FOUND', 'Order not found');
    }
    assertOrderAccess(orderRow, req.user);

    const context = await getOrderContext(orderId);

    await db
      .update(orders)
      .set({ delayReason: context.delayReason })
      .where(eq(orders.id, orderId));

    const isLateQuestion = /late|delay|slow|why/i.test(question);
    let answer;
    if (isLateQuestion) {
      answer =
        context.delayReason === 'ON_TIME'
          ? `Order ${context.id} is currently ${context.status} and is on time (${context.delayReason}).`
          : `Order ${context.id} is currently ${context.status}. Delay reason: ${context.delayReason}.`;
    } else {
      answer = `Order ${context.id} is currently ${context.status}.`;
      if (context.etaMinutes !== null) {
        answer += ` Estimated arrival in ${context.etaMinutes} minute(s).`;
      }
      if (context.riderId) {
        answer += ` Assigned rider: ${context.riderId}.`;
      }
    }

    if (env.geminiApiKey) {
      try {
        const ai = new GoogleGenAI({ apiKey: env.geminiApiKey });
        const response = await ai.models.generateContent({
          model: 'gemini-2.5-flash',
          contents: `You are Tomato Live support. Answer the customer's question using ONLY this verified order data (never invent a status or ETA): ${JSON.stringify(
            context
          )}\nQuestion: ${question}`,
        });
        if (response?.text) {
          answer = response.text;
        }
      } catch {
        // Fall back to deterministic grounded answer if Gemini API fails
      }
    }

    res.json({
      order_id: context.id,
      status: context.status,
      eta_minutes: context.etaMinutes,
      delay_reason: context.delayReason,
      answer,
    });
  } catch (err) {
    next(err);
  }
});

export default router;
