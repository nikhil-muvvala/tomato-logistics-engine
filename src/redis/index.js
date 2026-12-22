import Redis from 'ioredis';
import { env } from '../config/env.js';

export const redis = new Redis(env.redisUrl, {
  maxRetriesPerRequest: null,
});

export function createRedisSubscriber() {
  return new Redis(env.redisUrl, {
    maxRetriesPerRequest: null,
  });
}

export const REDIS_KEYS = {
  riderGeo: 'riders:geo',
  riderLastPing: (riderId) => `rider:ping:${riderId}`,
  dispatchQueue: 'dispatch:queue',
  orderTrackChannel: (orderId) => `order:track:${orderId}`,
};
