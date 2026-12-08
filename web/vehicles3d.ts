import type { GeoJSONSource, MapLibreMap } from 'maplibre-gl';
import { KX, KY, pointAt, type Polyline } from '../shared/geo';
import { isLineVisible } from './filter';
import { FIRST_LAYER_ABOVE_BUILDINGS } from './buildings';
import { LINES } from './network';

// 3D vehicles, built from stacked MapLibre fill-extrusions so they light and hide behind buildings like
// the rest of the 3D city. Each body section is placed on the route line at its own distance and angle.
// - Trams: an original low-poly model inspired by the Orléans trams (gold body, dark window band, double
//   doors, rubber bellows between 4 sections, rounded noses, roof equipment).
// - Buses: a 12 m low-floor city bus (light body, dark windows, doors on the right, wheels, roof unit).
// No logos or lettering are reproduced. A thin stripe in the line colour tells the lines apart.

export const VEHICLES_3D_LAYER = 'tao-vehicles-3d';
const MIN_ZOOM = 14.5; // fully shown from 15.5; the square icons fade out between 15 and 16

// Dimensions in metres. Real Orléans trams are about 2.4 m wide and 3.3 m tall; length depends on the
// series, 41 m is used for all.
const HALF_W = 1.2;
const SECTIONS = [11.6, 8.0, 8.0, 11.6]; // body lengths, front to back
const BELLOWS = 0.9;
const NOSE = 2.1; // tapered part at each end
const FLOOR = 0.32; // bottom of the body above the rails
const TOP = 3.05; // roof

const C = {
  body: '#d2ad6c',
  skirt: '#6e5a3c',
  glass: '#1d3a3e',
  door: '#17191d',
  bellows: '#3a3d43',
  roofBox: '#8d8f93',
  headlight: '#fff3c4',
  taillight: '#e0332b',
  busBody: '#e6e8ec',
  busSkirt: '#4a4f57',
  tyre: '#141518',
};

type Part = { ring: [number, number][]; b: number; h: number; color: string };

// Part of a section in its own frame: x along the tram (+ = forward), y across (+ = right).
// Rings run clockwise in this frame, which is counter-clockwise on the map (GeoJSON outer-ring order),
// so the extruded walls face outwards and are lit correctly.
const box = (x0: number, x1: number, y0: number, y1: number, b: number, h: number, color: string): Part => ({
  ring: [[x0, y0], [x0, y1], [x1, y1], [x1, y0], [x0, y0]],
  b, h, color,
});

// Footprint of a section with optional rounded noses at the front (+x) and/or back (-x).
function outline(len: number, noseFront: boolean, noseBack: boolean, grow = 0): [number, number][] {
  const w = HALF_W + grow;
  const x1 = len / 2 + grow;
  const x0 = -len / 2 - grow;
  const nose = (xEnd: number, dir: 1 | -1): [number, number][] => {
    // Taper over NOSE metres: full width, then a rounded front at 70% width.
    const xs = [xEnd - dir * NOSE, xEnd - dir * NOSE * 0.45, xEnd - dir * 0.12, xEnd];
    const ws = [w, w * 0.96, w * 0.8, w * 0.62];
    return xs.map((x, i): [number, number] => [x, ws[i]]);
  };
  const right: [number, number][] = [
    ...(noseBack ? nose(x0, -1).reverse() : [[x0, w] as [number, number]]),
    ...(noseFront ? nose(x1, 1) : [[x1, w] as [number, number]]),
  ];
  const left = right.map(([x, y]): [number, number] => [x, -y]).reverse();
  const ring = [...right, ...left];
  return [...ring, ring[0]];
}

// Window and door panels along both sides of a section, from x0 to x1, avoiding nose areas.
function sidePanels(x0: number, x1: number, doors: number[]): Part[] {
  const parts: Part[] = [];
  const out = HALF_W + 0.035;
  const both = (a: number, z: number, b: number, h: number, color: string) => {
    parts.push(box(a, z, HALF_W - 0.01, out, b, h, color), box(a, z, -out, -HALF_W + 0.01, b, h, color));
  };
  const DOOR_W = 1.35;
  const PILLAR = 0.28;
  // Doors (full height, dark).
  for (const d of doors) both(d - DOOR_W / 2, d + DOOR_W / 2, FLOOR + 0.05, 2.38, C.door);
  // Windows between doors, cut into panes by thin pillars.
  const cuts = [x0, ...doors.flatMap((d) => [d - DOOR_W / 2 - PILLAR, d + DOOR_W / 2 + PILLAR]), x1].sort((a, b) => a - b);
  for (let i = 0; i + 1 < cuts.length; i += 2) {
    const a = cuts[i];
    const z = cuts[i + 1];
    const n = Math.max(1, Math.round((z - a) / 1.9));
    const pane = (z - a - PILLAR * (n - 1)) / n;
    if (pane < 0.6) continue;
    for (let k = 0; k < n; k++) {
      const s = a + k * (pane + PILLAR);
      both(s, s + pane, 1.05, 2.36, C.glass);
    }
  }
  return parts;
}

// All parts of one body section. front/back: this section carries the tram's nose on that end.
function sectionParts(len: number, front: boolean, back: boolean, lineColor: string, movingForward: boolean, roofBox: boolean): Part[] {
  const parts: Part[] = [];
  const half = len / 2;
  parts.push({ ring: outline(len, front, back), b: FLOOR, h: TOP, color: C.body });
  parts.push({ ring: outline(len, front, back, 0.03), b: FLOOR - 0.04, h: 0.58, color: C.skirt });
  // Line-colour stripes: one along each side above the skirt, one along the roof (seen from above).
  parts.push({ ring: outline(len, front, back, 0.032), b: 0.6, h: 0.7, color: lineColor });
  parts.push(box(-half + (back ? NOSE : 0.2), half - (front ? NOSE : 0.2), -0.2, 0.2, TOP, TOP + 0.03, lineColor));
  // Side windows and doors, outside the nose areas.
  const x0 = -half + (back ? NOSE + 0.2 : 0.35);
  const x1 = half - (front ? NOSE + 0.2 : 0.35);
  const doors = front ? [x1 - 0.9] : back ? [x0 + 0.9] : [-len * 0.22, len * 0.28];
  parts.push(...sidePanels(x0, x1, doors));
  // Cab ends: big dark windscreen wrapping the nose, lights below it.
  for (const [isEnd, dir] of [[front, 1], [back, -1]] as const) {
    if (!isEnd) continue;
    const ring = outline(len, dir === 1, dir === -1, 0.035).filter(([x]) => dir * x >= half - NOSE - 0.01);
    if (ring.length > 2) parts.push({ ring: [...ring, ring[0]], b: 1.0, h: 2.72, color: C.glass });
    const lit = (dir === 1) === movingForward ? C.headlight : C.taillight;
    const xl = dir * (half + 0.02);
    for (const y of [-0.7, 0.7]) parts.push(box(Math.min(xl, xl - dir * 0.12), Math.max(xl, xl - dir * 0.12), y - 0.14, y + 0.14, 0.62, 0.8, lit));
  }
  if (roofBox) parts.push(box(-1.6, 1.6, -0.75, 0.75, TOP, TOP + 0.38, C.roofBox));
  return parts;
}

export type Vehicle3dState = { id: string; line: string; mode: 'tram' | 'bus'; line3d: Polyline; dist: number };

function toWorld(centre: [number, number], heading: number, ring: [number, number][]): [number, number][] {
  const fx = Math.sin(heading);
  const fy = Math.cos(heading);
  return ring.map(([x, y]): [number, number] => {
    const east = x * fx + y * fy;
    const north = x * fy - y * fx;
    return [centre[0] + east / KX, centre[1] + north / KY];
  });
}

const TRAM_LENGTH = SECTIONS.reduce((a, b) => a + b, 0) + BELLOWS * (SECTIONS.length - 1);

type Feature3d = { type: 'Feature'; properties: { id: string; c: string; b: number; h: number }; geometry: { type: 'Polygon'; coordinates: [number, number][][] } };

export function vehicleFeatures(v: Vehicle3dState): Feature3d[] {
  const features: Feature3d[] = [];
  const lineColor = LINES.get(v.line)?.color ?? (v.mode === 'tram' ? C.body : '#facc15');
  // The front is towards increasing distance (direction of travel); the vehicle is centred on its position.
  let cursor = v.dist + (v.mode === 'tram' ? TRAM_LENGTH : BUS.length) / 2;
  const place = (len: number, parts: Part[]) => {
    const mid = cursor - len / 2;
    const a = pointAt(v.line3d, mid - len / 2);
    const z = pointAt(v.line3d, mid + len / 2);
    const heading = Math.atan2((z[0] - a[0]) * KX, (z[1] - a[1]) * KY);
    const centre = pointAt(v.line3d, mid);
    for (const p of parts) {
      features.push({
        type: 'Feature',
        properties: { id: v.id, c: p.color, b: p.b, h: p.h },
        geometry: { type: 'Polygon', coordinates: [toWorld(centre, heading, p.ring)] },
      });
    }
    cursor -= len;
  };
  if (v.mode === 'bus') {
    place(BUS.length, busParts(lineColor));
    return features;
  }
  SECTIONS.forEach((len, i) => {
    place(len, sectionParts(len, i === 0, i === SECTIONS.length - 1, lineColor, true, i === 1 || i === 2));
    if (i < SECTIONS.length - 1) place(BELLOWS, [box(-BELLOWS / 2, BELLOWS / 2, -HALF_W + 0.12, HALF_W - 0.12, FLOOR + 0.1, TOP - 0.1, C.bellows)]);
  });
  return features;
}

// ---------- Bus: 12 m low-floor city bus ----------
const BUS = { length: 12, halfW: 1.27, floor: 0.3, top: 2.95 };

function busParts(lineColor: string): Part[] {
  const { length: L, halfW: W, floor: F, top: T } = BUS;
  const x0 = -L / 2;
  const x1 = L / 2;
  // Footprint with slightly rounded corners.
  const r = 0.25;
  const body = (g: number): [number, number][] => {
    const w = W + g;
    const a = x0 - g;
    const z = x1 + g;
    const ring: [number, number][] = [
      [a + r, -w], [a, -w + r], [a, w - r], [a + r, w], [z - r, w], [z, w - r], [z, -w + r], [z - r, -w], [a + r, -w],
    ];
    return ring; // clockwise in the local frame (x forward, y right) = counter-clockwise on the map
  };
  const parts: Part[] = [
    { ring: body(0), b: F, h: T, color: C.busBody },
    { ring: body(0.03), b: F - 0.05, h: 0.55, color: C.busSkirt },
    { ring: body(0.032), b: 0.58, h: 0.68, color: lineColor },
    box(x0 + 0.8, x1 - 1.2, -0.2, 0.2, T, T + 0.03, lineColor),
    box(-2.6, 0.9, -0.85, 0.85, T, T + 0.32, C.roofBox), // air-conditioning unit
  ];
  const out = W + 0.035;
  const right = (a: number, z: number, b: number, h: number, color: string) => parts.push(box(a, z, W - 0.01, out, b, h, color));
  const left = (a: number, z: number, b: number, h: number, color: string) => parts.push(box(a, z, -out, -W + 0.01, b, h, color));
  // A run of window panes from a to z, cut by thin pillars.
  const panes = (side: typeof right, a: number, z: number) => {
    const PILLAR = 0.22;
    const n = Math.max(1, Math.round((z - a) / 1.6));
    const pane = (z - a - PILLAR * (n - 1)) / n;
    for (let k = 0; k < n; k++) side(a + k * (pane + PILLAR), a + k * (pane + PILLAR) + pane, 1.05, 2.45, C.glass);
  };
  // Windows: one long band on the left; on the right, cut by the front and middle doors (France: doors on the right).
  const DOOR_W = 1.2;
  const doors = [x1 - 1.35, 0.4];
  panes(left, x0 + 0.4, x1 - 2.2);
  right(doors[0] - DOOR_W / 2, doors[0] + DOOR_W / 2, F + 0.05, 2.5, C.door);
  right(doors[1] - DOOR_W / 2, doors[1] + DOOR_W / 2, F + 0.05, 2.5, C.door);
  panes(right, x0 + 0.4, doors[1] - DOOR_W / 2 - 0.2);
  panes(right, doors[1] + DOOR_W / 2 + 0.2, doors[0] - DOOR_W / 2 - 0.2);
  // Windscreen (front, tall) and rear window (small, high).
  parts.push(box(x1 - 0.05, x1 + 0.04, -W + 0.08, W - 0.08, 0.75, 2.75, C.glass));
  parts.push(box(x0 - 0.04, x0 + 0.05, -W + 0.25, W - 0.25, 1.6, 2.6, C.glass));
  // Lights: white at the front, red at the back.
  for (const y of [-0.9, 0.9]) {
    parts.push(box(x1 + 0.02, x1 + 0.08, y - 0.18, y + 0.18, 0.5, 0.65, C.headlight));
    parts.push(box(x0 - 0.08, x0 - 0.02, y - 0.12, y + 0.12, 0.5, 0.8, C.taillight));
  }
  // Wheels: two axles, slightly outside the body.
  for (const ax of [x1 - 2.6, x0 + 3.2]) {
    right(ax - 0.5, ax + 0.5, 0, 0.95, C.tyre);
    left(ax - 0.5, ax + 0.5, 0, 0.95, C.tyre);
  }
  return parts;
}

export function addVehicles3d(map: MapLibreMap): (vehicles: Vehicle3dState[]) => void {
  map.addSource('tao-vehicles-3d', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  map.addLayer({
    id: VEHICLES_3D_LAYER,
    type: 'fill-extrusion',
    source: 'tao-vehicles-3d',
    minzoom: MIN_ZOOM,
    paint: {
      'fill-extrusion-color': ['get', 'c'],
      'fill-extrusion-base': ['get', 'b'],
      'fill-extrusion-height': ['get', 'h'],
      // Max 0.97 like the buildings: sky.ts treats only fully opaque pixels as ground.
      'fill-extrusion-opacity': ['interpolate', ['linear'], ['zoom'], MIN_ZOOM, 0, MIN_ZOOM + 1, 0.97],
      'fill-extrusion-vertical-gradient': true,
    },
  }, map.getLayer(FIRST_LAYER_ABOVE_BUILDINGS) ? FIRST_LAYER_ABOVE_BUILDINGS : undefined);

  const source = map.getSource('tao-vehicles-3d') as GeoJSONSource;
  let empty = true;
  // Called by vehicles.ts on every redraw with the vehicles' current positions.
  return (vehicles) => {
    if (map.getZoom() < MIN_ZOOM) {
      if (!empty) source.setData({ type: 'FeatureCollection', features: [] });
      empty = true;
      return;
    }
    // Only vehicles in (or just around) the view: a few hundred polygons at most.
    const b = map.getBounds();
    const padLon = (b.getEast() - b.getWest()) * 0.25;
    const padLat = (b.getNorth() - b.getSouth()) * 0.25;
    const visible = vehicles.filter((t) => {
      if (!isLineVisible(t.line)) return false;
      const [lon, lat] = pointAt(t.line3d, t.dist);
      return lon > b.getWest() - padLon && lon < b.getEast() + padLon && lat > b.getSouth() - padLat && lat < b.getNorth() + padLat;
    });
    source.setData({ type: 'FeatureCollection', features: visible.flatMap(vehicleFeatures) });
    empty = visible.length === 0;
  };
}
