import type { MapLibreMap } from 'maplibre-gl';
import { attachSkyBackdrop } from './sky';

// Sky (custom panorama behind the map) and the light used to shade 3D buildings (fill-extrusion).
export function applyAtmosphere(map: MapLibreMap, skyEl: HTMLElement): void {
  attachSkyBackdrop(map, skyEl);

  const apply = () => {
    // MapLibre's own sky is a flat gradient: make it transparent so the panorama shows through.
    // The ground/sky join is softened by the #horizon-haze band (see sky.ts).
    map.setSky({
      'sky-color': 'rgba(0, 0, 0, 0)',
      'horizon-color': 'rgba(0, 0, 0, 0)',
      'fog-color': '#2a2c44',
      'sky-horizon-blend': 0,
      'horizon-fog-blend': 0.5,
      'fog-ground-blend': 0.85,
      'atmosphere-blend': 0,
    });

    // Moonlight-like light from the south-west, high in the sky.
    // position = [radial distance, azimuth in degrees (0 = north), polar angle in degrees (0 = overhead)]
    map.setLight({
      anchor: 'map',
      position: [1.5, 210, 40],
      color: '#c9d6ff',
      intensity: 0.45,
    });
  };

  if (map.isStyleLoaded()) apply();
  else map.once('load', apply);
}
