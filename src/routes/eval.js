import { Router } from 'express';
import crypto from 'node:crypto';
import { z } from 'zod';
import { db } from '../db/index.js';
import { restaurants, riders, users } from '../db/schema.js';
import { redis, REDIS_KEYS } from '../redis/index.js';
import { env } from '../config/env.js';
import { validate } from '../middleware/validate.js';
import { signToken } from '../middleware/auth.js';
import { AppError } from '../utils/errors.js';

const router = Router();

const actorsSchema = z.object({
  riders: z.number().int().min(0).max(500).default(0),
  restaurants: z.number().int().min(0).max(100).default(0),
  customers: z.number().int().min(0).max(500).default(0),
  near: z.object({
    lat: z.number().min(-90).max(90),
    lng: z.number().min(-180).max(180),
  }),
  rider_capacity: z.number().int().min(1).max(10).default(2),
});

router.post('/actors', validate(actorsSchema), async (req, res, next) => {
  try {
    if (!env.enableEvalHooks) {
      throw new AppError(404, 'NOT_FOUND', 'Eval hooks are disabled');
    }

    const { riders: nRiders, restaurants: nRestaurants, customers: nCustomers, near, rider_capacity } = req.body;
    const tag = crypto.randomBytes(4).toString('hex');
    const now = new Date();

    const createdRiders = [];
    for (let i = 0; i < nRiders; i++) {
      const [user] = await db
        .insert(users)
        .values({
          email: `eval-rider-${tag}-${i}@tomato.test`,
          passwordHash: 'eval:disabled',
          role: 'rider',
          name: `Eval Rider ${i}`,
        })
        .returning();

      const lat = near.lat + (Math.random() - 0.5) * 0.01;
      const lng = near.lng + (Math.random() - 0.5) * 0.01;

      const [rider] = await db
        .insert(riders)
        .values({
          userId: user.id,
          capacity: rider_capacity,
          isOnline: true,
          lastPingAt: new Date(Date.now() + 240_000),
          lat,
          lng,
        })
        .returning();

      await redis.geoadd(REDIS_KEYS.riderGeo, lng, lat, rider.id);
      await redis.set(REDIS_KEYS.riderLastPing(rider.id), now.toISOString(), 'EX', 300);

      createdRiders.push({
        id: rider.id,
        token: signToken({ userId: user.id, role: 'rider', actorId: rider.id }),
        capacity: rider.capacity,
      });
    }

    const createdRestaurants = [];
    for (let i = 0; i < nRestaurants; i++) {
      const [user] = await db
        .insert(users)
        .values({
          email: `eval-rest-${tag}-${i}@tomato.test`,
          passwordHash: 'eval:disabled',
          role: 'restaurant',
          name: `Eval Restaurant ${i}`,
        })
        .returning();

      const [restaurant] = await db
        .insert(restaurants)
        .values({
          ownerId: user.id,
          name: `Eval Restaurant ${i}`,
          lat: near.lat,
          lng: near.lng,
        })
        .returning();

      createdRestaurants.push({
        id: restaurant.id,
        token: signToken({ userId: user.id, role: 'restaurant', actorId: restaurant.id }),
      });
    }

    const createdCustomers = [];
    for (let i = 0; i < nCustomers; i++) {
      const [user] = await db
        .insert(users)
        .values({
          email: `eval-cust-${tag}-${i}@tomato.test`,
          passwordHash: 'eval:disabled',
          role: 'customer',
          name: `Eval Customer ${i}`,
        })
        .returning();

      createdCustomers.push({
        id: user.id,
        token: signToken({ userId: user.id, role: 'customer', actorId: user.id }),
      });
    }

    res.status(201).json({
      riders: createdRiders,
      restaurants: createdRestaurants,
      customers: createdCustomers,
    });
  } catch (err) {
    next(err);
  }
});

export default router;
