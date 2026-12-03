import { GeolocateControl, type MapLibreMap } from 'maplibre-gl';

// "Where am I": live position that keeps updating, with the camera following you.
// Tap the target button to start. Dragging the map pauses following (the dot keeps moving);
// tap the button again to follow again.

// Position updates closer than this are "precise" (GPS). Wi-Fi/IP positions are usually 50 m to several km.
const PRECISE_M = 20;
const APPROX_M = 100;
// Zoom used on the first fix, so you see your street.
const FOLLOW_ZOOM = 17;

export function addLocation(map: MapLibreMap, statusEl: HTMLElement | null): GeolocateControl {
  const geolocate = new GeolocateControl({
    positionOptions: {
      enableHighAccuracy: true, // ask for GPS, not just Wi-Fi/IP
      maximumAge: 0, // never reuse a cached position
      timeout: 20_000,
    },
    trackUserLocation: true,
    showAccuracyCircle: true,
    // Follow by moving the center only: keep the current zoom, tilt and rotation instead of
    // zooming to the accuracy circle on every update.
    zoomToUserAccuracy: false,
    fitBoundsOptions: { linear: true, duration: 800 },
  });
  map.addControl(geolocate, 'top-right');

  let following = false;
  let firstFix = true;
  let last: GeolocationCoordinates | undefined;

  const show = (text: string, error = false) => {
    if (!statusEl) return;
    statusEl.textContent = text;
    statusEl.classList.toggle('error', error);
  };
  const describe = () => {
    if (!last) return;
    const acc = Math.round(last.accuracy);
    const quality = acc <= PRECISE_M ? 'precise' : acc <= APPROX_M ? 'approximate' : 'rough, no GPS';
    const mode = following ? 'Following' : 'Paused, tap ◎ to follow';
    show(`You: ±${acc} m (${quality}) · ${mode} · ${new Date().toLocaleTimeString()}`, acc > APPROX_M);
  };

  geolocate.on('trackuserlocationstart', () => {
    following = true;
    if (last) describe();
    else show('Locating…');
  });
  geolocate.on('trackuserlocationend', () => {
    following = false;
    describe();
  });
  geolocate.on('geolocate', (e) => {
    last = e.coords;
    // Zoom in to street level once, on the first fixes. Repeated on each update until reached, because
    // the control's own follow move (which keeps the current zoom) would otherwise cut the zoom short.
    if (firstFix && following) {
      if (map.getZoom() >= FOLLOW_ZOOM - 0.05) firstFix = false;
      else {
        // Tagged like the control's own camera moves, so it does not pause following.
        map.easeTo({ center: [last.longitude, last.latitude], zoom: FOLLOW_ZOOM, duration: 1000 },
          { geolocateSource: true });
      }
    }
    describe();
  });
  geolocate.on('outofmaxbounds', () => show('You are outside Orléans Métropole', true));
  geolocate.on('error', (e) => {
    // 1 = permission denied, 2 = position unavailable, 3 = timeout
    const code = e.code;
    show(code === 1 ? 'Location blocked: allow it in the browser (and "Precise location" on phones)'
      : code === 3 ? 'Location timed out, still trying…' : 'Location unavailable (no signal)', true);
  });

  return geolocate;
}
