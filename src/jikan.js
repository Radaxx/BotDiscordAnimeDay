// Accès à MyAnimeList via l'API publique Jikan v4 (aucune clé requise).
// Les réponses sont converties en un format commun, utilisé par messages.js.
const ENDPOINT = 'https://api.jikan.moe/v4';
const PER_PAGE = 25; // maximum autorisé par Jikan
const USER_AGENT = 'AnimeDuJourBot/2.0 (+https://github.com/Radaxx/BotDiscordAnimeDay)';
const RANDOM_TYPES = new Set(['TV', 'MOVIE', 'ONA', 'OVA']);

const TYPES = {
  TV: 'TV', Movie: 'MOVIE', OVA: 'OVA', ONA: 'ONA', Special: 'SPECIAL', 'TV Special': 'SPECIAL', Music: 'MUSIC',
};
const STATUSES = { 'Finished Airing': 'FINISHED', 'Currently Airing': 'RELEASING', 'Not yet aired': 'NOT_YET_RELEASED' };
const SOURCES = {
  Original: 'ORIGINAL', Manga: 'MANGA', '4-koma manga': 'FOUR_KOMA', 'Web manga': 'WEB_MANGA', 'Light novel': 'LIGHT_NOVEL',
  'Visual novel': 'VISUAL_NOVEL', Novel: 'NOVEL', 'Web novel': 'WEB_NOVEL', Game: 'VIDEO_GAME', 'Video game': 'VIDEO_GAME',
  'Card game': 'CARD_GAME', Book: 'BOOK', 'Picture book': 'BOOK', Music: 'MUSIC', Other: 'OTHER', 'Mixed media': 'OTHER',
};

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function get(path, params = {}, { timeout = 8000 } = {}) {
  const url = new URL(ENDPOINT + path);
  for (const [k, v] of Object.entries(params)) if (v != null) url.searchParams.set(k, String(v));
  for (let attempt = 0; ; attempt++) {
    const started = Date.now();
    let res;
    try {
      res = await fetch(url, { headers: { Accept: 'application/json', 'User-Agent': USER_AGENT }, signal: AbortSignal.timeout(timeout) });
    } catch (err) {
      console.log(`[jikan] ${url.pathname}${url.search} → ${err.name} après ${Date.now() - started} ms`);
      if (err.name === 'TimeoutError' || err.name === 'AbortError') {
        throw new Error(`MyAnimeList (Jikan) ne répond pas (pas de réponse en ${Math.round(timeout / 1000)} s). Réessayez dans un instant.`);
      }
      throw err;
    }
    console.log(`[jikan] ${url.pathname}${url.search} → ${res.status} en ${Date.now() - started} ms`);
    // Jikan limite à 3 requêtes par seconde : on patiente une fois puis on réessaie
    if ((res.status === 429 || res.status >= 500) && attempt < 1) {
      await wait(1500);
      continue;
    }
    if (res.status === 404) return null;
    if (!res.ok) {
      const detail = (await res.text().catch(() => '')).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 160);
      throw new Error(`MyAnimeList (Jikan) a répondu ${res.status} ${res.statusText}${detail ? ` : ${detail}` : ''}`);
    }
    return res.json();
  }
}

/** « 24 min per ep », « 1 hr 46 min » → minutes */
export function parseDuration(text) {
  if (!text) return null;
  const h = /(\d+)\s*hr/.exec(text);
  const m = /(\d+)\s*min/.exec(text);
  const total = (h ? Number(h[1]) * 60 : 0) + (m ? Number(m[1]) : 0);
  return total || null;
}

const isAdult = (a) => /^Rx/.test(a.rating ?? '') || (a.genres ?? []).some((g) => g.name === 'Hentai' || g.name === 'Erotica');

/** Convertit une fiche Jikan vers le format commun du bot. */
export function normalize(a) {
  const title = (type) => a.titles?.find((t) => t.type === type)?.title;
  const year = a.year ?? a.aired?.prop?.from?.year ?? null;
  return {
    id: a.mal_id,
    siteUrl: a.url,
    title: {
      romaji: a.title ?? title('Default'),
      english: a.title_english ?? title('English') ?? null,
      native: a.title_japanese ?? title('Japanese') ?? null,
    },
    description: a.synopsis ?? null,
    season: a.season ? a.season.toUpperCase() : null,
    seasonYear: year,
    startDate: { year },
    format: TYPES[a.type] ?? a.type ?? null,
    episodes: a.episodes ?? null,
    duration: parseDuration(a.duration),
    status: STATUSES[a.status] ?? a.status ?? null,
    source: a.source === 'Unknown' ? null : SOURCES[a.source] ?? a.source ?? null,
    score: a.score ?? null,
    genres: (a.genres ?? []).map((g) => g.name),
    bannerImage: null,
    coverImage: {
      extraLarge: a.images?.jpg?.large_image_url ?? a.images?.webp?.large_image_url ?? null,
      large: a.images?.jpg?.image_url ?? null,
      color: null,
    },
    studios: { nodes: (a.studios ?? []).map((s) => ({ name: s.name })) },
  };
}

export async function getAnimeById(id) {
  const json = await get(`/anime/${Number(id)}/full`);
  if (!json?.data) throw new Error(`Aucun anime MyAnimeList avec l'id ${id}.`);
  return normalize(json.data);
}

/** Recherche par titre, les plus suivis d'abord (pour l'autocomplétion). */
export async function searchAnime(search, { limit = 10, timeout } = {}) {
  const json = await get('/anime', { q: search, limit, sfw: 'true', order_by: 'members', sort: 'desc' }, { timeout });
  return (json?.data ?? []).filter((a) => !isAdult(a)).map(normalize);
}

/**
 * Tire un anime au hasard parmi les `poolSize` plus populaires de MyAnimeList,
 * en excluant les contenus adultes, les ids déjà postés et les notes sous `minScore` (sur 10).
 */
export async function pickRandomAnime({ excludeIds = new Set(), minScore = 7, poolSize = 1000 } = {}) {
  const pages = Math.max(1, Math.ceil(poolSize / PER_PAGE));
  const tried = new Set();

  for (let attempt = 0; attempt < 3 && tried.size < pages; attempt++) {
    let page;
    do page = 1 + Math.floor(Math.random() * pages);
    while (tried.has(page));
    tried.add(page);

    const json = await get('/top/anime', { filter: 'bypopularity', page, limit: PER_PAGE, sfw: 'true' });
    const candidates = (json?.data ?? [])
      .filter((a) => !isAdult(a) && !excludeIds.has(a.mal_id))
      .map(normalize)
      .filter((m) => RANDOM_TYPES.has(m.format) && m.status !== 'NOT_YET_RELEASED' && (m.score ?? 0) >= minScore);
    if (candidates.length) return candidates[Math.floor(Math.random() * candidates.length)];
  }
  throw new Error('Aucun anime disponible : tous ceux du pool ont déjà été postés. Augmentez POOL_SIZE.');
}
