import { Router } from 'express';
import crypto from 'node:crypto';
import { z } from 'zod';
import { eq } from 'drizzle-orm';
import { db } from '../db/index.js';
import { users, riders, restaurants } from '../db/schema.js';
import { validate } from '../middleware/validate.js';
import { signToken } from '../middleware/auth.js';
import { AppError } from '../utils/errors.js';

const router = Router();

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

function verifyPassword(password, stored) {
  const [salt, key] = stored.split(':');
  const keyBuffer = Buffer.from(key, 'hex');
  const derived = crypto.scryptSync(password, salt, 64);
  return crypto.timingSafeEqual(keyBuffer, derived);
}

const registerSchema = z.object({
  email: z.string().email(),
  password: z.string().min(6),
  name: z.string().min(1),
  role: z.enum(['customer', 'restaurant', 'rider', 'admin']),
  lat: z.number().optional(),
  lng: z.number().optional(),
  capacity: z.number().int().min(1).max(10).optional(),
});

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

router.post('/register', validate(registerSchema), async (req, res, next) => {
  try {
    const { email, password, name, role, lat, lng, capacity } = req.body;

    const existing = await db.select().from(users).where(eq(users.email, email)).limit(1);
    if (existing.length > 0) {
      throw new AppError(409, 'CONFLICT', 'Email already registered');
    }

    const [user] = await db
      .insert(users)
      .values({
        email,
        passwordHash: hashPassword(password),
        name,
        role,
      })
      .returning();

    let actorId = user.id;
    if (role === 'rider') {
      const [rider] = await db
        .insert(riders)
        .values({ userId: user.id, capacity: capacity ?? 2 })
        .returning();
      actorId = rider.id;
    } else if (role === 'restaurant') {
      const [restaurant] = await db
        .insert(restaurants)
        .values({ ownerId: user.id, name, lat: lat ?? 12.9716, lng: lng ?? 77.5946 })
        .returning();
      actorId = restaurant.id;
    }

    const token = signToken({ userId: user.id, role: user.role, actorId });
    res.status(201).json({
      user: { id: user.id, email: user.email, name: user.name, role: user.role, actorId },
      token,
    });
  } catch (err) {
    next(err);
  }
});

router.post('/login', validate(loginSchema), async (req, res, next) => {
  try {
    const { email, password } = req.body;
    const [user] = await db.select().from(users).where(eq(users.email, email)).limit(1);
    if (!user || !verifyPassword(password, user.passwordHash)) {
      throw new AppError(401, 'UNAUTHORIZED', 'Invalid email or password');
    }

    let actorId = user.id;
    if (user.role === 'rider') {
      const [rider] = await db.select().from(riders).where(eq(riders.userId, user.id)).limit(1);
      if (rider) actorId = rider.id;
    } else if (user.role === 'restaurant') {
      const [rest] = await db
        .select()
        .from(restaurants)
        .where(eq(restaurants.ownerId, user.id))
        .limit(1);
      if (rest) actorId = rest.id;
    }

    const token = signToken({ userId: user.id, role: user.role, actorId });
    res.json({
      user: { id: user.id, email: user.email, name: user.name, role: user.role, actorId },
      token,
    });
  } catch (err) {
    next(err);
  }
});

export default router;
