import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { createBot } from '../src/bot.js';
import { localTime } from '../src/config.js';
import { createDb } from '../src/db.js';
import { InteractionType, ResponseType } from '../src/discord.js';
import worker from '../src/worker.js';
import { fakeD1 } from './fake-d1.js';

// Fiche brute telle que renvoyée par Jikan (MyAnimeList)
const FRIEREN = {
  mal_id: 52991,
  url: 'https://myanimelist.net/anime/52991/Sousou_no_Frieren',
  images: { jpg: { image_url: 'https://example.org/l.jpg', large_image_url: 'https://example.org/xl.jpg' } },
  title: 'Sousou no Frieren',
  title_english: "Frieren: Beyond Journey's End",
  title_japanese: '葬送のフリーレン',
  type: 'TV',
  source: 'Manga',
  episodes: 28,
  status: 'Finished Airing',
  duration: '24 min per ep',
  rating: 'PG-13 - Teens 13 or older',
  score: 9.3,
  synopsis: 'An elf mage.\n\n[Written by MAL Rewrite]',
  season: 'fall',
  year: 2023,
  studios: [{ name: 'Madhouse' }],
  genres: [{ name: 'Adventure' }, { name: 'Fantasy' }],
};

// Fausse API Jikan
const jikanCalls = [];
globalThis.fetch = async (url, opts) => {
  const u = new URL(url);
  jikanCalls.push(u);
  assert.equal(u.origin, 'https://api.jikan.moe');
  assert.match(opts.headers['User-Agent'], /^AnimeDuJourBot\//);
  const body = u.pathname.endsWith('/full') ? { data: FRIEREN } : { data: [FRIEREN] };
  return { ok: true, status: 200, json: async () => body };
};

function fakeDiscord() {
  const calls = [];
  const log = (name) => async (...args) => {
    calls.push([name, ...args]);
    if (name === 'sendMessage') return { id: `msg${calls.length}` };
    if (name === 'startThread') return { id: 'thread1' };
    if (name === 'getChannel') return { message_count: 5, guild_id: 'guildX' };
    if (name === 'getApplication') return { id: 'appX' };
    return null;
  };
  const api = Object.fromEntries(
    ['sendMessage', 'editMessage', 'startThread', 'getChannel', 'getApplication', 'editOriginal', 'registerGuildCommands'].map((n) => [n, log(n)]),
  );
  return { api, calls };
}

const config = {
  channelId: 'chan', guildId: null, applicationId: null, timezone: 'Europe/Paris',
  dailyHour: 10, recapWeekday: 0, recapHour: 20, minScore: 7, poolSize: 50,
};

let db, discord, bot, pending;
const ctx = { waitUntil: (p) => pending.push(p) };
const flush = () => Promise.all(pending.splice(0));

beforeEach(async () => {
  db = createDb(fakeD1());
  await db.setup();
  discord = fakeDiscord();
  bot = createBot({ config, db, discord: discord.api });
  pending = [];
});

const button = (custom_id, messageId = 'm1') => ({
  type: InteractionType.MessageComponent, token: 't', member: { user: { id: 'u1' } }, message: { id: messageId }, data: { custom_id },
});

test('heure locale de Paris, été comme hiver', () => {
  assert.deepEqual(localTime(new Date('2026-07-01T08:00:00Z'), 'Europe/Paris'), { hour: 10, weekday: 3 });
  assert.deepEqual(localTime(new Date('2026-01-15T09:00:00Z'), 'Europe/Paris'), { hour: 10, weekday: 4 });
  assert.equal(localTime(new Date('2026-12-27T19:00:00Z'), 'Europe/Paris').weekday, 0);
});

test('/anime poster : réponse différée, post, fil, puis confirmation', async () => {
  const res = await bot.handleInteraction(
    { type: InteractionType.ApplicationCommand, application_id: 'appX', token: 'tok', member: { user: { id: 'admin' } },
      data: { name: 'anime', options: [{ type: 1, name: 'poster', options: [{ name: 'titre', value: 'frieren' }] }] } },
    ctx,
  );
  assert.equal(res.type, ResponseType.DeferredChannelMessage);
  await flush();
  const names = discord.calls.map((c) => c[0]);
  assert.deepEqual(names, ['sendMessage', 'startThread', 'sendMessage', 'editOriginal']);
  const [, channel, payload] = discord.calls[0];
  assert.equal(channel, 'chan');
  assert.equal(payload.embeds[0].title, "Frieren: Beyond Journey's End");
  assert.equal(payload.components[0].components[0].custom_id, 'vote:1:liked');
  assert.equal(discord.calls[2][1], 'thread1');
  assert.deepEqual(discord.calls[3].slice(1, 3), ['appX', 'tok']);
  assert.match(discord.calls[3][3].content, /✅ Posté : \*\*Frieren/);
  const post = await db.getPost(1);
  assert.equal(post.message_id, 'msg1');
  assert.equal(post.thread_id, 'thread1');
  assert.equal(post.auto, 0);
});

test('vote : confirmation privée immédiate et compteurs mis à jour', async () => {
  const id = await db.createPost({ animeId: 1, title: 'Frieren', siteUrl: 'https://myanimelist.net/anime/1' });
  await db.attachMessage(id, { channelId: 'chan', messageId: 'm1' });

  const res = await bot.handleInteraction(button(`vote:${id}:liked`), ctx);
  assert.equal(res.type, ResponseType.ChannelMessage);
  assert.equal(res.data.flags, 64);
  assert.match(res.data.content, /Vu, aimé/);
  assert.equal(res.data.components[0].components[0].custom_id, `unvote:${id}`);
  await flush();
  const [name, channel, message, payload] = discord.calls[0];
  assert.deepEqual([name, channel, message], ['editMessage', 'chan', 'm1']);
  assert.equal(payload.components[0].components[0].label, 'Vu, aimé · 1');

  const undo = await bot.handleInteraction(button(`unvote:${id}`), ctx);
  assert.equal(undo.type, ResponseType.UpdateMessage);
  assert.match(undo.data.content, /Vote annulé/);
  await flush();
  assert.equal(discord.calls[1][3].components[0].components[0].label, 'Vu, aimé · 0');
});

test('ancien message (avant migration) : vote refusé', async () => {
  const id = await db.createPost({ animeId: 1, title: 'Frieren' });
  await db.attachMessage(id, { channelId: 'chan', messageId: 'nouveau' });
  const res = await bot.handleInteraction(button(`vote:${id}:liked`, 'ancien'), ctx);
  assert.match(res.data.content, /plus disponible/);
  assert.deepEqual(await db.counts(id), { liked: 0, disliked: 0, want: 0, skip: 0 });
});

test('erreur MyAnimeList : le détail de la réponse est remonté', async () => {
  const saved = globalThis.fetch;
  globalThis.fetch = async () => ({
    ok: false, status: 403, statusText: 'Forbidden',
    text: async () => '<html><h1>Access denied</h1></html>',
  });
  try {
    const res = await bot.handleInteraction(
      { type: InteractionType.ApplicationCommand, application_id: 'appX', token: 'tok', member: { user: { id: 'a' } },
        data: { name: 'anime', options: [{ type: 1, name: 'poster', options: [] }] } },
      ctx,
    );
    assert.equal(res.type, ResponseType.DeferredChannelMessage);
    await flush();
    const msg = discord.calls.find((c) => c[0] === 'editOriginal')[3].content;
    assert.match(msg, /MyAnimeList \(Jikan\) a répondu 403 Forbidden : Access denied/);
  } finally {
    globalThis.fetch = saved;
  }
});

test('vote sur un post inconnu', async () => {
  const res = await bot.handleInteraction(button('vote:99:liked'), ctx);
  assert.match(res.data.content, /plus disponible/);
});

test('autocomplétion : suggestions MyAnimeList avec « déjà posté »', async () => {
  await db.createPost({ animeId: FRIEREN.mal_id, title: 'Frieren' });
  const res = await bot.handleInteraction(
    { type: InteractionType.Autocomplete, data: { name: 'anime', options: [{ type: 1, name: 'poster', options: [{ name: 'titre', value: 'fri', focused: true }] }] } },
    ctx,
  );
  assert.equal(res.type, ResponseType.AutocompleteResult);
  assert.deepEqual(res.data.choices, [{ name: "Frieren: Beyond Journey's End (2023, TV) · déjà posté", value: '52991' }]);
});

test('cron : poste à 10h heure de Paris seulement, une fois', async () => {
  await bot.scheduled(Date.parse('2026-01-15T08:00:00Z')); // 9h à Paris
  assert.equal(discord.calls.filter((c) => c[0] === 'sendMessage').length, 0);
  await bot.scheduled(Date.parse('2026-01-15T09:00:00Z')); // 10h
  await bot.scheduled(Date.parse('2026-01-15T09:00:30Z')); // déclenchement en double
  assert.equal(discord.calls.filter((c) => c[0] === 'sendMessage' && c[1] === 'chan').length, 1);
  assert.equal((await db.getPost(1)).auto, 1);
  // Les commandes ne sont enregistrées qu'une fois, avec les ids déduits du token et du salon
  const reg = discord.calls.filter((c) => c[0] === 'registerGuildCommands');
  assert.equal(reg.length, 1);
  assert.deepEqual(reg[0].slice(1, 3), ['appX', 'guildX']);
  assert.equal(discord.calls.filter((c) => c[0] === 'getApplication').length, 1);
});

test('cron : récap le dimanche à 20h', async () => {
  const now = Date.parse('2026-12-27T19:00:00Z'); // dimanche 20h à Paris
  const id = await db.createPost({ animeId: 1, title: 'Frieren', postedAt: now - 2 * 86400000 });
  await db.attachMessage(id, { channelId: 'chan', messageId: 'm1', threadId: 'th' });
  await db.setVote(id, 'u1', 'liked');
  await bot.scheduled(now);
  const recap = discord.calls.find((c) => c[0] === 'sendMessage');
  assert.match(recap[2].embeds[0].title, /Récap de la semaine/);
  assert.match(recap[2].embeds[0].description, /100 %.*Frieren/);
});

test('/watchlist est privée', async () => {
  const id = await db.createPost({ animeId: 1, title: 'Frieren', siteUrl: 'https://myanimelist.net/anime/1' });
  await db.setVote(id, 'u1', 'want');
  const res = await bot.handleInteraction({ type: InteractionType.ApplicationCommand, member: { user: { id: 'u1' } }, data: { name: 'watchlist' } }, ctx);
  assert.equal(res.data.flags, 64);
  assert.match(res.data.content, /Ta watchlist\*\* \(1\)[\s\S]*Frieren/);
});

test('Worker : signature Discord vérifiée', async () => {
  const { publicKey, privateKey } = await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']);
  const raw = Buffer.from(await crypto.subtle.exportKey('raw', publicKey)).toString('hex');
  const env = {
    DISCORD_TOKEN: 'x', DISCORD_PUBLIC_KEY: raw, DISCORD_CHANNEL_ID: 'c', DB: fakeD1(),
  };
  const body = JSON.stringify({ type: InteractionType.Ping });
  const timestamp = '1700000000';
  const sig = Buffer.from(await crypto.subtle.sign('Ed25519', privateKey, new TextEncoder().encode(timestamp + body))).toString('hex');
  const req = (signature) =>
    new Request('https://bot.example/', {
      method: 'POST', body,
      headers: { 'x-signature-ed25519': signature, 'x-signature-timestamp': timestamp },
    });

  const ok = await worker.fetch(req(sig), env, ctx);
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), { type: ResponseType.Pong });

  const bad = await worker.fetch(req(sig.replace(/^./, sig[0] === 'a' ? 'b' : 'a')), env, ctx);
  assert.equal(bad.status, 401);

  const missing = await worker.fetch(new Request('https://bot.example/setup'), { ...env, DISCORD_TOKEN: '' }, ctx);
  assert.equal(missing.status, 500);
  assert.match((await missing.json()).erreur, /DISCORD_TOKEN/);
});
