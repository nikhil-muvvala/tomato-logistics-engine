import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq, inArray } from 'drizzle-orm';
import { createApp } from '../src/app.js';
import { db, pool } from '../src/db/index.js';
import { dispatchOffers, orders, riders } from '../src/db/schema.js';
import { redis } from '../src/redis/index.js';
import { processDispatchJob } from '../src/workers/dispatchWorker.js';

const app = createApp();

describe('Dispatch & Accept Concurrency Tests', () => {
  let actors;
  const orderIds = [];

  beforeAll(async () => {
    const res = await request(app)
      .post('/api/eval/actors')
      .send({
        riders: 5,
        restaurants: 1,
        customers: 5,
        near: { lat: 12.9716, lng: 77.5946 },
        rider_capacity: 2,
      });
    expect(res.status).toBe(201);
    actors = res.body;

    // Create 15 READY orders (exceeding total rider capacity of 5 * 2 = 10)
    for (let i = 0; i < 15; i++) {
      const cust = actors.customers[i % actors.customers.length];
      const orderRes = await request(app)
        .post('/api/orders')
        .set('Authorization', `Bearer ${cust.token}`)
        .set('Idempotency-Key', `conc-${Date.now()}-${i}`)
        .send({
          restaurant_id: actors.restaurants[0].id,
          items: [{ name: 'Biryani', qty: 1, price: 250 }],
          delivery_lat: 12.972,
          delivery_lng: 77.595,
        });
      expect(orderRes.status).toBe(201);
      await db
        .update(orders)
        .set({ status: 'READY', paymentStatus: 'SUCCEEDED' })
        .where(eq(orders.id, orderRes.body.id));
      orderIds.push(orderRes.body.id);
    }
  });

  afterAll(async () => {
    await pool.end();
    await redis.quit();
  });

  it('never double-assigns an order or exceeds rider capacity under parallel dispatch and accept', async () => {
    // Dispatch all 15 orders in parallel
    await Promise.all(orderIds.map((id) => processDispatchJob(id)));

    // Also blast parallel offers for every order to every rider and accept all at once
    const expiresAt = new Date(Date.now() + 30_000);
    const offerValues = [];
    for (const orderId of orderIds) {
      for (const rider of actors.riders) {
        offerValues.push({ orderId, riderId: rider.id, status: 'PENDING', expiresAt });
      }
    }
    const createdOffers = await db.insert(dispatchOffers).values(offerValues).returning();

    const riderTokens = new Map(actors.riders.map((r) => [r.id, r.token]));
    await Promise.all(
      createdOffers.map((offer) =>
        request(app)
          .post(`/api/riders/${offer.riderId}/offers/${offer.id}/accept`)
          .set('Authorization', `Bearer ${riderTokens.get(offer.riderId)}`)
      )
    );

    // Check invariants in PostgreSQL
    const finalOrders = await db
      .select()
      .from(orders)
      .where(inArray(orders.id, orderIds));
    const assignedByRider = new Map();
    for (const o of finalOrders) {
      if (o.riderId) {
        assignedByRider.set(o.riderId, (assignedByRider.get(o.riderId) || 0) + 1);
      }
    }

    // Total assigned must not exceed total capacity (5 * 2 = 10)
    const totalAssigned = finalOrders.filter((o) => o.riderId !== null).length;
    expect(totalAssigned).toBeLessThanOrEqual(10);
    expect(totalAssigned).toBeGreaterThan(0);

    // No rider may exceed capacity of 2
    const finalRiders = await db
      .select()
      .from(riders)
      .where(inArray(riders.id, actors.riders.map((r) => r.id)));
    for (const r of finalRiders) {
      expect(r.activeOrdersCount).toBeLessThanOrEqual(r.capacity);
      expect(assignedByRider.get(r.id) || 0).toBeLessThanOrEqual(r.capacity);
      expect(r.activeOrdersCount).toBe(assignedByRider.get(r.id) || 0);
    }
  });
});
