import { describe, expect, it } from 'vitest';
import { ORDER_STATUS, validateTransition } from '../src/services/orderStateMachine.js';
import { estimateEtaMinutes, estimateOrderEtaMinutes, haversineKm } from '../src/utils/geo.js';

describe('Order State Machine', () => {
  it('allows PLACED -> ACCEPTED when payment succeeded', () => {
    const order = { status: ORDER_STATUS.PLACED, paymentStatus: 'SUCCEEDED' };
    expect(() => validateTransition(order, ORDER_STATUS.ACCEPTED, 'restaurant')).not.toThrow();
  });

  it('rejects PLACED -> ACCEPTED when payment is pending', () => {
    const order = { status: ORDER_STATUS.PLACED, paymentStatus: 'PENDING' };
    expect(() => validateTransition(order, ORDER_STATUS.ACCEPTED, 'restaurant')).toThrow(
      /payment succeeds/i
    );
  });

  it('rejects illegal transition PLACED -> DELIVERED', () => {
    const order = { status: ORDER_STATUS.PLACED, paymentStatus: 'SUCCEEDED' };
    expect(() => validateTransition(order, ORDER_STATUS.DELIVERED, 'admin')).toThrow(
      /Cannot transition/i
    );
  });

  it('rejects customer marking order READY', () => {
    const order = { status: ORDER_STATUS.ACCEPTED, paymentStatus: 'SUCCEEDED' };
    expect(() => validateTransition(order, ORDER_STATUS.READY, 'customer')).toThrow(
      /Only restaurant or admin/i
    );
  });
});

describe('Geo & ETA', () => {
  it('computes reasonable haversine distance and ETA', () => {
    const km = haversineKm(12.9716, 77.5946, 12.9352, 77.6245);
    expect(km).toBeGreaterThan(4);
    expect(km).toBeLessThan(7);

    const eta = estimateEtaMinutes(12.9716, 77.5946, 12.9352, 77.6245);
    expect(eta).toBeGreaterThanOrEqual(10);
    expect(eta).toBeLessThanOrEqual(20);
  });

  it('computes multi-leg ETA including prep time and rider->restaurant->customer legs', () => {
    const restaurant = { lat: 12.9716, lng: 77.5946 };
    const rider = { lat: 12.9816, lng: 77.5946 };
    const order = {
      status: 'ACCEPTED',
      deliveryLat: 12.9352,
      deliveryLng: 77.6245,
      createdAt: new Date(),
    };
    const acceptedEta = estimateOrderEtaMinutes(order, rider, restaurant);
    const pickedUpEta = estimateOrderEtaMinutes(
      { ...order, status: 'PICKED_UP' },
      rider,
      restaurant
    );
    expect(acceptedEta).toBeGreaterThan(pickedUpEta);
    expect(
      estimateOrderEtaMinutes({ ...order, status: 'DELIVERED' }, rider, restaurant)
    ).toBe(0);
  });
});
