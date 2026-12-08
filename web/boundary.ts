import type { MapLibreMap } from 'maplibre-gl';
import { BOUNDARY } from '../shared/config';

type Ring = [number, number][];
type BoundaryFeature = {
  type: 'Feature';
  geometry: { type: 'Polygon'; coordinates: Ring[] } | { type: 'MultiPolygon'; coordinates: Ring[][] };
};

// Whole world as the outer ring; the métropole outline(s) become holes.
const WORLD: Ring = [
  [-180, -85],
  [180, -85],
  [180, 85],
  [-180, 85],
  [-180, -85],
];

function outerRings(f: BoundaryFeature): Ring[] {
  return f.geometry.type === 'Polygon'
    ? [f.geometry.coordinates[0]]
    : f.geometry.coordinates.map((poly) => poly[0]);
}

function bbox(rings: Ring[]): [number, number, number, number] {
  let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
  for (const ring of rings) {
    for (const [x, y] of ring) {
      w = Math.min(w, x); s = Math.min(s, y); e = Math.max(e, x); n = Math.max(n, y);
    }
  }
  return [w, s, e, n];
}

/**
 * Locks the camera to Orléans Métropole and dims everything outside it.
 * Resolves with the bounds used, or null if the outline could not be loaded.
 */
export async function lockToBoundary(map: MapLibreMap): Promise<[number, number, number, number] | null> {
  let feature: BoundaryFeature;
  try {
    const res = await fetch('/api/boundary');
    if (!res.ok) throw new Error(String(res.status));
    feature = (await res.json()) as BoundaryFeature;
  } catch (err) {
    console.warn('Orléans Métropole outline unavailable, view not locked', err);
    return null;
  }

  const rings = outerRings(feature);
  const [w, s, e, n] = bbox(rings);
  const m = BOUNDARY.boundsMargin;
  map.setMaxBounds([[w - m, s - m], [e + m, n + m]]);
  map.setMinZoom(BOUNDARY.minZoom);

  const addLayers = () => {
    if (map.getSource('boundary-mask')) return;
    map.addSource('boundary-mask', {
      type: 'geojson',
      data: { type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [WORLD, ...rings] } },
    });
    map.addSource('boundary', { type: 'geojson', data: feature as never });
    map.addLayer({
      id: 'boundary-mask',
      type: 'fill',
      source: 'boundary-mask',
      paint: { 'fill-color': '#000000', 'fill-opacity': 0.6 },
    });
    map.addLayer({
      id: 'boundary-line',
      type: 'line',
      source: 'boundary',
      paint: { 'line-color': '#8ab4f8', 'line-width': 1.5, 'line-opacity': 0.8 },
    });
  };

  if (map.isStyleLoaded()) addLayers();
  else map.once('load', addLayers);

  return [w, s, e, n];
}

// The dimmed outside and the outline are flat layers: drawn above the 3D buildings they would paint over
// them, which shows as a dark band across the view near the horizon when the camera is tilted low.
// Call once the other layers exist: moves both just under the horizon haze (or the transit lines).
export function placeBoundaryUnder3d(map: MapLibreMap): void {
  const before = ['horizon-haze', 'tao-bus-casing', 'tao-buildings'].find((id) => map.getLayer(id));
  if (!before) return;
  for (const id of ['boundary-mask', 'boundary-line']) if (map.getLayer(id)) map.moveLayer(id, before);
}
