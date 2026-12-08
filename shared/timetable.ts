// Compact timetable of one service day (GET /api/timetable?date=YYYYMMDD), used by timetable mode
// and saved on the device for use without internet. Built by server/export.ts, read by web/offline.ts.
//
// Times are seconds after midnight of that day (Orléans time; past 24 h for trips running after
// midnight, negative-free), distances metres along the trip's route line (data/routes.geojson).
// To keep it small, per-stop numbers are stored as differences:
//   arr: [first arrival, then time from previous departure to this arrival, ...]
//   dwell: [departure - arrival at each stop]
//   dist: [first distance, then distance from previous stop, ...]

export type CompactTrip = [
  tripId: string,
  line: string, // route_short_name, e.g. "A", "11"
  shapeId: string,
  stops: number[], // indexes into stops[]
  arr: number[],
  dwell: number[],
  dist: number[],
];

export type CompactTimetable = {
  v: 1;
  date: string; // YYYYMMDD
  midnight: number; // unix seconds of 00:00 that day in Orléans
  stops: [id: string, name: string, lat: number, lon: number][];
  trips: CompactTrip[];
};

// Expanded form used by the browser.
export type TimetableTrip = {
  id: string;
  line: string;
  shapeId: string;
  stops: number[];
  arr: number[]; // absolute seconds after midnight
  dep: number[];
  dist: number[]; // absolute metres
};

export function expandTrip([id, line, shapeId, stops, arrD, dwell, distD]: CompactTrip): TimetableTrip {
  const arr: number[] = [];
  const dep: number[] = [];
  const dist: number[] = [];
  for (let i = 0; i < stops.length; i++) {
    arr.push(i === 0 ? arrD[0] : dep[i - 1] + arrD[i]);
    dep.push(arr[i] + dwell[i]);
    dist.push(i === 0 ? distD[0] : dist[i - 1] + distD[i]);
  }
  return { id, line, shapeId, stops, arr, dep, dist };
}
