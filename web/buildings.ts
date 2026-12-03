import type { ExpressionSpecification, MapLibreMap } from 'maplibre-gl';

// 3D buildings from data/buildings/{z}/{x}/{y}.pbf (built by scripts/build_buildings.py from IGN BD TOPO).
// Tiles exist for zooms 13-14; MapLibre over-zooms them for closer views.

export const BUILDINGS_LAYER = 'tao-buildings';
// First network layer that must stay above the buildings (line numbers, then stops, stop names).
export const FIRST_LAYER_ABOVE_BUILDINGS = 'tao-route-labels';

// Night palette: cool dark facades, warmer stone for landmarks (churches, castles, towers).
const COLOR: ExpressionSpecification = [
  'case',
  ['==', ['get', 'lm'], 1], '#8a7558',
  ['match', ['get', 'u'],
    'res', '#3a4150',
    'com', '#3f4658',
    'ind', '#353a44',
    'agr', '#353a44',
    'rel', '#6f624f',
    'spo', '#3b4552',
    'ann', '#30353f',
    '#383e4b'],
];

export function addBuildings(map: MapLibreMap): Promise<void> {
  return new Promise((resolve) => {
    const add = () => {
      if (map.getSource('tao-buildings')) return resolve();
      map.addSource('tao-buildings', {
        type: 'vector',
        tiles: [new URL('/data/buildings/{z}/{x}/{y}.pbf', location.href).href.replace(/%7B/g, '{').replace(/%7D/g, '}')],
        minzoom: 13,
        maxzoom: 14,
        attribution: '© IGN BD TOPO',
      });
      // Above the transit lines (buildings hide the lines behind them) but below line numbers,
      // stops and stop names. network.ts applies the same order when it loads after this.
      map.addLayer({
        id: BUILDINGS_LAYER,
        type: 'fill-extrusion',
        source: 'tao-buildings',
        'source-layer': 'buildings',
        minzoom: 13,
        paint: {
          'fill-extrusion-color': COLOR,
          'fill-extrusion-height': ['get', 'h'],
          'fill-extrusion-base': 0,
          // Fade in while zooming from 13 to 14 so buildings do not pop in. Max 0.97, not 1: sky.ts tells
          // the ground edge from buildings by opacity (only the ground is fully opaque).
          'fill-extrusion-opacity': ['interpolate', ['linear'], ['zoom'], 13, 0, 14, 0.97],
          'fill-extrusion-vertical-gradient': true,
        },
      }, map.getLayer(FIRST_LAYER_ABOVE_BUILDINGS) ? FIRST_LAYER_ABOVE_BUILDINGS : undefined);
      resolve();
    };
    if (map.isStyleLoaded()) add();
    else map.once('load', add);
  });
}
