const EARTH_RADIUS_KM = 6371;
const DEFAULT_SPEED_KMH = 25;
const DEFAULT_PREP_MINUTES = 10;

export function haversineKm(lat1, lng1, lat2, lng2) {
  const toRad = (deg) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.sqrt(a));
}

export function estimateEtaMinutes(lat1, lng1, lat2, lng2, speedKmh = DEFAULT_SPEED_KMH) {
  if (lat1 == null || lng1 == null || lat2 == null || lng2 == null) return null;
  const km = haversineKm(lat1, lng1, lat2, lng2);
  return Math.max(1, Math.ceil((km / speedKmh) * 60));
}

/**
 * Multi-leg ETA:
 * - DELIVERED / CANCELLED: 0 min
 * - PICKED_UP: rider -> customer
 * - READY: (rider -> restaurant if assigned) + restaurant -> customer
 * - PLACED / ACCEPTED: remaining prep time + (rider -> restaurant if assigned) + restaurant -> customer
 */
export function estimateOrderEtaMinutes(order, rider, restaurant) {
  if (!order) return null;
  if (order.status === 'DELIVERED' || order.status === 'CANCELLED') return 0;

  if (order.status === 'PICKED_UP') {
    if (rider?.lat != null && rider?.lng != null) {
      return estimateEtaMinutes(rider.lat, rider.lng, order.deliveryLat, order.deliveryLng);
    }
    if (restaurant?.lat != null && restaurant?.lng != null) {
      return estimateEtaMinutes(restaurant.lat, restaurant.lng, order.deliveryLat, order.deliveryLng);
    }
    return null;
  }

  let total = 0;

  // Remaining kitchen prep time before READY
  if (order.status === 'PLACED' || order.status === 'ACCEPTED') {
    const elapsedMin = order.createdAt
      ? (Date.now() - new Date(order.createdAt).getTime()) / 60000
      : 0;
    const remainingPrep = Math.max(2, Math.ceil(DEFAULT_PREP_MINUTES - elapsedMin));
    total += remainingPrep;
  }

  // Rider -> restaurant leg
  if (
    rider?.lat != null &&
    rider?.lng != null &&
    restaurant?.lat != null &&
    restaurant?.lng != null
  ) {
    total += estimateEtaMinutes(rider.lat, rider.lng, restaurant.lat, restaurant.lng);
  }

  // Restaurant -> customer leg
  if (restaurant?.lat != null && restaurant?.lng != null) {
    total += estimateEtaMinutes(restaurant.lat, restaurant.lng, order.deliveryLat, order.deliveryLng);
  } else if (rider?.lat != null && rider?.lng != null) {
    total += estimateEtaMinutes(rider.lat, rider.lng, order.deliveryLat, order.deliveryLng);
  }

  return total > 0 ? total : null;
}
