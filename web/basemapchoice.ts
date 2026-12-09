// Which base map this visit uses, decided once at start: Mapbox when online, the free Dark Matter map
// (the one saved for offline use) when not. Fonts differ: each map serves its own set.
export const USE_MAPBOX = navigator.onLine;

// Label font for our own layers (stop names, line numbers, landmarks, vehicle labels).
// Mapbox has no "Noto Sans"; Dark Matter has no "Arial Unicode MS".
export const LABEL_FONT = USE_MAPBOX
  ? ['Metropolis Regular', 'Arial Unicode MS Regular']
  : ['Metropolis Regular', 'Noto Sans Regular'];
