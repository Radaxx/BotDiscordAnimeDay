import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { getAnimeById, normalize, parseDuration, pickRandomAnime, searchAnime } from '../src/jikan.js';

const saved = globalThis.fetch;
afterEach(() => { globalThis.fetch = saved; });

const anime = (over = {}) => ({
  mal_id: 1, url: 'https://myanimelist.net/anime/1', title: 'A', type: 'TV', status: 'Finished Airing',
  score: 8, rating: 'PG-13 - Teens 13 or older', genres: [], studios: [], images: { jpg: {} }, ...over,
});

test('durées MyAnimeList converties en minutes', () => {
  assert.equal(parseDuration('24 min per ep'), 24);
  assert.equal(parseDuration('1 hr 46 min'), 106);
  assert.equal(parseDuration('2 hr'), 120);
  assert.equal(parseDuration('Unknown'), null);
});

test('fiche Jikan normalisée vers le format du bot', () => {
  const m = normalize(anime({
    type: 'Movie', source: 'Light novel', season: 'spring', year: null, aired: { prop: { from: { year: 2016 } } },
    title_japanese: '君の名は。', genres: [{ name: 'Romance' }], studios: [{ name: 'CoMix Wave Films' }],
    images: { jpg: { image_url: 'https://e/l.jpg', large_image_url: 'https://e/xl.jpg' } },
  }));
  assert.equal(m.format, 'MOVIE');
  assert.equal(m.source, 'LIGHT_NOVEL');
  assert.equal(m.season, 'SPRING');
  assert.equal(m.seasonYear, 2016);
  assert.equal(m.status, 'FINISHED');
  assert.equal(m.title.native, '君の名は。');
  assert.equal(m.coverImage.extraLarge, 'https://e/xl.jpg');
  assert.deepEqual(m.studios.nodes, [{ name: 'CoMix Wave Films' }]);
  assert.equal(normalize(anime({ source: 'Unknown' })).source, null);
});

test('recherche : contenus adultes écartés, plus suivis d’abord', async () => {
  let called;
  globalThis.fetch = async (url) => {
    called = new URL(url);
    return { ok: true, status: 200, json: async () => ({ data: [anime({ mal_id: 1 }), anime({ mal_id: 2, rating: 'Rx - Hentai' })] }) };
  };
  const res = await searchAnime('frieren');
  assert.deepEqual(res.map((m) => m.id), [1]);
  assert.equal(called.searchParams.get('q'), 'frieren');
  assert.equal(called.searchParams.get('order_by'), 'members');
  assert.equal(called.searchParams.get('sfw'), 'true');
});

test('tirage : respecte la note minimale, le type et les déjà postés', async () => {
  globalThis.fetch = async () => ({
    ok: true, status: 200,
    json: async () => ({ data: [
      anime({ mal_id: 1, score: 6.5 }),
      anime({ mal_id: 2, type: 'Music' }),
      anime({ mal_id: 3, status: 'Not yet aired' }),
      anime({ mal_id: 4 }),
      anime({ mal_id: 5, score: 9 }),
    ] }),
  });
  for (let i = 0; i < 20; i++) {
    const m = await pickRandomAnime({ excludeIds: new Set([4]), minScore: 7, poolSize: 25 });
    assert.equal(m.id, 5);
  }
});

test('id inconnu : message clair', async () => {
  globalThis.fetch = async () => ({ ok: false, status: 404, statusText: 'Not Found' });
  await assert.rejects(getAnimeById(999999), /Aucun anime MyAnimeList avec l'id 999999/);
});

test('limite de débit : nouvelle tentative après un 429', async () => {
  let n = 0;
  globalThis.fetch = async () => (++n === 1
    ? { ok: false, status: 429, statusText: 'Too Many Requests' }
    : { ok: true, status: 200, json: async () => ({ data: anime({ mal_id: 7 }) }) });
  assert.equal((await getAnimeById(7)).id, 7);
  assert.equal(n, 2);
});

test('Jikan muet : erreur claire au lieu d’attendre indéfiniment', async () => {
  globalThis.fetch = async (url, opts) => {
    assert.ok(opts.signal, 'un délai maximum est fixé');
    throw new DOMException('timed out', 'TimeoutError');
  };
  await assert.rejects(getAnimeById(1), /ne répond pas/);
});
