// Constants shared by the server and the web frontend. No imports here.

// Base maps (no API key).
// light: IGN Plan IGN (Géoplateforme). IGN publishes no dark style.
// dark: "Dark Matter" on the OpenMapTiles service run by Etalab (data.gouv.fr), OSM data.
export const BASEMAP_STYLES = {
  light: 'https://data.geopf.fr/annexes/ressources/vectorTiles/styles/PLAN.IGN/standard.json',
  dark: 'https://openmaptiles.geo.data.gouv.fr/styles/dark-matter/style.json',
};
// Free base map used offline (it is the one "Save for offline" copies).
export const BASEMAP_STYLE = BASEMAP_STYLES.dark;

// Online base map: Mapbox Standard at night. Our own 3D buildings (IGN) replace Mapbox's 3D objects.
// The access token is not here: it comes from VITE_MAPBOX_TOKEN in src/.env (not committed), see .env.example.
export const MAPBOX = {
  style: 'mapbox://styles/mapbox/standard',
  config: {
    lightPreset: 'night',
    show3dObjects: false,
    showPointOfInterestLabels: false,
    showTransitLabels: false,
  },
};

// Tilt (3D view). A tilted camera sees far towards the horizon and loads many more map tiles, which
// costs memory and Mapbox requests. MAX_PITCH 0 = flat map only, 85 = full tilt.
export const MAX_PITCH = 85;

// Initial camera: Orléans city centre (Place du Martroi area).
export const ORLEANS_VIEW = {
  center: [1.9093, 47.9025] as [number, number],
  zoom: 15,
  pitch: Math.min(60, MAX_PITCH),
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

// Real-time departure times shown to users are moved this many minutes later: TAO's real-time data reaches
// us late, and without this our times run ahead of TAO's own displays. Shown in the stop popup. 0 = off.
export const REALTIME_OFFSET_MIN = 2;
