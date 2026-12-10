import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import maxmind, { type CityResponse, type Reader } from 'maxmind';

// Anonymous visit statistics, stored as DAILY TOTALS only (see the privacy page): for each day, how many
// visits came from each kind of device, system, browser, region, language, plus feature use and total
// time. No IP address, no identifier, nothing that links one visit to another. Rows older than
// KEEP_DAYS are deleted. SQLite file (node:sqlite, built into Node 22).

const KEEP_DAYS = 90;
const FEATURES = new Set(['ride', 'alert', 'offline']);
const MAX_VISIT_S = 4 * 3600; // longer "visits" are tabs left open: counted as this long

let db: DatabaseSync | undefined;
let geo: Reader<CityResponse> | undefined;
let add: ((day: string, key: string, value: string, n: number) => void) | undefined;

const dayFmt = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit' });
const today = () => dayFmt.format(new Date()); // YYYY-MM-DD, Paris time

export async function startStats(file: string, geoFile: string): Promise<void> {
  try {
    mkdirSync(path.dirname(file), { recursive: true });
    db = new DatabaseSync(file);
    db.exec(`CREATE TABLE IF NOT EXISTS daily (
      day TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, n INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (day, key, value))`);
    const upsert = db.prepare(`INSERT INTO daily (day, key, value, n) VALUES (?, ?, ?, ?)
      ON CONFLICT (day, key, value) DO UPDATE SET n = n + excluded.n`);
    add = (day, key, value, n) => void upsert.run(day, key, value.slice(0, 80), n);
    purge();
    setInterval(purge, 6 * 3600_000).unref();
    console.log(`Stats: ${file}`);
  } catch (err) {
    console.error('Stats disabled (database):', err);
    db = undefined;
  }
  try {
    geo = await maxmind.open<CityResponse>(geoFile);
    console.log(`Stats: location database ${geoFile}`);
  } catch {
    console.warn(`Stats: no location database at ${geoFile} (regions not counted)`);
  }
}

function purge(): void {
  if (!db) return;
  const cutoff = new Date(Date.now() - KEEP_DAYS * 86400_000);
  db.prepare('DELETE FROM daily WHERE day < ?').run(dayFmt.format(cutoff));
}

// Device, system and browser from the browser's identity string (User-Agent).
export function describeAgent(ua: string): { device: string; os: string; browser: string } {
  const ipad = /iPad/.test(ua) || (/Macintosh/.test(ua) && /Mobile\//.test(ua));
  const device = ipad || /Tablet|SM-T|Tab\b/.test(ua) ? 'tablet' : /iPhone|Mobi|Android/.test(ua) ? 'phone' : 'computer';
  let os = 'Other';
  let m: RegExpExecArray | null;
  if ((m = /(?:iPhone|CPU) OS (\d+)/.exec(ua))) os = `${ipad ? 'iPadOS' : 'iOS'} ${m[1]}`;
  else if (ipad) os = 'iPadOS';
  else if ((m = /Android (\d+)/.exec(ua))) os = `Android ${m[1]}`;
  else if (/Windows/.test(ua)) os = 'Windows';
  else if (/Mac OS X|Macintosh/.test(ua)) os = 'macOS';
  else if (/CrOS/.test(ua)) os = 'ChromeOS';
  else if (/Linux/.test(ua)) os = 'Linux';
  const browser = /SamsungBrowser/.test(ua) ? 'Samsung Internet'
    : /Edg\//.test(ua) ? 'Edge'
    : /OPR\/|Opera/.test(ua) ? 'Opera'
    : /Firefox|FxiOS/.test(ua) ? 'Firefox'
    : /Chrome|CriOS/.test(ua) ? 'Chrome'
    : /Safari/.test(ua) ? 'Safari'
    : 'Other';
  return { device, os, browser };
}

// Country and region of an IP address. The address itself is not kept.
function place(ip: string): { country: string; region: string } {
  const r = geo && maxmind.validate(ip) ? geo.get(ip) : null;
  const country = r?.country?.iso_code ?? 'unknown';
  const region = r?.subdivisions?.[0]?.names?.en ?? 'unknown';
  return { country, region: country === 'unknown' ? 'unknown' : `${country} · ${region}` };
}

// A page load (the map opened).
export function countVisit(ip: string, ua: string, lang: string, net: string | undefined): void {
  if (!add) return;
  const day = today();
  const a = describeAgent(ua);
  const p = place(ip);
  add(day, 'visits', 'all', 1);
  add(day, 'device', a.device, 1);
  add(day, 'os', a.os, 1);
  add(day, 'browser', a.browser, 1);
  add(day, 'country', p.country, 1);
  add(day, 'region', p.region, 1);
  add(day, 'lang', lang === 'fr' || lang === 'en' ? lang : 'other', 1);
  if (net) add(day, 'net', /^(wifi|cellular|ethernet|none|bluetooth|wimax|other|unknown)$/.test(net) ? net : 'other', 1);
}

// Seconds the map was on screen since the last report (sent when the page is hidden or closed).
// `first`: the visit's first report, so the average is per visit, not per report.
export function countDuration(seconds: number, first: boolean): void {
  if (!add || !Number.isFinite(seconds) || seconds < 0) return;
  const day = today();
  add(day, 'time', 'seconds', Math.round(Math.min(seconds, MAX_VISIT_S)));
  if (first) add(day, 'time', 'visits', 1);
}

// Feature used (ride along, stop alert, save for offline).
export function countFeature(name: string): void {
  if (add && FEATURES.has(name)) add(today(), 'feature', name, 1);
}

// Totals for the last `days` days, for the admin dashboard.
export function statsSummary(days: number): { days: string[]; rows: { day: string; key: string; value: string; n: number }[] } {
  if (!db) return { days: [], rows: [] };
  const from = dayFmt.format(new Date(Date.now() - (days - 1) * 86400_000));
  const rows = db.prepare('SELECT day, key, value, n FROM daily WHERE day >= ? ORDER BY day').all(from) as {
    day: string; key: string; value: string; n: number;
  }[];
  const list: string[] = [];
  for (let i = days - 1; i >= 0; i--) list.push(dayFmt.format(new Date(Date.now() - i * 86400_000)));
  return { days: list, rows };
}

export const statsEnabled = (): boolean => !!db;
