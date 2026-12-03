import type { ExpressionSpecification, MapLibreMap } from 'maplibre-gl';
import { BUILDINGS_LAYER, FIRST_LAYER_ABOVE_BUILDINGS } from './buildings';

// TAO network layers from data/routes.geojson and data/stops.geojson (built by scripts/build_network.py).

const FONT = ['Metropolis Regular', 'Noto Sans Regular'];
const CASING = '#0b0d12';

const byZoom = (z10: number, z14: number, z17: number): ExpressionSpecification =>
  ['interpolate', ['linear'], ['zoom'], 10, z10, 14, z14, 17, z17];

type RouteProps = { ref: string; mode: 'tram' | 'bus'; color: string; text_color: string };
type RoutesCollection = { type: 'FeatureCollection'; features: { properties: RouteProps }[] };

export type NetworkSummary = {
  trams: { ref: string; color: string; textColor: string }[];
  busLines: number;
};

function summarize(routes: RoutesCollection): NetworkSummary {
  const trams = new Map<string, { ref: string; color: string; textColor: string }>();
  const buses = new Set<string>();
  for (const { properties: p } of routes.features) {
    if (p.mode === 'tram') trams.set(p.ref, { ref: p.ref, color: p.color, textColor: p.text_color });
    else buses.add(p.ref);
  }
  return {
    trams: [...trams.values()].sort((a, b) => a.ref.localeCompare(b.ref)),
    busLines: buses.size,
  };
}

export async function addNetwork(map: MapLibreMap): Promise<NetworkSummary> {
  const res = await fetch('/data/routes.geojson');
  if (!res.ok) throw new Error(`routes.geojson: ${res.status} (run scripts/build_network.py)`);
  const routes = (await res.json()) as RoutesCollection;

  await new Promise<void>((resolve) => {
    const add = () => {
      if (map.getSource('tao-routes')) return resolve();

      map.addSource('tao-routes', { type: 'geojson', data: routes as never });
      // MapLibre loads GeoJSON URLs in a worker, which needs an absolute URL.
      map.addSource('tao-stops', { type: 'geojson', data: new URL('/data/stops.geojson', location.href).href });

      const lineLayout = { 'line-join': 'round', 'line-cap': 'round' } as const;

      // Buses: dark casing so lines stay readable where they cross, then the line colour.
      map.addLayer({
        id: 'tao-bus-casing',
        type: 'line',
        source: 'tao-routes',
        filter: ['==', ['get', 'mode'], 'bus'],
        layout: lineLayout,
        paint: { 'line-color': CASING, 'line-width': byZoom(2.5, 5, 9) },
      });
      map.addLayer({
        id: 'tao-bus',
        type: 'line',
        source: 'tao-routes',
        filter: ['==', ['get', 'mode'], 'bus'],
        // Busiest variants drawn on top.
        layout: { ...lineLayout, 'line-sort-key': ['get', 'trips'] },
        paint: { 'line-color': ['get', 'display_color'], 'line-width': byZoom(1, 2.5, 5) },
      });

      // Trams on top of buses, thicker.
      map.addLayer({
        id: 'tao-tram-casing',
        type: 'line',
        source: 'tao-routes',
        filter: ['==', ['get', 'mode'], 'tram'],
        layout: lineLayout,
        paint: { 'line-color': CASING, 'line-width': byZoom(4.5, 8, 14) },
      });
      map.addLayer({
        id: 'tao-tram',
        type: 'line',
        source: 'tao-routes',
        filter: ['==', ['get', 'mode'], 'tram'],
        layout: { ...lineLayout, 'line-sort-key': ['get', 'trips'] },
        paint: { 'line-color': ['get', 'display_color'], 'line-width': byZoom(2.5, 5, 9) },
      });

      // Line numbers along the routes.
      map.addLayer({
        id: 'tao-route-labels',
        type: 'symbol',
        source: 'tao-routes',
        minzoom: 13.5,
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
