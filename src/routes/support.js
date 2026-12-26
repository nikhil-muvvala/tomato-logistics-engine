import { Router } from 'express';
import { z } from 'zod';
import { eq } from 'drizzle-orm';
import { GoogleGenAI, Type } from '@google/genai';
import { db } from '../db/index.js';
import { orders, restaurants, riders } from '../db/schema.js';
import { env } from '../config/env.js';
import { authenticate, assertOrderAccess } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import { AppError } from '../utils/errors.js';
import { estimateOrderEtaMinutes } from '../utils/geo.js';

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

// Real tool implementations executed against PostgreSQL
async function toolGetOrderStatus(orderId) {
  const [order] = await db.select().from(orders).where(eq(orders.id, orderId)).limit(1);
  if (!order) return null;

  const [restaurant] = await db
    .select()
    .from(restaurants)
    .where(eq(restaurants.id, order.restaurantId))
    .limit(1);

  let rider = null;
  if (order.riderId) {
    const [r] = await db.select().from(riders).where(eq(riders.id, order.riderId)).limit(1);
    rider = r || null;
  }

  const etaMinutes = estimateOrderEtaMinutes(order, rider, restaurant || null);

  return {
    order_id: order.id,
    status: order.status,
    payment_status: order.paymentStatus,
    rider_id: order.riderId,
    rider_location:
      rider?.lat != null && rider?.lng != null ? { lat: rider.lat, lng: rider.lng } : null,
    eta_minutes: etaMinutes,
    created_at: order.createdAt,
  };
}

async function toolClassifyDelayReason(orderId) {
  const [order] = await db.select().from(orders).where(eq(orders.id, orderId)).limit(1);
  if (!order) return null;

  const delayReason = classifyDelayReason(order);
  await db.update(orders).set({ delayReason }).where(eq(orders.id, orderId));

  const ageMinutes = Math.max(0, Math.round((Date.now() - new Date(order.createdAt).getTime()) / 60000));
  return {
    order_id: order.id,
    status: order.status,
    delay_reason: delayReason,
    order_age_minutes: ageMinutes,
  };
}

const supportToolDeclarations = [
  {
    functionDeclarations: [
      {
        name: 'get_order_status',
        description:
          'Fetch the real-time status, assigned rider, rider coordinates, and multi-leg ETA for an order from PostgreSQL.',
        parameters: {
          type: Type.OBJECT,
          properties: {
            order_id: { type: Type.STRING, description: 'UUID of the order' },
          },
          required: ['order_id'],
        },
      },
      {
        name: 'classify_delay_reason',
        description:
          'Classify why an order is delayed based on real order timestamps, status, and payment/dispatch state.',
        parameters: {
          type: Type.OBJECT,
          properties: {
            order_id: { type: Type.STRING, description: 'UUID of the order' },
          },
          required: ['order_id'],
        },
      },
    ],
  },
];

async function runToolCall(name, args, allowedOrderId) {
  // Always pin tool execution to the authorized order_id to prevent cross-order leakage
  if (name === 'get_order_status') {
    return toolGetOrderStatus(allowedOrderId);
  }
  if (name === 'classify_delay_reason') {
    return toolClassifyDelayReason(allowedOrderId);
  }
  return { error: `Unknown tool: ${name}` };
}

router.post('/ask', authenticate, validate(askSchema), async (req, res, next) => {
  try {
    const { order_id: orderId, question } = req.body;
    const [orderRow] = await db.select().from(orders).where(eq(orders.id, orderId)).limit(1);
    if (!orderRow) {
      throw new AppError(404, 'NOT_FOUND', 'Order not found');
    }
    assertOrderAccess(orderRow, req.user);

    const toolsUsed = [];
    const statusData = await toolGetOrderStatus(orderId);
    const delayData = await toolClassifyDelayReason(orderId);
    toolsUsed.push('get_order_status', 'classify_delay_reason');

    const isLateQuestion = /late|delay|slow|why/i.test(question);
    let answer;
    if (isLateQuestion) {
      answer =
        delayData.delay_reason === 'ON_TIME'
          ? `Order ${orderId} is currently ${statusData.status} and is on time (${delayData.delay_reason}).`
          : `Order ${orderId} is currently ${statusData.status} (${delayData.order_age_minutes} min old). Delay reason: ${delayData.delay_reason}.`;
    } else {
      answer = `Order ${orderId} is currently ${statusData.status}.`;
      if (statusData.eta_minutes !== null) {
        answer += ` Estimated arrival in ${statusData.eta_minutes} minute(s).`;
      }
      if (statusData.rider_id) {
        answer += ` Assigned rider: ${statusData.rider_id}.`;
      }
    }

    if (env.geminiApiKey) {
      try {
        const ai = new GoogleGenAI({ apiKey: env.geminiApiKey });
        const contents = [
          {
            role: 'user',
            parts: [
              {
                text: `You are Tomato Live support. Use the provided tools (get_order_status, classify_delay_reason) to answer the customer's question for order_id "${orderId}". Never invent a status, rider, or ETA.\nQuestion: ${question}`,
              },
            ],
          },
        ];

        const first = await ai.models.generateContent({
          model: 'gemini-2.5-flash',
          contents,
          config: { tools: supportToolDeclarations },
        });

        const calls = first.functionCalls || [];
        if (calls.length > 0) {
          const llmToolsUsed = [];
          const functionResponses = [];
          for (const call of calls) {
            const result = await runToolCall(call.name, call.args || {}, orderId);
            llmToolsUsed.push(call.name);
            functionResponses.push({
              functionResponse: {
                name: call.name,
                response: { result },
              },
            });
          }

          contents.push({
            role: 'model',
            parts: calls.map((call) => ({ functionCall: call })),
          });
          contents.push({
            role: 'user',
            parts: functionResponses,
          });

          const second = await ai.models.generateContent({
            model: 'gemini-2.5-flash',
            contents,
            config: { tools: supportToolDeclarations },
          });

          if (second?.text) {
            answer = second.text;
            toolsUsed.length = 0;
            toolsUsed.push(...llmToolsUsed);
          }
        } else if (first?.text) {
          answer = first.text;
        }
      } catch {
        // Fall back to deterministic tool-backed answer if Gemini API fails
      }
    }

    res.json({
      order_id: statusData.order_id,
      status: statusData.status,
      eta_minutes: statusData.eta_minutes,
      delay_reason: delayData.delay_reason,
      tools_used: toolsUsed,
      answer,
    });
  } catch (err) {
    next(err);
  }
});

export default router;
