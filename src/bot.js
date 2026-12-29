import { getAnimeById, pickRandomAnime, searchAnime } from './jikan.js';
import { COMMANDS } from './commands.js';
import { localTime } from './config.js';
import { CHOICES } from './db.js';
import { EPHEMERAL, InteractionType, ResponseType } from './discord.js';
import {
  autocompleteLabel,
  buildAnimeEmbed,
  buildRecapEmbed,
  buildThreadStarter,
  buildVoteConfirmation,
  buildVoteRows,
  displayTitle,
  formatDayHeader,
  threadName,
} from './messages.js';

const HOUR_MS = 60 * 60 * 1000;
const WEEK_MS = 7 * 24 * HOUR_MS;

const ephemeral = (content, extra = {}) => ({
  type: ResponseType.ChannelMessage,
  data: { content, flags: EPHEMERAL, ...extra },
});

// Options d'une commande (en descendant dans la sous-commande éventuelle)
function readOptions(data) {
  let options = data.options ?? [];
  let subcommand = null;
  if (options[0]?.type === 1) {
    subcommand = options[0].name;
    options = options[0].options ?? [];
  }
  return { subcommand, options, get: (name) => options.find((o) => o.name === name)?.value ?? null };
}

export function createBot({ config, db, discord }) {
  // Id de l'application et du serveur : configuration, sinon déduits une fois puis mémorisés en base
  async function resolveIds() {
    let applicationId = config.applicationId ?? (await db.getMeta('application_id'));
    let guildId = config.guildId ?? (await db.getMeta('guild_id'));
    if (!applicationId) {
      applicationId = (await discord.getApplication()).id;
      await db.setMeta('application_id', applicationId);
    }
    if (!guildId) {
      guildId = (await discord.getChannel(config.channelId)).guild_id;
      if (!guildId) throw new Error(`Le salon ${config.channelId} n'appartient à aucun serveur.`);
      await db.setMeta('guild_id', guildId);
    }
    return { applicationId, guildId };
  }

  async function postDailyAnime({ animeId, auto = false } = {}) {
    const media = animeId
      ? await getAnimeById(animeId)
      : await pickRandomAnime({ excludeIds: await db.postedAnimeIds(), minScore: config.minScore, poolSize: config.poolSize });
    const title = displayTitle(media);
    const postId = await db.createPost({ animeId: media.id, title, color: media.coverImage?.color, siteUrl: media.siteUrl, auto });

    let message;
    try {
      message = await discord.sendMessage(config.channelId, {
        content: formatDayHeader(new Date(), postId, config.timezone),
        embeds: [buildAnimeEmbed(media, postId)],
        components: buildVoteRows(postId, await db.counts(postId), media.siteUrl),
      });
    } catch (err) {
      await db.deletePost(postId);
      throw err;
    }

    let threadId = null;
    try {
      const thread = await discord.startThread(config.channelId, message.id, threadName(title));
      await discord.sendMessage(thread.id, { content: buildThreadStarter(title) });
      threadId = thread.id;
    } catch (err) {
      console.error('[thread] Impossible de créer le fil :', err.message);
    }

    await db.attachMessage(postId, { channelId: config.channelId, messageId: message.id, threadId });
    console.log(`[post] #${postId} ${title} (MyAnimeList ${media.id})`);
    return { postId, title };
  }

  async function postWeeklyRecap(now = Date.now()) {
    const from = new Date(now - WEEK_MS);
    const posts = await db.postsSince(from.getTime());
    if (!posts.length) return false;

    const entries = [];
    for (const post of posts) {
      let threadMessages = 0;
      if (post.thread_id) {
        try {
          const thread = await discord.getChannel(post.thread_id);
          // message_count inclut le message d'ouverture du bot
          threadMessages = Math.max(0, (thread?.message_count ?? 0) - 1);
        } catch {
          /* fil supprimé */
        }
      }
      entries.push({ post, counts: await db.counts(post.id), threadMessages });
    }

    await discord.sendMessage(config.channelId, {
      embeds: [
        buildRecapEmbed(entries, {
          from,
          to: new Date(now),
          voters: await db.votersSince(from.getTime()),
          timeZone: config.timezone,
          guildId: (await resolveIds()).guildId,
        }),
      ],
    });
    console.log(`[recap] ${posts.length} anime(s) récapitulé(s).`);
    return true;
  }

  async function refreshButtons(post) {
    await discord.editMessage(post.channel_id, post.message_id, {
      components: buildVoteRows(post.id, await db.counts(post.id), post.site_url),
    });
  }

  // Crée les tables et (ré)enregistre les commandes si leur définition a changé
  async function setup({ force = false } = {}) {
    await db.setup();
    const wanted = JSON.stringify(COMMANDS);
    if (!force && (await db.getMeta('commands')) === wanted) return { commands: 'déjà à jour' };
    const { applicationId, guildId } = await resolveIds();
    await discord.registerGuildCommands(applicationId, guildId, COMMANDS);
    await db.setMeta('commands', wanted);
    return { commands: 'enregistrées', application: applicationId, serveur: guildId };
  }

  // Appelé toutes les heures par le Cron Trigger ; décide selon l'heure locale
  async function scheduled(time = Date.now()) {
    await setup();
    const { hour, weekday } = localTime(new Date(time), config.timezone);
    if (hour === config.dailyHour) {
      // Garde-fou si le cron se déclenche deux fois dans la même heure
      if (await db.hasAutoPostSince(time - 20 * HOUR_MS)) console.log('[post] Déjà posté aujourd\'hui, ignoré.');
      else await postDailyAnime({ auto: true });
    }
    if (weekday === config.recapWeekday && hour === config.recapHour) {
      await postWeeklyRecap(time);
    }
  }

  // --- Interactions -----------------------------------------------------

  async function resolveAnimeOption(titre, malId) {
    if (malId) return malId;
    if (!titre) return undefined;
    if (/^\d+$/.test(titre)) return Number(titre);
    const [first] = await searchAnime(titre, { limit: 1 });
    if (!first) throw new Error(`Aucun anime trouvé sur MyAnimeList pour « ${titre} ».`);
    return first.id;
  }

  async function onAutocomplete(interaction) {
    const focused = readOptions(interaction.data).options.find((o) => o.focused);
    const typed = String(focused?.value ?? '').trim();
    let choices = [];
    // Jikan exige au moins 3 caractères
    if (typed.length >= 3) {
      try {
        const [results, posted] = await Promise.all([searchAnime(typed, { limit: 10, timeout: 2500 }), db.postedAnimeIds()]);
        choices = results.map((m) => ({ name: autocompleteLabel(m, posted.has(m.id)), value: String(m.id) }));
      } catch (err) {
        console.error('[autocomplete]', err.message);
      }
    }
    return { type: ResponseType.AutocompleteResult, data: { choices } };
  }

  // Les commandes d'admin peuvent dépasser 3 s : réponse différée puis mise à jour
  // Cloudflare annule les tâches de fond après 30 s : on répond toujours avant
  const DEFERRED_DEADLINE_MS = 25000;
  function deferred(interaction, ctx, work) {
    let timer;
    const deadline = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('la source des fiches met trop de temps à répondre. Réessayez dans un instant.')), DEFERRED_DEADLINE_MS);
    });
    ctx.waitUntil(
      Promise.race([work(), deadline])
        .finally(() => clearTimeout(timer))
        .then((content) => discord.editOriginal(interaction.application_id, interaction.token, { content }))
        .catch((err) => {
          console.error('[commande]', err);
          return discord.editOriginal(interaction.application_id, interaction.token, {
            content: `❌ Une erreur est survenue : ${err.message}`,
          });
        }),
    );
    return { type: ResponseType.DeferredChannelMessage, data: { flags: EPHEMERAL } };
  }

  async function onCommand(interaction, ctx, userId) {
    const { name } = interaction.data;
    const opts = readOptions(interaction.data);

    if (name === 'watchlist') {
      const items = await db.watchlist(userId);
      return ephemeral(
        items.length
          ? `🔖 **Ta watchlist** (${items.length})\n` +
              items.map((p) => `• [${p.title}](<${p.site_url}>) · anime du jour #${p.id}`).join('\n')
          : "Ta watchlist est vide. Clique sur **🔖 Ça me tente** sous un anime du jour pour l'y ajouter.",
      );
    }

    if (name === 'anime' && opts.subcommand === 'poster') {
      return deferred(interaction, ctx, async () => {
        const animeId = await resolveAnimeOption(opts.get('titre'), opts.get('mal_id'));
        const { postId, title } = await postDailyAnime({ animeId });
        return `✅ Posté : **${title}** (#${postId}) dans <#${config.channelId}>.`;
      });
    }

    if (name === 'anime' && opts.subcommand === 'recap') {
      return deferred(interaction, ctx, async () =>
        (await postWeeklyRecap()) ? '✅ Récap posté.' : 'Aucun anime posté ces 7 derniers jours, pas de récap.',
      );
    }

    return ephemeral('Commande inconnue.');
  }

  async function onComponent(interaction, ctx, userId) {
    const [kind, rawId, choice] = interaction.data.custom_id.split(':');
    const post = await db.getPost(Number(rawId));

    if (kind === 'vote') {
      // Un bouton n'est valable que sur le message enregistré pour ce post
      // (les anciens messages, postés avant la migration, ont des numéros réutilisés)
      const fromOtherMessage = post?.message_id && interaction.message?.id && interaction.message.id !== post.message_id;
      if (!post || fromOtherMessage || !CHOICES.includes(choice)) return ephemeral("Ce vote n'est plus disponible.");
      await db.setVote(post.id, userId, choice);
      // On confirme tout de suite ; les compteurs du post sont mis à jour en arrière-plan
      ctx.waitUntil(refreshButtons(post).catch((err) => console.error('[vote] Compteurs :', err.message)));
      const { content, components } = buildVoteConfirmation(post.id, choice, post.title);
      return ephemeral(content, { components });
    }

    if (kind === 'unvote') {
      const removed = post ? await db.removeVote(post.id, userId) : false;
      if (removed) ctx.waitUntil(refreshButtons(post).catch((err) => console.error('[vote] Compteurs :', err.message)));
      return {
        type: ResponseType.UpdateMessage,
        data: {
          content: removed ? `↩️ Vote annulé pour *${post.title}*.` : "Tu n'avais pas de vote sur cet anime.",
          components: [],
        },
      };
    }

    return ephemeral('Action inconnue.');
  }

  async function handleInteraction(interaction, ctx) {
    if (interaction.type === InteractionType.Ping) return { type: ResponseType.Pong };
    const userId = interaction.member?.user?.id ?? interaction.user?.id;
    try {
      if (interaction.type === InteractionType.Autocomplete) return await onAutocomplete(interaction);
      if (interaction.type === InteractionType.ApplicationCommand) return await onCommand(interaction, ctx, userId);
      if (interaction.type === InteractionType.MessageComponent) return await onComponent(interaction, ctx, userId);
    } catch (err) {
      console.error('[interaction]', err);
      return ephemeral(`❌ Une erreur est survenue : ${err.message}`);
    }
    return ephemeral('Interaction non prise en charge.');
  }

  return { postDailyAnime, postWeeklyRecap, scheduled, setup, handleInteraction };
}
