const EARTH_RADIUS_KM = 6371;

export function haversineKm(lat1, lng1, lat2, lng2) {
  const toRad = (deg) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.sqrt(a));
}

export function estimateEtaMinutes(lat1, lng1, lat2, lng2, speedKmh = 25) {
  if (lat1 == null || lng1 == null || lat2 == null || lng2 == null) return null;
  const km = haversineKm(lat1, lng1, lat2, lng2);
  return Math.max(1, Math.ceil((km / speedKmh) * 60));
}
