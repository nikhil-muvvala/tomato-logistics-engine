import { AppError } from '../utils/errors.js';

export const ORDER_STATUS = {
  PLACED: 'PLACED',
  ACCEPTED: 'ACCEPTED',
  READY: 'READY',
  PICKED_UP: 'PICKED_UP',
  DELIVERED: 'DELIVERED',
  CANCELLED: 'CANCELLED',
};

const ALLOWED_TRANSITIONS = {
  PLACED: ['ACCEPTED', 'CANCELLED'],
  ACCEPTED: ['READY', 'CANCELLED'],
  READY: ['PICKED_UP', 'CANCELLED'],
  PICKED_UP: ['DELIVERED'],
  DELIVERED: [],
  CANCELLED: [],
};

export function validateTransition(order, nextStatus, actorRole) {
  const allowed = ALLOWED_TRANSITIONS[order.status] || [];
  if (!allowed.includes(nextStatus)) {
    throw new AppError(
      409,
      'ILLEGAL_TRANSITION',
      `Cannot transition order from ${order.status} to ${nextStatus}`
    );
  }

  if (nextStatus === ORDER_STATUS.ACCEPTED && order.paymentStatus !== 'SUCCEEDED') {
    throw new AppError(
      409,
      'PAYMENT_REQUIRED',
      'Order cannot be accepted before payment succeeds'
    );
  }

  if (
    (nextStatus === ORDER_STATUS.ACCEPTED || nextStatus === ORDER_STATUS.READY) &&
    !['restaurant', 'admin'].includes(actorRole)
  ) {
    throw new AppError(403, 'FORBIDDEN', 'Only restaurant or admin can accept or mark ready');
  }

  if (
    nextStatus === ORDER_STATUS.CANCELLED &&
    !['customer', 'restaurant', 'admin'].includes(actorRole)
  ) {
    throw new AppError(403, 'FORBIDDEN', 'Riders cannot cancel orders');
  }

  if (
    (nextStatus === ORDER_STATUS.PICKED_UP || nextStatus === ORDER_STATUS.DELIVERED) &&
    !['rider', 'admin'].includes(actorRole)
  ) {
    throw new AppError(403, 'FORBIDDEN', 'Only rider or admin can mark picked up or delivered');
  }
}
