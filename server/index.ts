import http from 'node:http';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import express from 'express';
import { getBoundary } from './boundary.js';
import { departures, startLive, timetableFor, tripDetails } from './live.js';
import { vehiclesOnce, vehiclesStream } from './broadcast.js';
import { startFileLogs } from './logger.js';
import { parisNow } from './gtfs.js';

const todayParis = () => parisNow().date;

// Run from the src/ folder (npm scripts do this).
const ROOT = process.cwd();
const DATA_DIR = process.env.DATA_DIR ?? path.resolve(ROOT, '..', 'data');
const GTFS_DIR = process.env.GTFS_DIR ?? path.resolve(ROOT, '..', 'gtfs');
const PORT = Number(process.env.PORT ?? 3000);
const isProd = process.env.NODE_ENV === 'production';

// Server messages also go to logs/YYYY-MM-DD.log (a new file each day, last 7 days kept).
startFileLogs(process.env.LOG_DIR ?? path.resolve(ROOT, '..', 'logs'), Number(process.env.LOG_KEEP_DAYS ?? 7));

const app = express();

// API errors in the log (successful requests are not logged: the map polls every few seconds).
app.use('/api', (req, res, next) => {
  res.on('finish', () => {
    if (res.statusCode >= 400) console.warn(`${req.method} ${req.originalUrl} -> ${res.statusCode}`);
  });
  next();
});
const server = http.createServer(app);

// API
app.get('/api/health', (_req, res) => {
  res.json({ ok: true, time: new Date().toISOString() });
});

app.get('/api/boundary', async (_req, res) => {
  try {
    res.type('application/geo+json').send(await getBoundary(DATA_DIR));
  } catch (err) {
    console.error('Boundary unavailable:', err);
    res.status(503).json({ error: 'boundary unavailable' });
  }
});

// Live vehicles (read from the TAO GTFS-RT feeds by the server, built once per update):
// pushed to every open map over one connection each, or answered once (fallback).
app.get('/api/vehicles/stream', vehiclesStream);
app.get('/api/vehicles', vehiclesOnce);

// Every stop of a trip with its expected time (ride-along panel). Live data: not cached.
app.get('/api/trips/:id', (req, res) => {
  const answer = tripDetails(req.params.id);
  res.set('Cache-Control', 'no-store');
  if (!answer) return void res.status(404).json({ error: 'unknown trip' });
  res.json(answer);
});

// Next departures at a stop (timetable + real-time delays) and the lines serving it.
app.get('/api/stops/:id/departures', (req, res) => {
  const answer = departures(req.params.id);
  if (!answer) return void res.status(404).json({ error: 'unknown stop' });
  res.set('Cache-Control', 'no-store').json(answer);
});

// Timetable of a day (YYYYMMDD, default today) for timetable mode and offline use. Compressed;
// browsers and the offline copy may keep it for an hour before checking again.
app.get('/api/timetable', async (req, res) => {
  const date = typeof req.query.date === 'string' ? req.query.date : todayParis();
  try {
    const t = await timetableFor(date);
    if (!t) return void res.status(404).json({ error: 'no timetable for this date' });
    const etag = `"tt-${date}-${t.bytes}"`;
    res.set({ ETag: etag, 'Cache-Control': 'public, max-age=3600', Vary: 'Accept-Encoding', 'Content-Type': 'application/json' });
    if (req.headers['if-none-match'] === etag) return void res.status(304).end();
    if (/\bgzip\b/.test(String(req.headers['accept-encoding'] ?? ''))) res.set('Content-Encoding', 'gzip').send(t.gz);
    else res.send(gunzipSync(t.gz));
  } catch (err) {
    console.error(`Timetable ${date} not built:`, err);
    res.status(503).json({ error: 'timetable unavailable' });
  }
});

void startLive(GTFS_DIR, path.join(DATA_DIR, 'routes.geojson'));

// Prepared map data (PMTiles, GeoJSON). express.static supports HTTP Range requests, needed by PMTiles.
app.use('/data', express.static(DATA_DIR));
app.use('/data', (req, res) => {
  // Map tiles that do not exist are empty areas, not errors: 204 keeps the map console clean.
  res.status(req.path.endsWith('.pbf') ? 204 : 404).end();
});

// Language in the address: /fr and /en are the app page (the page reads the language from it).
// "/fr/" goes to "/fr" so the page's relative links keep working.
// (Express also matches "/fr" here, so only redirect when the address really ends with "/".)
app.get(['/fr/', '/en/'], (req, res, next) => {
  if (!req.originalUrl.split('?')[0].endsWith('/')) return next();
  res.redirect(302, req.path.replace(/\/+$/, ''));
});

// Web frontend: Vite middleware with hot reload in dev, built files in production.
if (isProd) {
  const webDir = path.join(ROOT, 'dist', 'web');
  app.use(express.static(webDir));
  app.get(['/fr', '/en'], (_req, res) => res.sendFile(path.join(webDir, 'index.html')));
} else {
  const { createServer } = await import('vite');
  const vite = await createServer({
    configFile: path.join(ROOT, 'vite.config.ts'),
    server: { middlewareMode: true, hmr: { server } },
    appType: 'spa',
  });
  app.use(vite.middlewares);
}

server.listen(PORT, () => {
  console.log(`TAO 3D Viewer: http://localhost:${PORT} (${isProd ? 'production' : 'dev'})`);
  console.log(`Map data folder: ${DATA_DIR}`);
});
