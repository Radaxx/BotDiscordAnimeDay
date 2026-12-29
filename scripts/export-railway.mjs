// Exporte la base SQLite du bot (version Railway) en SQL pour Cloudflare D1.
// Usage : node scripts/export-railway.mjs /data/anime-du-jour-prod.db > export.sql
import { DatabaseSync } from 'node:sqlite';

const db = new DatabaseSync(process.argv[2] || '/data/anime-du-jour-prod.db', { readOnly: true });
const lit = (v) => (v === null || v === undefined ? 'NULL' : typeof v === 'string' ? `'${v.replaceAll("'", "''")}'` : String(v));
for (const table of ['posts', 'votes']) {
  for (const row of db.prepare(`SELECT * FROM ${table}`).all()) {
    const cols = Object.keys(row);
    console.log(`INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map((c) => lit(row[c])).join(', ')});`);
  }
}
