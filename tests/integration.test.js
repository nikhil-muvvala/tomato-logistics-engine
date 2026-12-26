import crypto from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { createApp } from '../src/app.js';
import { db, pool } from '../src/db/index.js';
import { dispatchOffers, orders, riders } from '../src/db/schema.js';
import { redis, REDIS_KEYS } from '../src/redis/index.js';
import { processDispatchJob } from '../src/workers/dispatchWorker.js';
import { env } from '../src/config/env.js';

const app = createApp();

function signWebhook(body, secret = env.paymentWebhookSecret) {
  const raw = JSON.stringify(body);
  const t = Math.floor(Date.now() / 1000);
  const v1 = crypto.createHmac('sha256', secret).update(`${t}.${raw}`).digest('hex');
  return { raw, signature: `t=${t},v1=${v1}` };
}

describe('Integration Tests', () => {
  let actors;

  beforeAll(async () => {
    const res = await request(app)
      .post('/api/eval/actors')
      .send({
        riders: 3,
        restaurants: 1,
        customers: 2,
        near: { lat: 12.9716, lng: 77.5946 },
        rider_capacity: 1,
      });
    expect(res.status).toBe(201);
    actors = res.body;
  });

  afterAll(async () => {
    await pool.end();
    await redis.quit();
  });

  it('prevents duplicate orders with the same Idempotency-Key', async () => {
    const key = `idem-${Date.now()}`;
    const payload = {
      restaurant_id: actors.restaurants[0].id,
      items: [{ name: 'Burger', qty: 1, price: 150 }],
      delivery_lat: 12.972,
      delivery_lng: 77.595,
    };

    const res1 = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${actors.customers[0].token}`)
      .set('Idempotency-Key', key)
      .send(payload);
    expect(res1.status).toBe(201);

    const res2 = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${actors.customers[0].token}`)
      .set('Idempotency-Key', key)
      .send(payload);
    expect(res2.status).toBe(200);
    expect(res2.body.id).toBe(res1.body.id);
  });

  it('forbids a customer from accessing another customer order', async () => {
    const createRes = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${actors.customers[0].token}`)
      .set('Idempotency-Key', `auth-${Date.now()}`)
      .send({
        restaurant_id: actors.restaurants[0].id,
        items: [{ name: 'Pasta', qty: 1, price: 200 }],
        delivery_lat: 12.972,
        delivery_lng: 77.595,
      });

    const res = await request(app)
      .get(`/api/orders/${createRes.body.id}`)
      .set('Authorization', `Bearer ${actors.customers[1].token}`);
    expect(res.status).toBe(403);
  });

  it('rejects forged webhook signature and processes duplicate valid webhook idempotently', async () => {
    const createRes = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${actors.customers[0].token}`)
      .set('Idempotency-Key', `pay-${Date.now()}`)
      .send({
        restaurant_id: actors.restaurants[0].id,
        items: [{ name: 'Pizza', qty: 1, price: 300 }],
        delivery_lat: 12.972,
        delivery_lng: 77.595,
      });

    const order = createRes.body;
    await db.update(orders).set({ status: 'READY' }).where(eq(orders.id, order.id));
    const webhookBody = {
      id: `evt_${Date.now()}`,
      type: 'payment.succeeded',
      data: { order_id: order.id, amount: order.total },
    };

    const forged = signWebhook(webhookBody, 'wrong_secret');
    const badRes = await request(app)
      .post('/api/payments/webhook')
      .set('X-Signature', forged.signature)
      .set('Content-Type', 'application/json')
      .send(forged.raw);
    expect(badRes.status).toBe(401);

    const valid = signWebhook(webhookBody);
    const ok1 = await request(app)
      .post('/api/payments/webhook')
      .set('X-Signature', valid.signature)
      .set('Content-Type', 'application/json')
      .send(valid.raw);
    expect(ok1.status).toBe(200);

    const ok2 = await request(app)
      .post('/api/payments/webhook')
      .set('X-Signature', valid.signature)
      .set('Content-Type', 'application/json')
      .send(valid.raw);
    expect(ok2.status).toBe(200);
    expect(ok2.body.idempotent).toBe(true);
  });

  it('prevents two riders from accepting the same order and enforces capacity & expiry', async () => {
    const createRes = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${actors.customers[0].token}`)
      .set('Idempotency-Key', `race-${Date.now()}`)
      .send({
        restaurant_id: actors.restaurants[0].id,
        items: [{ name: 'Tacos', qty: 1, price: 250 }],
        delivery_lat: 12.972,
        delivery_lng: 77.595,
      });
    const order = createRes.body;
    await db.update(orders).set({ status: 'READY' }).where(eq(orders.id, order.id));

    // Create two pending offers for the same order
    const expiresAt = new Date(Date.now() + 30_000);
    const [offer1] = await db
      .insert(dispatchOffers)
      .values({ orderId: order.id, riderId: actors.riders[0].id, status: 'PENDING', expiresAt })
      .returning();
    const [offer2] = await db
      .insert(dispatchOffers)
      .values({ orderId: order.id, riderId: actors.riders[1].id, status: 'PENDING', expiresAt })
      .returning();

    // Simultaneous accept
    const [r1, r2] = await Promise.all([
      request(app)
        .post(`/api/riders/${actors.riders[0].id}/offers/${offer1.id}/accept`)
        .set('Authorization', `Bearer ${actors.riders[0].token}`),
      request(app)
        .post(`/api/riders/${actors.riders[1].id}/offers/${offer2.id}/accept`)
        .set('Authorization', `Bearer ${actors.riders[1].token}`),
    ]);

    const statuses = [r1.status, r2.status].sort();
    expect(statuses).toEqual([200, 409]);

    // Expired offer test
    const [expiredOffer] = await db
      .insert(dispatchOffers)
      .values({
        orderId: order.id,
        riderId: actors.riders[2].id,
        status: 'PENDING',
        expiresAt: new Date(Date.now() - 1000),
      })
      .returning();

    const expRes = await request(app)
      .post(`/api/riders/${actors.riders[2].id}/offers/${expiredOffer.id}/accept`)
      .set('Authorization', `Bearer ${actors.riders[2].token}`);
    expect(expRes.status).toBe(409);

    // Capacity exceeded test for the winning rider
    const winner = r1.status === 200 ? actors.riders[0] : actors.riders[1];
    const [capOffer] = await db
      .insert(dispatchOffers)
      .values({ orderId: order.id, riderId: winner.id, status: 'PENDING', expiresAt })
      .returning();

    const capRes = await request(app)
      .post(`/api/riders/${winner.id}/offers/${capOffer.id}/accept`)
      .set('Authorization', `Bearer ${winner.token}`);
    expect(capRes.status).toBe(409);
  });

  it('excludes riders whose 60s Redis ping key has expired', async () => {
    await redis.del(REDIS_KEYS.riderLastPing(actors.riders[2].id));
    const [o] = await db
      .select()
      .from(orders)
      .limit(1);
    await processDispatchJob(o.id);
    // Rider 2 should not receive any active (non-expired) PENDING offer
    const offers = await db
      .select()
      .from(dispatchOffers)
      .where(eq(dispatchOffers.riderId, actors.riders[2].id));
    const now = new Date();
    expect(offers.every((of) => of.status !== 'PENDING' || of.expiresAt <= now)).toBe(true);
  });
});
