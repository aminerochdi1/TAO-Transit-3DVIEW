import type mapboxgl from 'mapbox-gl';
import { USE_MAPBOX } from './basemapchoice';

// Mapbox Standard at night lights every layer with its own (dim) night light. Our flat layers (lines,
// stops, labels, vehicle icons, the dimmed outside) should keep their real colours, so they glow fully;
// 3D layers keep part of the lighting so they still look like volumes.
const GLOW_3D: Record<string, number> = { 'tao-buildings': 0.35, 'tao-vehicles-3d': 0.8 };

type PaintName = Parameters<mapboxgl.Map['setPaintProperty']>[1];

// lit3d = true: our 3D layers (buildings, 3D vehicles) take Mapbox's lighting fully, like the base map.
// Flat layers (lines, stops, labels, vehicle squares) always keep their own colours, readable at night.
export function makeLayersGlow(map: mapboxgl.Map, lit3d = false): void {
  for (const layer of map.getStyle()?.layers ?? []) {
    const id = layer.id;
    // Our layers only: the base map's own layers live inside the Standard import and are not listed here,
    // except on the offline Dark Matter map, where lights are off and this has no effect.
    if (!(id.startsWith('tao-') || id.startsWith('boundary') || id.startsWith('landmark'))) continue;
    const set = (prop: string, value: number) => map.setPaintProperty(id, prop as PaintName, value);
    switch (layer.type) {
      case 'line': set('line-emissive-strength', 1); break;
      case 'fill': set('fill-emissive-strength', 1); break;
      case 'circle': set('circle-emissive-strength', 1); break;
      case 'symbol': set('icon-emissive-strength', 1); set('text-emissive-strength', 1); break;
      case 'fill-extrusion': set('fill-extrusion-emissive-strength', lit3d ? 0 : GLOW_3D[id] ?? 0.5); break;
    }
  }
}

// Night sky with stars. Mapbox Standard sets its own sky for the night preset; this one is for the
// offline Dark Matter map, which has none.
export function applyAtmosphere(map: mapboxgl.Map): void {
  const apply = () => {
    if (USE_MAPBOX) return; // Mapbox Standard: keep its night sky
    map.setFog({
      color: '#2a2c44',
      'high-color': '#141a36',
      'space-color': '#05081a',
      'horizon-blend': 0.08,
      'star-intensity': 0.35,
    });
  };
  if (map.isStyleLoaded()) apply();
  else map.once('load', apply);
}

// Mapbox Standard draws its 3D trees (and other 3D objects) after its "middle" slot. Our tram and bus
// lines and the métropole outline go in that slot, so trees stand on top of the rails instead of the
// rails being painted over them. Our buildings, stops, labels and vehicles stay above everything.
const UNDER_3D_LAYERS = ['boundary-mask', 'boundary-line', 'tao-bus-casing', 'tao-bus', 'tao-tram-casing', 'tao-tram'];

export function placeUnderMapbox3d(map: mapboxgl.Map): void {
  if (!USE_MAPBOX) return; // the offline map has no slots
  for (const id of UNDER_3D_LAYERS) if (map.getLayer(id)) map.setSlot(id, 'middle');
}
