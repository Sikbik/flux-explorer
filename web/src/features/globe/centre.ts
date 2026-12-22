/** Where to look to see a set of places at once. */

const RAD = Math.PI / 180;

export interface Place {
  lat: number;
  lon: number;
}

export interface CentredView extends Place {
  /** 1 frames the planet; a tight cluster is brought a little closer */
  zoom: number;
}

/**
 * The mean direction of the places, and how close to come: places spread over the world are seen from
 * a whole-planet view, places near each other from a little nearer, with the planet still in frame.
 */
export function centreOf(places: readonly Place[]): CentredView | null {
  const first = places[0];
  if (!first) return null;
  let x = 0;
  let y = 0;
  let z = 0;
  for (const { lat, lon } of places) {
    x += Math.cos(lat * RAD) * Math.sin(lon * RAD);
    y += Math.sin(lat * RAD);
    z += Math.cos(lat * RAD) * Math.cos(lon * RAD);
  }
  const length = Math.hypot(x, y, z);
  // Places on opposite sides cancel out; any of them will do.
  if (length < 1e-6) return { lat: first.lat, lon: first.lon, zoom: 1 };
  const together = length / places.length;
  return {
    lat: Math.asin(Math.max(-1, Math.min(1, y / length))) / RAD,
    lon: Math.atan2(x, z) / RAD,
    zoom: 1 + Math.max(0, Math.min(0.35, (together - 0.75) * 1.5)),
  };
}
