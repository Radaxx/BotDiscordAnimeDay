// Imitation minimale de l'API Cloudflare D1 au-dessus du SQLite intégré à Node,
// pour tester les vraies requêtes SQL sans Cloudflare.
import { DatabaseSync } from 'node:sqlite';

export function fakeD1() {
  const db = new DatabaseSync(':memory:');
  const statement = (sql, params = []) => ({
    bind: (...p) => statement(sql, p),
    async first() {
      return db.prepare(sql).get(...params) ?? null;
    },
    async all() {
      return { results: db.prepare(sql).all(...params) };
    },
    async run() {
      const r = db.prepare(sql).run(...params);
      return { meta: { changes: Number(r.changes) } };
    },
  });
  return {
    prepare: (sql) => statement(sql),
    async batch(stmts) {
      return Promise.all(stmts.map((s) => s.run()));
    },
  };
}
