// How stops are grouped into one place (used by the server and the search bar).
// Platforms of a station have their own name suffix ("Gare d'Orléans - Quai D"); a place is the base name.
export const stopBaseName = (name: string): string => name.replace(/\s+-\s+Quai\s+.+$/i, '').trim();

// Stops with the same base name within this distance are one place: both sides of the street, all platforms.
export const STOP_GROUP_M = 300;

export function distanceM(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const kx = 111_320 * Math.cos((a.lat * Math.PI) / 180);
  return Math.hypot((a.lon - b.lon) * kx, (a.lat - b.lat) * 110_540);
}
