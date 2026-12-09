import type { Map as MapboxMap } from 'mapbox-gl';
import { LABEL_FONT } from './basemapchoice';

// Names of cathedrals, churches, museums and monuments, shown next to their buildings.
// data/landmarks.geojson is built by scripts/build_buildings.py from BD TOPO "zone d'activité ou d'intérêt"
// (one point per place, with h = height of its tallest building).

export const LANDMARK_LABELS_LAYER = 'tao-landmark-labels';

// Call after the style has loaded (main.ts waits for the map 'load' event and the network layers).
export function addLandmarks(map: MapboxMap): void {
  if (map.getSource('tao-landmarks')) return;
  map.addSource('tao-landmarks', {
    type: 'geojson',
    data: new URL('/data/landmarks.geojson', location.href).href,
  });
  // Added after the network layers, so names are on top and win label collisions.
  map.addLayer({
    id: LANDMARK_LABELS_LAYER,
    type: 'symbol',
    source: 'tao-landmarks',
    minzoom: 14,
    layout: {
      'text-field': ['get', 'name'],
      'text-font': LABEL_FONT,
      'text-size': ['interpolate', ['linear'], ['zoom'], 14, 11, 17, 14],
      'text-max-width': 9,
      'text-letter-spacing': 0.02,
      // Beside the building: right of the point first, other sides if that spot is taken.
      'text-variable-anchor': ['left', 'right', 'top', 'bottom'],
      'text-radial-offset': 0.8,
      // Taller landmarks win when names overlap (the cathedral before a chapel).
      'symbol-sort-key': ['-', 0, ['get', 'h']],
    },
    paint: {
      'text-color': ['match', ['get', 'kind'], 'museum', '#cfe0ff', 'monument', '#e8d7ff', '#f0d9b5'],
      'text-halo-color': 'rgba(10, 12, 20, 0.9)',
      'text-halo-width': 1.4,
      'text-halo-blur': 0.4,
    },
  });
}
