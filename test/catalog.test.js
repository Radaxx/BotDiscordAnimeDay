import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { buildCatalogSql } from '../scripts/build-catalog.mjs';
import { catalogUpsertSql, createCatalog, searchKey } from '../src/catalog.js';
import { createDb } from '../src/db.js';
import { fakeD1 } from './fake-d1.js';

const media = (id, over = {}) => ({
  id, siteUrl: `https://anilist.co/anime/${id}`, title: { romaji: `Anime ${id}`, english: null, native: null },
  synonyms: [], format: 'TV', status: 'FINISHED', averageScore: 80, isAdult: false, coverImage: {}, ...over,
});

async function catalogWith(list) {
  const d1 = fakeD1();
  const db = createDb(d1);
  await db.setup();
  for (const [i, m] of list.entries()) await d1.prepare(catalogUpsertSql(m, i + 1)).run();
  return { d1, db, catalog: createCatalog(d1) };
}

test('clé de recherche : sans accents, majuscules ni ponctuation', () => {
  assert.equal(searchKey("Pokémon : L'Évolution!"), ' pokemon l evolution ');
});

test('recherche : début de titre d’abord, puis popularité ; synonymes et japonais', async () => {
  const { catalog } = await catalogWith([
    media(1, { title: { romaji: 'Shingeki no Kyojin', english: 'Attack on Titan', native: '進撃の巨人' } }),
    media(2, { title: { romaji: 'Kimetsu no Yaiba', english: 'Demon Slayer', native: null }, synonyms: ['KnY'] }),
    media(3, { title: { romaji: 'Titan Academy', english: null, native: null } }),
  ]);
  assert.deepEqual((await catalog.search('titan')).map((m) => m.id), [3, 1]);
  assert.deepEqual((await catalog.search('kny')).map((m) => m.id), [2]);
  assert.deepEqual((await catalog.search('進撃')).map((m) => m.id), [1]);
  assert.deepEqual(await catalog.search('  '), []);
});

test('fiche stockée sans les champs internes, et mise à jour à chaque import', async () => {
  const { d1, catalog } = await catalogWith([media(5, { synonyms: ['X'], averageScore: 60 })]);
  await d1.prepare(catalogUpsertSql(media(5, { averageScore: 85, title: { romaji: "L'apostrophe", english: null, native: null } }), 1)).run();
  const m = await catalog.get(5);
  assert.equal(m.averageScore, 85);
  assert.equal(m.title.romaji, "L'apostrophe");
  assert.equal(m.synonyms, undefined);
  assert.equal(await catalog.count(), 1);
  await assert.rejects(catalog.get(999), /pas dans le catalogue/);
});

test('tirage : note minimale, format, statut et popularité respectés', async () => {
  const { catalog } = await catalogWith([
    media(1, { averageScore: 60 }),
    media(2, { format: 'MUSIC' }),
    media(3, { status: 'NOT_YET_RELEASED' }),
    media(4),
    media(5),
  ]);
  for (let i = 0; i < 20; i++) assert.equal((await catalog.random({ minScore: 70, poolSize: 4 })).id, 4);
});

test('script : pages AniList → SQL valide, adultes et doublons écartés, pause sur 429', async () => {
  const pages = {
    1: { pageInfo: { hasNextPage: true }, media: [media(1), media(2, { isAdult: true }), media(3)] },
    2: { pageInfo: { hasNextPage: false }, media: [media(3), media(4, { title: { romaji: "Quote ' test", english: null, native: null } })] },
  };
  let calls = 0;
  const fetchImpl = async (url, opts) => {
    calls++;
    assert.match(opts.headers['User-Agent'], /^AnimeDuJourBot\//);
    if (calls === 2) return { status: 429, ok: false, headers: new Headers({ 'retry-after': '0' }), json: async () => ({}) };
    const { page } = JSON.parse(opts.body).variables;
    return { status: 200, ok: true, headers: new Headers(), json: async () => ({ data: { Page: pages[page] } }) };
  };
  const { sql, count } = await buildCatalogSql({ size: 100, fetchImpl, pause: 0 });
  assert.equal(count, 3);
  assert.equal(calls, 3);

  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE posts (anilist_id INTEGER)');
  db.exec(sql);
  db.exec(sql); // un second import met à jour sans doublon
  assert.deepEqual(db.prepare('SELECT id, rank FROM catalog ORDER BY rank').all().map((r) => [r.id, r.rank]), [[1, 1], [3, 2], [4, 3]]);
  assert.equal(db.prepare('SELECT title FROM catalog WHERE id = 4').get().title, "Quote ' test");
});
