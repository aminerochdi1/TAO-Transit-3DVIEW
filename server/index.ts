import http from 'node:http';
import path from 'node:path';
import express from 'express';
import { getBoundary } from './boundary.js';
import { departures, startLive, vehicles } from './live.js';

// Run from the src/ folder (npm scripts do this).
const ROOT = process.cwd();
const DATA_DIR = process.env.DATA_DIR ?? path.resolve(ROOT, '..', 'data');
const GTFS_DIR = process.env.GTFS_DIR ?? path.resolve(ROOT, '..', 'gtfs');
const PORT = Number(process.env.PORT ?? 3000);
const isProd = process.env.NODE_ENV === 'production';

const app = express();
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

// Live vehicles (polled from the TAO GTFS-RT feeds by the server).
app.get('/api/vehicles', (_req, res) => {
  res.set('Cache-Control', 'no-store').json(vehicles());
});

// Next departures at a stop (timetable + real-time delays) and the lines serving it.
app.get('/api/stops/:id/departures', (req, res) => {
  const answer = departures(req.params.id);
  if (!answer) return void res.status(404).json({ error: 'unknown stop' });
  res.set('Cache-Control', 'no-store').json(answer);
});

void startLive(GTFS_DIR, path.join(DATA_DIR, 'routes.geojson'));

// Prepared map data (PMTiles, GeoJSON). express.static supports HTTP Range requests, needed by PMTiles.
app.use('/data', express.static(DATA_DIR));
app.use('/data', (req, res) => {
  // Map tiles that do not exist are empty areas, not errors: 204 keeps the map console clean.
  res.status(req.path.endsWith('.pbf') ? 204 : 404).end();
});

// Web frontend: Vite middleware with hot reload in dev, built files in production.
if (isProd) {
  const webDir = path.join(ROOT, 'dist', 'web');
  app.use(express.static(webDir));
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
