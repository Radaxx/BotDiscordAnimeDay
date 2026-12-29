// Point d'entrée Cloudflare Worker.
// - POST /       : interactions Discord (commandes, boutons, autocomplétion)
// - GET  /setup  : crée les tables D1 et enregistre les commandes slash
// - cron horaire : post quotidien et récap hebdomadaire, selon l'heure locale
import { createBot } from './bot.js';
import { readConfig } from './config.js';
import { createCatalog } from './catalog.js';
import { createDb } from './db.js';
import { createDiscord, verifyInteraction } from './discord.js';

// Les tables sont créées une fois par instance du Worker (CREATE TABLE IF NOT EXISTS)
let schemaReady = null;

async function botFor(env) {
  const config = readConfig(env);
  const db = createDb(env.DB);
  schemaReady ??= db.setup().catch((err) => {
    schemaReady = null;
    throw err;
  });
  await schemaReady;
  return { config, bot: createBot({ config, db, discord: createDiscord(config), catalog: createCatalog(env.DB) }) };
}

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json; charset=utf-8' } });

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    let app;
    try {
      app = await botFor(env);
    } catch (err) {
      return json({ ok: false, erreur: err.message }, 500);
    }

    if (request.method === 'POST' && url.pathname === '/') {
      const interaction = await verifyInteraction(request, app.config.publicKey);
      if (!interaction) return new Response('Signature invalide', { status: 401 });
      return json(await app.bot.handleInteraction(interaction, ctx));
    }

    if (request.method === 'GET' && url.pathname === '/setup') {
      try {
        const catalogue = await createCatalog(env.DB).count();
        return json({ ok: true, base: 'prête', catalogue: catalogue ? `${catalogue} animes` : 'vide : lancez la GitHub Action « Catalogue AniList »', ...(await app.bot.setup({ force: true })) });
      } catch (err) {
        return json({ ok: false, base: 'prête', erreur: `Enregistrement des commandes impossible : ${err.message}` }, 500);
      }
    }

    if (request.method === 'GET' && url.pathname === '/') {
      return new Response('🌸 Anime du Jour est en ligne.', { headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
    }
    return new Response('Introuvable', { status: 404 });
  },

  async scheduled(controller, env, ctx) {
    ctx.waitUntil(botFor(env).then(({ bot }) => bot.scheduled(controller.scheduledTime)));
  },
};
