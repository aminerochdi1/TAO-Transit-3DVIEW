// Shapes of the live API answers, shared by the server and the web frontend.

export type LiveVehicle = {
  id: string;
  tripId?: string;
  // Route line (shape_id in data/routes.geojson) and timeline of [unix seconds, metres along it]:
  // where the vehicle is and will be at its next stops (arrive, wait, leave). Absent if not matched.
  shapeId?: string;
  frames?: [number, number][];
  nextStops?: { name: string; dist: number }[]; // stops ahead, metres along the same line
  lat: number;
  lon: number;
  bearing?: number;
  speed?: number; // m/s from the GPS, when TAO sends it
  line: string;
  mode: 'tram' | 'bus';
  color: string;
  destination?: string;
  delay?: number; // seconds, from trip-updates
  timestamp?: number; // unix seconds of the GPS fix
};

// GET /api/vehicles (and each message of /api/vehicles/stream, as { now, data })
export type VehiclesResponse = {
  now?: number; // ms, server clock when sent (added by the browser from the message or the X-Server-Time header)
  source?: 'live' | 'timetable'; // set by the browser: timetable = positions from the timetable alone
  feedTime?: number; // unix seconds, feed header timestamp
  error?: string;
  vehicles: LiveVehicle[];
};

export type Departure = {
  tripId: string;
  line: string;
  color: string;
  textColor: string;
  mode: 'tram' | 'bus';
  destination: string;
  time: number; // ms, expected (real time when known)
  scheduled: number; // ms, timetable
  realtime: boolean;
};

// One side of a stop: a platform or one side of the street, with its own departures.
export type StopSide = {
  stopId: string;
  name: string; // platform name, e.g. "Gare d'Orléans - Quai D"
  lat: number;
  lon: number;
  towards: string[]; // main destinations from this side today, most frequent first
  lines: string[];
  departures: Departure[];
};

// GET /api/stops/:id/departures
export type StopDepartures = {
  stop: { id: string; name: string };
  lines: { ref: string; color: string; textColor: string; mode: 'tram' | 'bus' }[];
  sides: StopSide[];
  timetableReady: boolean;
  realtimeAt?: number; // ms, when trip-updates were last read
};

// One message of GET /api/vehicles/stream (event "vehicles").
export type VehiclesMessage = { now: number; data: VehiclesResponse };

// Every stop of one trip, for the ride-along panel (/api/trips/:id, or the timetable offline).
// time: expected departure (arrival at the last stop), in ms; realtime when TAO gave a prediction.
export type TripStopInfo = { name: string; dist: number; time: number; scheduled: number; realtime: boolean };
export type TripDetails = { tripId: string; stops: TripStopInfo[] };
