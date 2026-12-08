import fs from 'node:fs';
import path from 'node:path';
import { format } from 'node:util';

// Server log files: everything the server prints (console.log / warn / error) is also written to
// logs/YYYY-MM-DD.log, one file per day (Orléans time). A new file starts at midnight; files older
// than keepDays are deleted.

const LOG_NAME = /^\d{4}-\d{2}-\d{2}\.log$/;
const dateFmt = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit' });
const timeFmt = new Intl.DateTimeFormat('fr-FR', { timeZone: 'Europe/Paris', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });

export function startFileLogs(dir: string, keepDays = 7): void {
  fs.mkdirSync(dir, { recursive: true });
  let date = '';
  let stream: fs.WriteStream | undefined;

  const prune = () => {
    const oldest = Date.now() - keepDays * 24 * 3600 * 1000;
    for (const name of fs.readdirSync(dir)) {
      if (!LOG_NAME.test(name)) continue;
      // Compare by the date in the name: noon of that day, so time zones cannot shift it by a day.
      if (Date.parse(`${name.slice(0, 10)}T12:00:00Z`) < oldest) {
        try {
          fs.unlinkSync(path.join(dir, name));
        } catch {
          // in use or already gone: try again tomorrow
        }
      }
    }
  };

  // The file for today, opening a new one when the day has changed.
  const file = (now: Date): fs.WriteStream => {
    const today = dateFmt.format(now);
    if (today !== date || !stream) {
      stream?.end();
      date = today;
      stream = fs.createWriteStream(path.join(dir, `${today}.log`), { flags: 'a' });
      stream.on('error', () => (stream = undefined)); // disk issue: keep logging to the terminal only
      prune();
    }
    return stream;
  };

  for (const level of ['log', 'info', 'warn', 'error'] as const) {
    const original = console[level].bind(console);
    console[level] = (...args: unknown[]) => {
      original(...args);
      const now = new Date();
      file(now).write(`${timeFmt.format(now)} ${level.toUpperCase().padEnd(5)} ${format(...args)}\n`);
    };
  }
  console.log(`Logs: ${path.join(dir, `${date || dateFmt.format(new Date())}.log`)} (kept ${keepDays} days)`);
}
