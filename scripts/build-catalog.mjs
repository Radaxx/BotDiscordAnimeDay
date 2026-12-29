// Construit le catalogue d'animes à partir d'AniList et écrit le SQL à importer dans D1.
// Lancé chaque semaine par la GitHub Action « Catalogue AniList » (.github/workflows/catalog.yml) :
//   node scripts/build-catalog.mjs catalog.sql
//   npx wrangler d1 execute anime-du-jour --remote --file catalog.sql
// Variable facultative : CATALOG_SIZE (nombre d'animes, 2000 par défaut).
import { writeFile } from 'node:fs/promises';
import { CATALOG_SCHEMA, MEDIA_FIELDS, catalogUpsertSql } from '../src/catalog.js';

const ENDPOINT = 'https://graphql.anilist.co';
const PER_PAGE = 50;
const USER_AGENT = 'AnimeDuJourBot/2.0 (+https://github.com/Radaxx/BotDiscordAnimeDay)';
const PAUSE_MS = 2500; // AniList autorise environ 30 requêtes par minute

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function fetchPage(page, { fetchImpl = fetch, retries = 5 } = {}) {
  const query = `query ($page: Int, $perPage: Int) {
    Page(page: $page, perPage: $perPage) {
      pageInfo { hasNextPage }
      media(type: ANIME, isAdult: false, sort: POPULARITY_DESC) { ${MEDIA_FIELDS} }
    }
  }`;
  for (let attempt = 0; ; attempt++) {
    const res = await fetchImpl(ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'User-Agent': USER_AGENT },
      body: JSON.stringify({ query, variables: { page, perPage: PER_PAGE } }),
    });
    if (res.status === 429 && attempt < retries) {
      const wait = Number(res.headers.get('retry-after') ?? 60) * 1000;
      console.log(`  limite atteinte, pause de ${wait / 1000} s`);
      await sleep(wait);
      continue;
    }
    const json = await res.json().catch(() => ({}));
    if (!res.ok || json.errors?.length) {
      throw new Error(`AniList a répondu ${res.status} : ${json.errors?.map((e) => e.message).join(', ') ?? res.statusText}`);
    }
    return json.data.Page;
  }
}

export async function buildCatalogSql({ size = 2000, fetchImpl = fetch, pause = PAUSE_MS, now = Date.now() } = {}) {
  const statements = [CATALOG_SCHEMA + ';'];
  const seen = new Set();
  const pages = Math.ceil(size / PER_PAGE);
  for (let page = 1; page <= pages; page++) {
    const { media, pageInfo } = await fetchPage(page, { fetchImpl });
    for (const m of media) {
      if (m.isAdult || seen.has(m.id) || seen.size >= size) continue;
      seen.add(m.id);
      statements.push(catalogUpsertSql(m, seen.size, now));
    }
    console.log(`page ${page}/${pages} : ${seen.size} animes`);
    if (!pageInfo.hasNextPage) break;
    if (page < pages) await sleep(pause);
  }
  return { sql: statements.join('\n') + '\n', count: seen.size };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const out = process.argv[2] ?? 'catalog.sql';
  const size = Number(process.env.CATALOG_SIZE ?? 2000);
  const { sql, count } = await buildCatalogSql({ size });
  if (count < Math.min(100, size)) throw new Error(`Seulement ${count} animes récupérés : import annulé.`);
  await writeFile(out, sql);
  console.log(`${count} animes écrits dans ${out}`);
}
