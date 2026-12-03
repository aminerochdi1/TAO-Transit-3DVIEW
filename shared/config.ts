// Constants shared by the server and the web frontend. No imports here.

// Base maps (no API key).
// light: IGN Plan IGN (Géoplateforme). IGN publishes no dark style.
// dark: "Dark Matter" on the OpenMapTiles service run by Etalab (data.gouv.fr), OSM data.
export const BASEMAP_STYLES = {
  light: 'https://data.geopf.fr/annexes/ressources/vectorTiles/styles/PLAN.IGN/standard.json',
  dark: 'https://openmaptiles.geo.data.gouv.fr/styles/dark-matter/style.json',
};
export const BASEMAP_STYLE = BASEMAP_STYLES.dark;

// Initial camera: Orléans city centre (Place du Martroi area), tilted for 3D.
export const ORLEANS_VIEW = {
  center: [1.9093, 47.9025] as [number, number],
  zoom: 15,
  pitch: 60,
  bearing: -20,
};

// Orléans Métropole (EPCI 244500468): the view is locked to its outline.
export const BOUNDARY = {
  file: 'orleans-metropole.geojson',
  sourceUrl: 'https://geo.api.gouv.fr/epcis/244500468?format=geojson&geometry=contour',
  // Extra margin around the outline the camera may still reach, in degrees (~3 km).
  boundsMargin: 0.03,
  minZoom: 10,
};

// Official TAO real-time feeds (GTFS-RT protobuf). Server-side only: no CORS header, browsers cannot call them.
export const FEEDS = {
  vehiclePositions: 'https://ara-api.enroute.mobi/tao/gtfs/vehicle-positions',
  tripUpdates: 'https://ara-api.enroute.mobi/tao/gtfs/trip-updates',
};
