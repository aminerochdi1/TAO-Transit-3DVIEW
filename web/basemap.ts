import type { MapLibreMap } from 'maplibre-gl';

type PaintProperty = Parameters<MapLibreMap['setPaintProperty']>[1];
type PaintValue = Parameters<MapLibreMap['setPaintProperty']>[2];

// Colour tweaks on the "Dark Matter" base map (OpenMapTiles schema): blue water, green grass/parks/woods.
// Night tones, so they stay in the dark theme. Layer ids below are those of the Dark Matter style.

const WATER = '#1a3a5c';
const WATERWAY = '#21497a';
const WATER_LABEL = '#7fa6d6';
const GRASS = '#1e3b28';
const PARK = '#22432c';
const WOOD = '#1a3322';

export function styleBasemap(map: MapLibreMap): void {
  const apply = () => {
    const setPaint = (layer: string, prop: PaintProperty, value: PaintValue) => {
      if (map.getLayer(layer)) map.setPaintProperty(layer, prop, value);
    };

    // Water
    setPaint('water', 'fill-color', WATER);
    setPaint('waterway', 'line-color', WATERWAY);
    setPaint('water_name', 'text-color', WATER_LABEL);
    setPaint('water_name', 'text-halo-color', '#0b1626');

    // Parks and woods (the style draws woods with a grey pattern: replace it with a plain fill)
    setPaint('landuse_park', 'fill-color', PARK);
    setPaint('landcover_wood', 'fill-pattern', undefined);
    setPaint('landcover_wood', 'fill-color', WOOD);
    setPaint('landcover_wood', 'fill-opacity', 0.9);

    // Grass and meadows: not drawn by Dark Matter, add them from the same tiles.
    if (!map.getLayer('landcover_grass') && map.getSource('openmaptiles')) {
      map.addLayer(
        {
          id: 'landcover_grass',
          type: 'fill',
          source: 'openmaptiles',
          'source-layer': 'landcover',
          filter: ['in', ['get', 'class'], ['literal', ['grass', 'wetland']]],
          paint: { 'fill-color': GRASS, 'fill-opacity': 0.9 },
        },
        map.getLayer('landuse_park') ? 'landuse_park' : undefined,
      );
    }
  };

  if (map.isStyleLoaded()) apply();
  else map.once('load', apply);
}
