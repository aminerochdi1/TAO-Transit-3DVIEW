import fs from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';
import { hashPassword } from './adminauth.js';

// Sets the admin login in .env (run from the src/ folder): npm run admin-password
// Asks for a user name and a password (not shown while typing) and writes ADMIN_USER and
// ADMIN_PASSWORD_HASH, keeping every other line of .env. Restart the server afterwards.

const ENV = path.resolve(process.cwd(), '.env');
let muted = false;
const out = new Writable({ write: (chunk, _enc, done) => { if (!muted) process.stdout.write(chunk); done(); } });
const rl = createInterface({ input: process.stdin, output: out, terminal: true });
// The question is written by readline (writing it ourselves gets erased when readline redraws the
// line). For a password, typing is hidden: output is muted right after the question is shown.
const ask = (q: string, hidden = false): Promise<string> =>
  new Promise((resolve) => {
    rl.question(q, (a) => { muted = false; if (hidden) process.stdout.write('\n'); resolve(a.trim()); });
    muted = hidden;
  });

const user = await ask('Admin user name: ');
if (!/^[\w.@-]{3,64}$/.test(user)) { console.error('Use 3 to 64 letters, digits or . _ @ -'); process.exit(1); }
const pass = await ask('Password (12 characters or more): ', true);
if (pass.length < 12) { console.error('Too short.'); process.exit(1); }
if ((await ask('Again: ', true)) !== pass) { console.error('Passwords differ.'); process.exit(1); }
rl.close();

const lines = fs.existsSync(ENV) ? fs.readFileSync(ENV, 'utf8').split('\n').filter((l) => !/^ADMIN_(USER|PASSWORD_HASH)=/.test(l)) : [];
while (lines.length && lines[lines.length - 1] === '') lines.pop();
lines.push(`ADMIN_USER=${user}`, `ADMIN_PASSWORD_HASH=${await hashPassword(pass)}`, '');
fs.writeFileSync(ENV, lines.join('\n'), { mode: 0o600 });
fs.chmodSync(ENV, 0o600);
console.log(`Saved in ${ENV}. Restart the server to use it.`);
