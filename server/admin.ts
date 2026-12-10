import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import express, { type Request, type Response, type NextFunction, type Router } from 'express';
import { checkPassword } from './adminauth.js';
import { viewerCount } from './broadcast.js';
import { vehicles } from './live.js';
import { statsEnabled, statsSummary } from './stats.js';

// Admin dashboard at /admin: server status and the daily visit totals. Login with ADMIN_USER and
// ADMIN_PASSWORD_HASH from .env (npm run admin-password). Without them, /admin answers 404.
// Sessions live in memory (a restart logs out). After 5 wrong passwords from one address, that
// address waits 15 minutes (addresses are kept in memory only, for that time).

const COOKIE = 'tao_admin';
const SESSION_MS = 12 * 3600_000;
const MAX_FAILS = 5;
const LOCK_MS = 15 * 60_000;
const RANGES = [7, 30, 90];

const sessions = new Map<string, number>(); // token -> expiry
const fails = new Map<string, { n: number; until: number }>();

// Visitor address: nginx passes it in X-Real-IP; only trusted when the request comes from nginx itself.
export function clientIp(req: Request): string {
  const direct = req.socket.remoteAddress ?? '';
  const local = direct === '127.0.0.1' || direct === '::1' || direct === '::ffff:127.0.0.1';
  const real = req.headers['x-real-ip'];
  return local && typeof real === 'string' && real ? real : direct.replace(/^::ffff:/, '');
}

const esc = (s: unknown) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function cookieToken(req: Request): string | undefined {
  const m = /(?:^|;\s*)tao_admin=([\w-]+)/.exec(req.headers.cookie ?? '');
  return m?.[1];
}

function loggedIn(req: Request): boolean {
  const token = cookieToken(req);
  const exp = token ? sessions.get(token) : undefined;
  if (!token || !exp) return false;
  if (exp < Date.now()) { sessions.delete(token); return false; }
  return true;
}

const secure = (req: Request) => req.secure || req.headers['x-forwarded-proto'] === 'https';
const setCookie = (req: Request, res: Response, value: string, maxAge: number) =>
  res.setHeader('Set-Cookie', `${COOKIE}=${value}; Path=/admin; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure(req) ? '; Secure' : ''}`);

function page(title: string, body: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow"><title>${esc(title)}</title><style>${CSS}</style></head><body>${body}</body></html>`;
}

function send(res: Response, status: number, html: string): void {
  res.status(status).set({
    'Cache-Control': 'no-store',
    'X-Frame-Options': 'DENY',
    'X-Robots-Tag': 'noindex, nofollow',
    'Content-Security-Policy': `default-src 'none'; style-src 'unsafe-inline'; script-src ${TOGGLE_HASH}; img-src data:; form-action 'self'; frame-ancestors 'none'`,
  }).type('html').send(html);
}

// Show/hide password button. Inline script allowed by its hash in the page's Content-Security-Policy.
const TOGGLE_JS = `document.getElementById('show').addEventListener('click',function(){var i=document.getElementById('pw'),s=i.type==='password';i.type=s?'text':'password';this.textContent=s?'Hide':'Show';this.setAttribute('aria-pressed',String(s));i.focus();});`;
const TOGGLE_HASH = `'sha256-${createHash('sha256').update(TOGGLE_JS).digest('base64')}'`;

function loginPage(message = ''): string {
  return page('TAO 3D admin', `<main class="login"><h1>TAO 3D admin</h1>
${message ? `<p class="err">${esc(message)}</p>` : ''}
<form method="post" action="/admin/login">
<label>User<input name="user" autocomplete="username" required autofocus></label>
<label for="pw">Password</label>
<div class="pw"><input id="pw" name="password" type="password" autocomplete="current-password" required><button type="button" id="show" aria-pressed="false" aria-controls="pw">Show</button></div>
<button type="submit">Log in</button></form><script>${TOGGLE_JS}</script></main>`);
}

export function adminRouter(logDir: string): Router {
  const router = express.Router();
  const user = process.env.ADMIN_USER;
  const hash = process.env.ADMIN_PASSWORD_HASH;
  if (!user || !hash) {
    console.warn('Admin dashboard off: set ADMIN_USER and ADMIN_PASSWORD_HASH in .env (npm run admin-password)');
    router.use((_req, res) => void res.status(404).end());
    return router;
  }

  setInterval(() => {
    const now = Date.now();
    for (const [k, exp] of sessions) if (exp < now) sessions.delete(k);
    for (const [k, f] of fails) if (f.until < now && f.n >= MAX_FAILS) fails.delete(k);
  }, 10 * 60_000).unref();

  router.post('/login', express.urlencoded({ extended: false, limit: '2kb' }), async (req, res) => {
    const ip = clientIp(req);
    const f = fails.get(ip);
    if (f && f.n >= MAX_FAILS && f.until > Date.now()) {
      return send(res, 429, loginPage('Too many attempts. Try again in 15 minutes.'));
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    const okUser = typeof body.user === 'string' && body.user === user;
    const okPass = typeof body.password === 'string' && (await checkPassword(body.password, hash));
    if (!okUser || !okPass) {
      const n = (f && f.until > Date.now() ? f.n : 0) + 1;
      fails.set(ip, { n, until: Date.now() + LOCK_MS });
      console.warn(`Admin login failed (${n}/${MAX_FAILS})`);
      return send(res, 401, loginPage('Wrong user or password.'));
    }
    fails.delete(ip);
    const token = randomBytes(32).toString('base64url');
    sessions.set(token, Date.now() + SESSION_MS);
    setCookie(req, res, token, SESSION_MS / 1000);
    console.log('Admin login');
    res.redirect(303, '/admin');
  });

  router.post('/logout', (req, res) => {
    const token = cookieToken(req);
    if (token) sessions.delete(token);
    setCookie(req, res, '', 0);
    res.redirect(303, '/admin');
  });

  const guard = (req: Request, res: Response, next: NextFunction) => (loggedIn(req) ? next() : send(res, 200, loginPage()));

  router.get('/', guard, async (req, res) => {
    const days = RANGES.includes(Number(req.query.days)) ? Number(req.query.days) : 7;
    send(res, 200, await dashboard(days, logDir));
  });

  router.use((_req, res) => void res.status(404).end());
  return router;
}

// ---------- dashboard ----------

const fmtBytes = (b: number) => (b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : `${Math.round(b / 1e6)} MB`);
const fmtDur = (s: number) => {
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
  return d ? `${d} d ${h} h` : h ? `${h} h ${m} min` : `${m} min`;
};

function lastLogLines(dir: string, n: number): string[] {
  try {
    const files = fs.readdirSync(dir).filter((f) => /^\d{4}-\d{2}-\d{2}\.log$/.test(f)).sort();
    const last = files.at(-1);
    if (!last) return [];
    const fd = fs.openSync(path.join(dir, last), 'r');
    const size = fs.fstatSync(fd).size;
    const len = Math.min(size, 64 * 1024);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, size - len);
    fs.closeSync(fd);
    return buf.toString('utf8').split('\n').filter(Boolean).slice(-n);
  } catch {
    return [];
  }
}

function tile(label: string, value: string, note = ''): string {
  return `<div class="tile"><div class="label">${esc(label)}</div><div class="value">${esc(value)}</div>${note ? `<div class="note">${esc(note)}</div>` : ''}</div>`;
}

function barChart(days: string[], values: number[]): string {
  const W = 760, H = 180, pad = 24;
  const max = Math.max(1, ...values);
  const bw = (W - pad) / days.length;
  const bars = values.map((v, i) => {
    const h = Math.round((v / max) * (H - 30));
    const x = pad + i * bw;
    return `<rect x="${(x + bw * 0.15).toFixed(1)}" y="${H - 18 - h}" width="${(bw * 0.7).toFixed(1)}" height="${h}" rx="2"><title>${esc(days[i])}: ${v}</title></rect>`;
  }).join('');
  const step = Math.ceil(days.length / 10);
  const labels = days.map((d, i) => (i % step === 0 || i === days.length - 1
    ? `<text x="${(pad + i * bw + bw / 2).toFixed(1)}" y="${H - 4}" text-anchor="middle">${esc(d.slice(5))}</text>` : '')).join('');
  return `<svg viewBox="0 0 ${W} ${H}" class="chart" role="img" aria-label="Visits per day">
<line x1="${pad}" y1="${H - 18}" x2="${W}" y2="${H - 18}" class="axis"/>
<text x="0" y="12">${max}</text>${bars}${labels}</svg>`;
}

function breakdown(title: string, totals: Map<string, number>, limit = 10): string {
  const list = [...totals].sort((a, b) => b[1] - a[1]);
  const sum = list.reduce((s, [, n]) => s + n, 0);
  if (!sum) return `<section class="card"><h3>${esc(title)}</h3><p class="muted">No data yet.</p></section>`;
  const shown = list.slice(0, limit);
  const rest = list.slice(limit).reduce((s, [, n]) => s + n, 0);
  if (rest) shown.push(['others', rest]);
  const rows = shown.map(([k, n]) => {
    const pct = (n / sum) * 100;
    return `<tr><td class="k">${esc(k)}</td><td class="bar"><span style="width:${pct.toFixed(1)}%"></span></td><td class="n">${n}</td><td class="p">${pct.toFixed(0)}%</td></tr>`;
  }).join('');
  return `<section class="card"><h3>${esc(title)}</h3><table>${rows}</table></section>`;
}

async function dashboard(days: number, logDir: string): Promise<string> {
  // Live status
  const live = vehicles();
  const feedAge = live.feedTime ? Math.round(Date.now() / 1000 - live.feedTime) : undefined;
  const mem = process.memoryUsage();
  let disk = '';
  try {
    const s = await fs.promises.statfs(process.cwd());
    disk = `${fmtBytes(s.bavail * s.bsize)} free of ${fmtBytes(s.blocks * s.bsize)}`;
  } catch { /* not available */ }
  const load = os.loadavg().map((l) => l.toFixed(2)).join(' / ');

  // Statistics
  const { days: dayList, rows } = statsSummary(days);
  const perDay = new Map(dayList.map((d) => [d, 0]));
  const by = new Map<string, Map<string, number>>();
  let timeSum = 0, timeVisits = 0;
  for (const r of rows) {
    if (r.key === 'visits') perDay.set(r.day, (perDay.get(r.day) ?? 0) + r.n);
    else if (r.key === 'time') { if (r.value === 'seconds') timeSum += r.n; else timeVisits += r.n; }
    else {
      const m = by.get(r.key) ?? new Map<string, number>();
      m.set(r.value, (m.get(r.value) ?? 0) + r.n);
      by.set(r.key, m);
    }
  }
  const visits = [...perDay.values()];
  const total = visits.reduce((a, b) => a + b, 0);
  const avg = timeVisits ? timeSum / timeVisits : 0;
  const get = (k: string) => by.get(k) ?? new Map<string, number>();

  const range = RANGES.map((r) => `<a href="?days=${r}"${r === days ? ' class="on"' : ''}>${r} days</a>`).join('');
  const logs = lastLogLines(logDir, 40).map((l) => `<div class="${/ (ERROR|WARN) /.test(l) ? 'warn' : ''}">${esc(l)}</div>`).join('');

  return page('TAO 3D admin', `<header><h1>TAO 3D admin</h1>
<form method="post" action="/admin/logout"><button>Log out</button></form></header>
<main>
<h2>Now</h2>
<div class="tiles">
${tile('Open maps', String(viewerCount()), 'live connections')}
${tile('Live feed', feedAge === undefined ? 'no data' : `${feedAge} s old`, live.error ? `error: ${live.error}` : `${live.vehicles.length} vehicles`)}
${tile('Server memory', fmtBytes(mem.rss), `heap ${fmtBytes(mem.heapUsed)}`)}
${tile('Load (1/5/15 min)', load, `${os.cpus().length} CPUs`)}
${tile('Disk', disk || 'unknown')}
${tile('Uptime', fmtDur(process.uptime()), `machine ${fmtDur(os.uptime())}`)}
</div>
<h2>Visits <nav class="range">${range}</nav></h2>
${statsEnabled() ? '' : '<p class="err">Statistics database unavailable (see the log).</p>'}
<div class="tiles">
${tile('Visits', String(total), `last ${days} days`)}
${tile('Per day', (total / days).toFixed(1), 'average')}
${tile('Time on the map', !avg ? '-' : avg < 60 ? `${Math.round(avg)} s` : fmtDur(avg), 'average per visit')}
${tile('Ride along', String(get('feature').get('ride') ?? 0), `stop alerts: ${get('feature').get('alert') ?? 0}`)}
</div>
<section class="card">${barChart(dayList, visits)}</section>
<div class="grid">
${breakdown('Device', get('device'))}
${breakdown('System', get('os'))}
${breakdown('Browser', get('browser'))}
${breakdown('Language', get('lang'))}
${breakdown('Country', get('country'))}
${breakdown('Region', get('region'))}
${breakdown('Connection (Android only)', get('net'))}
${breakdown('Features used', get('feature'))}
</div>
<p class="muted">Daily totals only, kept 90 days. No addresses or identifiers are stored. Location: <a href="https://db-ip.com">IP Geolocation by DB-IP</a>.</p>
<h2>Server log (latest)</h2>
<pre class="log">${logs || 'No log lines.'}</pre>
</main>`);
}

const CSS = `
:root{color-scheme:dark;--bg:#0d1117;--card:#161b22;--line:#30363d;--text:#e6edf3;--muted:#8b949e;--accent:#4f9cf9;--warn:#f0883e}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:14px/1.45 system-ui,-apple-system,"Segoe UI",sans-serif}
header{display:flex;justify-content:space-between;align-items:center;padding:12px 20px;border-bottom:1px solid var(--line)}
h1{font-size:18px;margin:0}h2{font-size:15px;margin:28px 0 10px;display:flex;align-items:center;gap:16px}h3{font-size:13px;margin:0 0 8px;color:var(--muted);font-weight:600}
main{max-width:1100px;margin:0 auto;padding:0 20px 40px}
button{background:var(--card);color:var(--text);border:1px solid var(--line);border-radius:6px;padding:6px 12px;font:inherit;cursor:pointer}button:hover{border-color:var(--accent)}
a{color:var(--accent)}.muted{color:var(--muted)}.err{color:var(--warn)}
.tiles{display:grid;grid-template-columns:repeat(auto-fill,minmax(160px,1fr));gap:10px}
.tile,.card{background:var(--card);border:1px solid var(--line);border-radius:8px;padding:12px}
.tile .label{color:var(--muted);font-size:12px}.tile .value{font-size:22px;font-weight:600;margin-top:2px}.tile .note{color:var(--muted);font-size:12px;margin-top:2px;overflow-wrap:anywhere}
.range{display:flex;gap:6px;font-size:12px;font-weight:400}.range a{padding:2px 8px;border:1px solid var(--line);border-radius:12px;text-decoration:none;color:var(--muted)}.range a.on{color:var(--text);border-color:var(--accent)}
.card{margin-top:10px}.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(320px,1fr));gap:10px}.grid .card{margin:0}
.chart{width:100%;height:auto;display:block}.chart rect{fill:var(--accent)}.chart text{fill:var(--muted);font-size:10px}.chart .axis{stroke:var(--line)}
table{width:100%;border-collapse:collapse}td{padding:3px 4px}td.k{width:38%;overflow-wrap:anywhere}td.n,td.p{text-align:right;color:var(--muted);width:3.5em;font-variant-numeric:tabular-nums}
td.bar span{display:block;height:8px;border-radius:4px;background:var(--accent);min-width:2px}
.log{background:var(--card);border:1px solid var(--line);border-radius:8px;padding:10px;font:12px/1.5 ui-monospace,Menlo,monospace;overflow-x:auto;white-space:pre}.log .warn{color:var(--warn)}
.login{max-width:320px;margin:12vh auto}.login form{display:grid;gap:12px}.login label{display:grid;gap:4px;color:var(--muted)}
.login input{background:var(--card);border:1px solid var(--line);border-radius:6px;padding:8px;color:var(--text);font:inherit}
.login>form>label[for=pw]{margin-bottom:-8px}.pw{display:flex;gap:6px}.pw input{flex:1;min-width:0}
`;
