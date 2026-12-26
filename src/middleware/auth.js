import jwt from 'jsonwebtoken';
import { env } from '../config/env.js';
import { AppError } from '../utils/errors.js';

export function signToken(payload, expiresIn = '7d') {
  return jwt.sign(payload, env.jwtSecret, { expiresIn });
}

export function authenticate(req, _res, next) {
  const authHeader = req.headers.authorization;
  let token = null;

  if (authHeader && authHeader.startsWith('Bearer ')) {
    token = authHeader.slice(7);
  } else if (req.query && typeof req.query.token === 'string') {
    // Allow token in query param for SSE EventSource clients
    token = req.query.token;
  }

  if (!token) {
    return next(new AppError(401, 'UNAUTHORIZED', 'Missing or invalid authorization token'));
  }

  try {
    req.user = jwt.verify(token, env.jwtSecret);
    next();
  } catch {
    next(new AppError(401, 'UNAUTHORIZED', 'Invalid or expired token'));
  }
}

export function requireRole(...roles) {
  return (req, _res, next) => {
    if (!req.user || !roles.includes(req.user.role)) {
      return next(new AppError(403, 'FORBIDDEN', 'Insufficient permissions'));
    }
    next();
  };
}

export function assertOrderAccess(order, user) {
  if (user.role === 'admin') return;
  if (user.role === 'customer' && order.customerId === user.userId) return;
  if (user.role === 'restaurant' && order.restaurantId === user.actorId) return;
  if (user.role === 'rider' && order.riderId === user.actorId) return;
  throw new AppError(403, 'FORBIDDEN', 'You do not have access to this order');
}

export function assertRiderAccess(riderId, user) {
  if (user.role === 'admin') return;
  if (user.role === 'rider' && user.actorId === riderId) return;
  throw new AppError(403, 'FORBIDDEN', 'You do not have access to this rider');
}
