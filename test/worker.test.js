import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { createBot } from '../src/bot.js';
import { localTime } from '../src/config.js';
import { catalogUpsertSql, createCatalog } from '../src/catalog.js';
import { createDb } from '../src/db.js';
import { InteractionType, ResponseType } from '../src/discord.js';
import worker from '../src/worker.js';
import { fakeD1 } from './fake-d1.js';

// Fiche telle que renvoyée par AniList, rangée dans le catalogue D1
const FRIEREN = {
  id: 154587,
  siteUrl: 'https://anilist.co/anime/154587',
  title: { romaji: 'Sousou no Frieren', english: "Frieren: Beyond Journey's End", native: '葬送のフリーレン' },
  synonyms: ['Frieren at the Funeral'],
  description: 'An elf mage.',
  season: 'FALL',
  seasonYear: 2023,
  format: 'TV',
  episodes: 28,
  duration: 24,
  status: 'FINISHED',
  source: 'MANGA',
  averageScore: 91,
  genres: ['Fantasy'],
  isAdult: false,
  bannerImage: 'https://example.org/banner.jpg',
  coverImage: { extraLarge: 'https://example.org/xl.jpg', color: '#6f9fbf' },
  studios: { nodes: [{ name: 'Madhouse' }] },
};

// Aucune API externe ne doit être appelée pendant une commande
globalThis.fetch = async (url) => {
  throw new Error(`appel réseau inattendu : ${url}`);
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
  dailyHour: 10, recapWeekday: 0, recapHour: 20, minScore: 70, poolSize: 50,
};

let d1, db, catalog, discord, bot, pending;
const ctx = { waitUntil: (p) => pending.push(p) };
const flush = () => Promise.all(pending.splice(0));

beforeEach(async () => {
  d1 = fakeD1();
  db = createDb(d1);
  await db.setup();
  await d1.prepare(catalogUpsertSql(FRIEREN, 1)).run();
  catalog = createCatalog(d1);
  discord = fakeDiscord();
  bot = createBot({ config, db, discord: discord.api, catalog });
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
  const id = await db.createPost({ animeId: 1, title: 'Frieren', siteUrl: 'https://anilist.co/anime/1' });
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

test('catalogue vide : message clair pour lancer la GitHub Action', async () => {
  await d1.prepare('DELETE FROM catalog').run();
  const res = await bot.handleInteraction(
    { type: InteractionType.ApplicationCommand, application_id: 'appX', token: 'tok', member: { user: { id: 'a' } },
      data: { name: 'anime', options: [{ type: 1, name: 'poster', options: [] }] } },
    ctx,
  );
  assert.equal(res.type, ResponseType.DeferredChannelMessage);
  await flush();
  const msg = discord.calls.find((c) => c[0] === 'editOriginal')[3].content;
  assert.match(msg, /catalogue d'animes est vide/);
});

test('tirage : un anime déjà posté ne revient pas', async () => {
  await db.createPost({ animeId: FRIEREN.id, title: 'Frieren' });
  await assert.rejects(catalog.random({ minScore: 70, poolSize: 50 }), /déjà été postés/);
});

test('vote sur un post inconnu', async () => {
  const res = await bot.handleInteraction(button('vote:99:liked'), ctx);
  assert.match(res.data.content, /plus disponible/);
});

test('autocomplétion : suggestions du catalogue avec « déjà posté »', async () => {
  await db.createPost({ animeId: FRIEREN.id, title: 'Frieren' });
  const res = await bot.handleInteraction(
    { type: InteractionType.Autocomplete, data: { name: 'anime', options: [{ type: 1, name: 'poster', options: [{ name: 'titre', value: 'fri', focused: true }] }] } },
    ctx,
  );
  assert.equal(res.type, ResponseType.AutocompleteResult);
  assert.deepEqual(res.data.choices, [{ name: "Frieren: Beyond Journey's End (2023, TV) · déjà posté", value: '154587' }]);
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
  const id = await db.createPost({ animeId: 1, title: 'Frieren', siteUrl: 'https://anilist.co/anime/1' });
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
