// Catalogue des animes, rangé dans D1.
// AniList refuse les requêtes venant de Cloudflare Workers : le catalogue est donc
// construit chaque semaine par une GitHub Action (scripts/build-catalog.mjs), et le
// Worker ne lit plus que sa propre base.

export const CATALOG_SCHEMA = `CREATE TABLE IF NOT EXISTS catalog (
  id          INTEGER PRIMARY KEY,
  rank        INTEGER NOT NULL,
  title       TEXT    NOT NULL,
  search      TEXT    NOT NULL,
  score       INTEGER,
  format      TEXT,
  status      TEXT,
  data        TEXT    NOT NULL,
  updated_at  INTEGER NOT NULL
)`;

// Champs AniList utilisés par la fiche (messages.js) et par la recherche
export const MEDIA_FIELDS = `
  id
  siteUrl
  title { romaji english native }
  synonyms
  description(asHtml: false)
  season
  seasonYear
  startDate { year month day }
  format
  episodes
  duration
  status
  source
  averageScore
  genres
  isAdult
  bannerImage
  coverImage { extraLarge large color }
  studios(isMain: true) { nodes { name } }
`;

const RANDOM_FORMATS = ['TV', 'MOVIE', 'ONA', 'OVA', 'TV_SHORT'];

/** Texte de recherche : minuscules, sans accents ni ponctuation. */
export function searchKey(text) {
  return ` ${String(text ?? '')
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()} `;
}

export function mediaSearchText(media) {
  return searchKey([media.title?.english, media.title?.romaji, media.title?.native, ...(media.synonyms ?? [])].filter(Boolean).join(' | '));
}

const sqlString = (v) => (v == null ? 'NULL' : `'${String(v).replace(/'/g, "''")}'`);
const sqlInt = (v) => (Number.isFinite(Number(v)) && v != null ? String(Math.trunc(Number(v))) : 'NULL');

/** Instruction SQL d'ajout ou de mise à jour d'une fiche (utilisée par la GitHub Action). */
export function catalogUpsertSql(media, rank, now = Date.now()) {
  const { synonyms, isAdult, ...data } = media;
  const title = data.title.english || data.title.romaji || data.title.native;
  const values = [
    sqlInt(media.id), sqlInt(rank), sqlString(title), sqlString(mediaSearchText(media)), sqlInt(media.averageScore),
    sqlString(media.format), sqlString(media.status), sqlString(JSON.stringify(data)), sqlInt(now),
  ];
  return `INSERT INTO catalog (id, rank, title, search, score, format, status, data, updated_at) VALUES (${values.join(', ')})
ON CONFLICT (id) DO UPDATE SET rank = excluded.rank, title = excluded.title, search = excluded.search, score = excluded.score,
format = excluded.format, status = excluded.status, data = excluded.data, updated_at = excluded.updated_at;`;
}

export function createCatalog(d1) {
  const q = (sql, ...params) => d1.prepare(sql).bind(...params);
  const parse = (row) => (row ? JSON.parse(row.data) : null);
  const EMPTY = "Le catalogue d'animes est vide : lancez la GitHub Action « Catalogue AniList » du dépôt.";

  return {
    async count() {
      return Number((await q('SELECT COUNT(*) AS n FROM catalog').first())?.n ?? 0);
    },

    async get(id) {
      const media = parse(await q('SELECT data FROM catalog WHERE id = ?', Number(id)).first());
      if (media) return media;
      if (!(await this.count())) throw new Error(EMPTY);
      throw new Error(`L'anime AniList ${id} n'est pas dans le catalogue (les animes les plus populaires d'AniList, mis à jour chaque semaine).`);
    },

    /** Recherche par titre : les titres qui commencent par le texte d'abord, puis par popularité. */
    async search(text, { limit = 10 } = {}) {
      const key = searchKey(text).trim();
      if (!key) return [];
      const { results } = await q(
        `SELECT data FROM catalog WHERE instr(search, ?1) > 0
         ORDER BY CASE WHEN instr(search, ?2) = 1 THEN 0 WHEN instr(search, ?2) > 0 THEN 1 ELSE 2 END, rank LIMIT ?3`,
        key, ` ${key}`, limit,
      ).all();
      return results.map(parse);
    },

    /** Tirage au hasard parmi les `poolSize` plus populaires, jamais postés, assez bien notés. */
    async random({ minScore = 70, poolSize = 1000 } = {}) {
      const row = await q(
        `SELECT data FROM catalog
         WHERE rank <= ? AND score >= ? AND status IN ('FINISHED', 'RELEASING')
           AND format IN (${RANDOM_FORMATS.map(() => '?').join(', ')})
           AND id NOT IN (SELECT anilist_id FROM posts)
         ORDER BY random() LIMIT 1`,
        poolSize, minScore, ...RANDOM_FORMATS,
      ).first();
      if (row) return parse(row);
      if (!(await this.count())) throw new Error(EMPTY);
      throw new Error('Aucun anime disponible : tous ceux du catalogue ont déjà été postés. Augmentez POOL_SIZE ou CATALOG_SIZE.');
    },
  };
}
