import { gzipSync, createGzip, constants as zlib } from 'node:zlib';
import type { Request, Response } from 'express';

// Live vehicles, built once per update and shared by every viewer:
// - GET /api/vehicles/stream (Server-Sent Events): one open connection per map; the server pushes each
//   new update to all of them. No polling, so the request count does not grow with time.
// - GET /api/vehicles: the same data for a single request (fallback), gzip-compressed, with an ETag so
//   an unchanged answer costs a 304 with no body.
// Each message carries the server clock at the time it is sent (vehicle timelines are in server time).

const HEARTBEAT_MS = 25_000; // keeps proxies from closing idle connections
const RETRY_MS = 5_000; // browser reconnect delay after a dropped connection

let json = '';
let gz: Buffer = gzipSync('{}');
let version = 0;
const clients = new Set<(json: string) => void>();

export const viewerCount = (): number => clients.size;

// Called by live.ts whenever the vehicle data is rebuilt. Unchanged data is not sent again.
export function publishVehicles(next: string): void {
  if (next === json) return;
  json = next;
  gz = gzipSync(json);
  version++;
  for (const send of clients) send(json);
}

const withNow = (data: string) => `{"now":${Date.now()},"data":${data}}`;

export function vehiclesOnce(req: Request, res: Response): void {
  const etag = `"v${version}"`;
  res.set({ 'Cache-Control': 'no-cache', ETag: etag, 'X-Server-Time': String(Date.now()), Vary: 'Accept-Encoding' });
  if (req.headers['if-none-match'] === etag) return void res.status(304).end();
  if (/\bgzip\b/.test(String(req.headers['accept-encoding'] ?? ''))) {
    res.set({ 'Content-Encoding': 'gzip', 'Content-Type': 'application/json' }).send(gz);
  } else {
    res.type('application/json').send(json || '{"vehicles":[]}');
  }
}

export function vehiclesStream(req: Request, res: Response): void {
  const gzip = /\bgzip\b/.test(String(req.headers['accept-encoding'] ?? ''));
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no', // nginx: do not hold the stream back
    ...(gzip ? { 'Content-Encoding': 'gzip' } : {}),
  });
  // Compressed stream per viewer, flushed after each message so it arrives at once (~6x smaller).
  const out = gzip ? createGzip({ flush: zlib.Z_SYNC_FLUSH }) : undefined;
  if (out) out.pipe(res);
  const write = (text: string) => (out ? out.write(text) : res.write(text));

  const send = (data: string) => write(`event: vehicles\ndata: ${withNow(data)}\n\n`);
  write(`retry: ${RETRY_MS}\n\n`);
  if (json) send(json);
  clients.add(send);

  const heartbeat = setInterval(() => write(': ping\n\n'), HEARTBEAT_MS);
  req.on('close', () => {
    clearInterval(heartbeat);
    clients.delete(send);
    out?.end();
  });
}
