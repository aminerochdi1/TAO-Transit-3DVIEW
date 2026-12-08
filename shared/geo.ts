// Distances along route shapes, shared by the server (snapping GPS positions to a route) and the
// browser (drawing a vehicle at a distance along its route). Both use data/routes.geojson, so a
// distance computed on the server lands on the same spot in the browser.

// Local flat projection around Orléans (metres). Error < 0.1% across the métropole.
const LAT0 = 47.9;
export const KX = 111_320 * Math.cos((LAT0 * Math.PI) / 180);
export const KY = 110_540;

export type Polyline = {
  coords: [number, number][]; // [lon, lat]
  cum: number[]; // metres from the start to each point
  length: number;
};

export function polyline(coords: [number, number][]): Polyline {
  const cum = [0];
  for (let i = 1; i < coords.length; i++) {
    const dx = (coords[i][0] - coords[i - 1][0]) * KX;
    const dy = (coords[i][1] - coords[i - 1][1]) * KY;
    cum.push(cum[i - 1] + Math.hypot(dx, dy));
  }
  return { coords, cum, length: cum[cum.length - 1] };
}

// Nearest point of the line to (lon, lat), searching only from `fromDist` metres onwards.
// Returns the distance along the line and how far the point is from it (metres).
export function project(line: Polyline, lon: number, lat: number, fromDist = 0): { dist: number; off: number } {
  let best = { dist: fromDist, off: Infinity };
  const px = lon * KX;
  const py = lat * KY;
  for (let i = 1; i < line.coords.length; i++) {
    if (line.cum[i] < fromDist) continue;
    const ax = line.coords[i - 1][0] * KX;
    const ay = line.coords[i - 1][1] * KY;
    const bx = line.coords[i][0] * KX;
    const by = line.coords[i][1] * KY;
    const len2 = (bx - ax) ** 2 + (by - ay) ** 2;
    let k = len2 ? ((px - ax) * (bx - ax) + (py - ay) * (by - ay)) / len2 : 0;
    k = Math.max(0, Math.min(1, k));
    const dist = line.cum[i - 1] + k * (line.cum[i] - line.cum[i - 1]);
    if (dist < fromDist) continue;
    const off = Math.hypot(ax + k * (bx - ax) - px, ay + k * (by - ay) - py);
    if (off < best.off) best = { dist, off };
  }
  return best;
}

// [lon, lat] at `dist` metres along the line (clamped to its ends).
export function pointAt(line: Polyline, dist: number): [number, number] {
  const d = Math.max(0, Math.min(line.length, dist));
  let lo = 1;
  let hi = line.cum.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (line.cum[mid] < d) lo = mid + 1;
    else hi = mid;
  }
  const i = lo;
  const seg = line.cum[i] - line.cum[i - 1];
  const k = seg ? (d - line.cum[i - 1]) / seg : 0;
  const a = line.coords[i - 1];
  const b = line.coords[i];
  return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k];
}

// Position at time t (seconds) on a timeline of [time, distance] keyframes: linear between keyframes,
// held before the first and after the last. Two keyframes at the same distance = waiting at a stop.
export function distAtTime(frames: [number, number][], t: number): number {
  if (t <= frames[0][0]) return frames[0][1];
  for (let i = 1; i < frames.length; i++) {
    const [t1, d1] = frames[i];
    if (t <= t1) {
      const [t0, d0] = frames[i - 1];
      return t1 > t0 ? d0 + ((d1 - d0) * (t - t0)) / (t1 - t0) : d1;
    }
  }
  return frames[frames.length - 1][1];
}
