import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { BOUNDARY } from '../shared/config.js';

// Orléans Métropole outline (GeoJSON Feature). Downloaded once from geo.api.gouv.fr, then read from data/.
export async function getBoundary(dataDir: string): Promise<string> {
  const file = path.join(dataDir, BOUNDARY.file);
  try {
    return await readFile(file, 'utf-8');
  } catch {
    const res = await fetch(BOUNDARY.sourceUrl);
    if (!res.ok) throw new Error(`geo.api.gouv.fr answered ${res.status}`);
    const text = await res.text();
    JSON.parse(text); // fail before caching anything invalid
    await mkdir(dataDir, { recursive: true });
    await writeFile(file, text, 'utf-8');
    console.log(`Boundary cached: ${file}`);
    return text;
  }
}
