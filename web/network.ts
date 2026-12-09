import type { ExpressionSpecification, Map as MapboxMap } from 'mapbox-gl';
import { LABEL_FONT } from './basemapchoice';
import { polyline, type Polyline } from '../shared/geo';
import { BUILDINGS_LAYER, FIRST_LAYER_ABOVE_BUILDINGS } from './buildings';

// TAO network layers from data/routes.geojson and data/stops.geojson (built by scripts/build_network.py).

const FONT = LABEL_FONT;
const CASING = '#0b0d12';

const byZoom = (z10: number, z14: number, z17: number): ExpressionSpecification =>
  ['interpolate', ['linear'], ['zoom'], 10, z10, 14, z14, 17, z17];

type RouteProps = {
  shape_id: string;
  ref: string; name: string; mode: 'tram' | 'bus'; color: string; display_color: string; text_color: string; terminus: string;
};
type RoutesCollection = {
  type: 'FeatureCollection';
  features: { properties: RouteProps; geometry: { coordinates: [number, number][] } }[];
};

// One TAO line (all its route variants together).
export type LineInfo = {
  ref: string; name: string; mode: 'tram' | 'bus'; color: string; displayColor: string; textColor: string; termini: string[];
};

export type NetworkSummary = {
  trams: { ref: string; color: string; textColor: string }[];
  busLines: number;
  lines: LineInfo[]; // trams first, then buses in number order
};

// Filled when the network loads; used by the line filter and the info popups.
export const LINES = new Map<string, LineInfo>();
// Route lines by shape_id: live vehicles move along them (see vehicles.ts).
export const SHAPES = new Map<string, Polyline>();

// Network layers that draw lines, and their own filter (the line filter adds to it).
export const LINE_LAYERS: Record<string, ExpressionSpecification | undefined> = {
  'tao-bus-casing': ['==', ['get', 'mode'], 'bus'],
  'tao-bus': ['==', ['get', 'mode'], 'bus'],
  'tao-tram-casing': ['==', ['get', 'mode'], 'tram'],
  'tao-tram': ['==', ['get', 'mode'], 'tram'],
  'tao-route-labels': undefined,
};
export const STOP_LAYERS = ['tao-stops', 'tao-stop-labels'];

export const compareLines = (a: { ref: string; mode: string }, b: { ref: string; mode: string }): number =>
  a.mode === b.mode ? a.ref.localeCompare(b.ref, 'fr', { numeric: true }) : a.mode === 'tram' ? -1 : 1;

function summarize(routes: RoutesCollection): NetworkSummary {
  for (const { properties: p, geometry } of routes.features) {
    SHAPES.set(p.shape_id, polyline(geometry.coordinates));
    let line = LINES.get(p.ref);
    if (!line) {
      line = { ref: p.ref, name: p.name, mode: p.mode, color: p.color, displayColor: p.display_color, textColor: p.text_color, termini: [] };
      LINES.set(p.ref, line);
    }
    if (p.terminus && !line.termini.includes(p.terminus)) line.termini.push(p.terminus);
  }
  const lines = [...LINES.values()].sort(compareLines);
  return {
    trams: lines.filter((l) => l.mode === 'tram').map((l) => ({ ref: l.ref, color: l.color, textColor: l.textColor })),
    busLines: lines.filter((l) => l.mode === 'bus').length,
    lines,
  };
}

export async function addNetwork(map: MapboxMap): Promise<NetworkSummary> {
  const res = await fetch('/data/routes.geojson');
  if (!res.ok) throw new Error(`routes.geojson: ${res.status} (run scripts/build_network.py)`);
  const routes = (await res.json()) as RoutesCollection;

  await new Promise<void>((resolve) => {
    const add = () => {
      if (map.getSource('tao-routes')) return resolve();

      map.addSource('tao-routes', { type: 'geojson', data: routes as never });
      // Mapbox loads GeoJSON URLs in a worker, which needs an absolute URL.
      map.addSource('tao-stops', { type: 'geojson', data: new URL('/data/stops.geojson', location.href).href });

      const lineLayout = { 'line-join': 'round', 'line-cap': 'round' } as const;

      // Buses: dark casing so lines stay readable where they cross, then the line colour.
      map.addLayer({
        id: 'tao-bus-casing',
        type: 'line',
        source: 'tao-routes',
        filter: LINE_LAYERS['tao-bus-casing'],
        layout: lineLayout,
        paint: { 'line-color': CASING, 'line-width': byZoom(2.5, 5, 9) },
      });
      map.addLayer({
        id: 'tao-bus',
        type: 'line',
        source: 'tao-routes',
        filter: LINE_LAYERS['tao-bus'],
        // Busiest variants drawn on top.
        layout: { ...lineLayout, 'line-sort-key': ['get', 'trips'] },
        paint: { 'line-color': ['get', 'display_color'], 'line-width': byZoom(1, 2.5, 5) },
      });

      // Trams on top of buses, thicker.
      map.addLayer({
        id: 'tao-tram-casing',
        type: 'line',
        source: 'tao-routes',
        filter: LINE_LAYERS['tao-tram-casing'],
        layout: lineLayout,
        paint: { 'line-color': CASING, 'line-width': byZoom(4.5, 8, 14) },
      });
      map.addLayer({
        id: 'tao-tram',
        type: 'line',
        source: 'tao-routes',
        filter: LINE_LAYERS['tao-tram'],
        layout: { ...lineLayout, 'line-sort-key': ['get', 'trips'] },
        paint: { 'line-color': ['get', 'display_color'], 'line-width': byZoom(2.5, 5, 9) },
      });

      // Line numbers along the routes.
      map.addLayer({
        id: 'tao-route-labels',
        type: 'symbol',
        source: 'tao-routes',
        minzoom: 13.5,
        // Labels are flat symbols drawn over everything, including the 3D trams and buses (shown from
        // zoom 15.5): stop drawing them once zoomed in that far, where the lines are easy to follow anyway.
        maxzoom: 16,
        layout: {
          'symbol-placement': 'line',
          'symbol-spacing': 350,
          'symbol-sort-key': ['-', 0, ['get', 'trips']],
          'text-field': ['get', 'ref'],
          'text-font': FONT,
          'text-size': 11,
          'text-keep-upright': true,
        },
        paint: {
          'text-color': '#ffffff',
          'text-halo-color': ['get', 'display_color'],
          'text-halo-width': 2,
        },
      });

      // Stops: dots from zoom 13, tram stops larger.
      map.addLayer({
        id: 'tao-stops',
        type: 'circle',
        source: 'tao-stops',
        minzoom: 13,
        paint: {
          'circle-radius': [
            'interpolate', ['linear'], ['zoom'],
            13, ['case', ['get', 'tram'], 3, 1.8],
            17, ['case', ['get', 'tram'], 7, 4.5],
          ],
          'circle-color': '#f2f3f5',
          'circle-stroke-color': CASING,
          'circle-stroke-width': 1,
        },
      });

      // Stop names when zoomed in.
      map.addLayer({
        id: 'tao-stop-labels',
        type: 'symbol',
        source: 'tao-stops',
        minzoom: 15.5,
        layout: {
          'text-field': ['get', 'name'],
          'text-font': FONT,
          'text-size': 11,
          'text-anchor': 'top',
          'text-offset': [0, 0.8],
          'text-optional': true,
          'symbol-sort-key': ['case', ['get', 'tram'], 0, 1],
        },
        paint: {
          'text-color': '#d0d4dc',
          'text-halo-color': CASING,
          'text-halo-width': 1.2,
        },
      });

      // Buildings go between the lines and the labels/stops (they were added first, below everything).
      if (map.getLayer(BUILDINGS_LAYER)) map.moveLayer(BUILDINGS_LAYER, FIRST_LAYER_ABOVE_BUILDINGS);

      resolve();
    };

    if (map.isStyleLoaded()) add();
    else map.once('load', add);
  });

  return summarize(routes);
}
