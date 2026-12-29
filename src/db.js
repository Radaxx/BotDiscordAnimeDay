// Stockage des posts et des votes dans Cloudflare D1 (SQLite).
export const CHOICES = ['liked', 'disliked', 'want', 'skip'];

export const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS posts (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    anilist_id  INTEGER NOT NULL,
    title       TEXT    NOT NULL,
    color       TEXT,
    site_url    TEXT,
    channel_id  TEXT,
    message_id  TEXT,
    thread_id   TEXT,
    posted_at   INTEGER NOT NULL,
    auto        INTEGER NOT NULL DEFAULT 1
  )`,
  `CREATE TABLE IF NOT EXISTS votes (
    post_id   INTEGER NOT NULL REFERENCES posts(id),
    user_id   TEXT    NOT NULL,
    choice    TEXT    NOT NULL CHECK (choice IN ('liked','disliked','want','skip')),
    voted_at  INTEGER NOT NULL,
    PRIMARY KEY (post_id, user_id)
  )`,
  `CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)`,
];

export function createDb(d1) {
  const q = (sql, ...params) => d1.prepare(sql).bind(...params);

  return {
    async setup() {
      await d1.batch(SCHEMA.map((sql) => d1.prepare(sql)));
    },
    async getMeta(key) {
      return (await q('SELECT value FROM meta WHERE key = ?', key).first())?.value ?? null;
    },
    async setMeta(key, value) {
      await q('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value', key, value).run();
    },
    // La colonne anilist_id garde son nom historique : elle contient l'id MyAnimeList.
    async createPost({ animeId, title, color, siteUrl, postedAt = Date.now(), auto = true }) {
      const row = await q(
        'INSERT INTO posts (anilist_id, title, color, site_url, posted_at, auto) VALUES (?, ?, ?, ?, ?, ?) RETURNING id',
        animeId, title, color ?? null, siteUrl ?? null, postedAt, auto ? 1 : 0,
      ).first();
      return Number(row.id);
    },
    async attachMessage(postId, { channelId, messageId, threadId }) {
      await q('UPDATE posts SET channel_id = ?, message_id = ?, thread_id = ? WHERE id = ?', channelId, messageId, threadId ?? null, postId).run();
    },
    async deletePost(postId) {
      await q('DELETE FROM posts WHERE id = ?', postId).run();
    },
    async getPost(postId) {
      return q('SELECT * FROM posts WHERE id = ?', postId).first();
    },
    async postedAnimeIds() {
      const { results } = await q('SELECT anilist_id FROM posts').all();
      return new Set(results.map((r) => Number(r.anilist_id)));
    },
    async postsSince(ts) {
      const { results } = await q('SELECT * FROM posts WHERE posted_at >= ? AND message_id IS NOT NULL ORDER BY posted_at', ts).all();
      return results;
    },
    async hasAutoPostSince(ts) {
      return Boolean(await q('SELECT 1 AS x FROM posts WHERE auto = 1 AND posted_at >= ? LIMIT 1', ts).first());
    },
    async setVote(postId, userId, choice) {
      if (!CHOICES.includes(choice)) throw new Error(`Choix inconnu : ${choice}`);
      await q(
        `INSERT INTO votes (post_id, user_id, choice, voted_at) VALUES (?, ?, ?, ?)
         ON CONFLICT (post_id, user_id) DO UPDATE SET choice = excluded.choice, voted_at = excluded.voted_at`,
        postId, userId, choice, Date.now(),
      ).run();
    },
    async removeVote(postId, userId) {
      const res = await q('DELETE FROM votes WHERE post_id = ? AND user_id = ?', postId, userId).run();
      return (res.meta?.changes ?? 0) > 0;
    },
    async counts(postId) {
      const out = Object.fromEntries(CHOICES.map((c) => [c, 0]));
      const { results } = await q('SELECT choice, COUNT(*) AS n FROM votes WHERE post_id = ? GROUP BY choice', postId).all();
      for (const row of results) out[row.choice] = Number(row.n);
      return out;
    },
    async votersSince(ts) {
      const row = await q(
        'SELECT COUNT(DISTINCT v.user_id) AS n FROM votes v JOIN posts p ON p.id = v.post_id WHERE p.posted_at >= ?',
        ts,
      ).first();
      return Number(row?.n ?? 0);
    },
    async watchlist(userId) {
      const { results } = await q(
        `SELECT p.* FROM votes v JOIN posts p ON p.id = v.post_id
         WHERE v.user_id = ? AND v.choice = 'want' ORDER BY p.posted_at DESC LIMIT 25`,
        userId,
      ).all();
      return results;
    },
  };
}
