import { gzipSync } from 'node:zlib';
import type { CompactTimetable, CompactTrip } from '../shared/timetable.js';
import { loadTimetable, type Gtfs, type Timetable } from './gtfs.js';
import { tripStopDistances } from './tracks.js';

// Builds the compact timetable of a service day (shared/timetable.ts) for timetable mode and offline use.
// Each day is built once (reading stop_times.txt takes a few seconds) and kept gzip-compressed.
// Days are built one after the other, never in parallel, to keep memory use flat.

const KEEP_DAYS = 9;
const cache = new Map<string, Promise<{ gz: Buffer; bytes: number; trips: number }>>();
let queue: Promise<unknown> = Promise.resolve();

// Unix seconds of 00:00 in Orléans on date (YYYYMMDD): UTC+1 in winter, UTC+2 in summer.
const parisHour = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Paris', hour: '2-digit', hourCycle: 'h23' });
export function parisMidnight(date: string): number {
  const utc = Date.UTC(Number(date.slice(0, 4)), Number(date.slice(4, 6)) - 1, Number(date.slice(6, 8)));
  for (const offsetH of [1, 2, 0]) {
    const t = utc - offsetH * 3600_000;
    if (Number(parisHour.format(new Date(t))) === 0) return t / 1000;
  }
  return utc / 1000 - 3600;
}

function build(gtfs: Gtfs, t: Timetable): CompactTimetable {
  const stopIndex = new Map<string, number>();
  const stops: CompactTimetable['stops'] = [];
  const trips: CompactTrip[] = [];
  for (const [tripId, list] of t.byTrip) {
    const trip = gtfs.trips.get(tripId);
    const route = trip ? gtfs.routes.get(trip.routeId) : undefined;
    const dists = tripStopDistances(gtfs, tripId, list);
    if (!trip || !route || !dists) continue;
    const idx = list.map((s) => {
      let i = stopIndex.get(s.stopId);
      if (i === undefined) {
        const stop = gtfs.stops.get(s.stopId);
        i = stops.length;
        stopIndex.set(s.stopId, i);
        stops.push([s.stopId, stop?.name ?? '', stop?.lat ?? 0, stop?.lon ?? 0]);
      }
      return i;
    });
    trips.push([
      tripId,
      route.ref,
      trip.shapeId,
      idx,
      list.map((s, i) => (i === 0 ? s.arr : s.arr - list[i - 1].dep)),
      list.map((s) => s.dep - s.arr),
      dists.map((d, i) => Math.round(i === 0 ? d : d - dists[i - 1])),
    ]);
  }
  return { v: 1, date: t.date, midnight: parisMidnight(t.date), stops, trips };
}

export function timetableExport(gtfsDir: string, gtfs: Gtfs, date: string, loaded?: Timetable): Promise<{ gz: Buffer; bytes: number; trips: number }> {
  let entry = cache.get(date);
  if (!entry) {
    const job = queue.then(async () => {
      const t = loaded?.date === date ? loaded : await loadTimetable(gtfsDir, gtfs, date);
      const json = JSON.stringify(build(gtfs, t));
      return { gz: gzipSync(json), bytes: json.length, trips: t.byTrip.size };
    });
    queue = job.catch(() => undefined);
    entry = job;
    cache.set(date, entry);
    job.catch(() => cache.delete(date)); // failed: try again next time
    // Keep only the most recent days.
    while (cache.size > KEEP_DAYS) cache.delete(cache.keys().next().value!);
  }
  return entry;
}
