// Construction des messages du bot (design A : « la fiche complète »).
// Tout est produit au format JSON de l'API Discord, sans bibliothèque.
import { ButtonStyle, ComponentType } from './discord.js';
import { FORMATS, GENRES, SEASONS, SOURCES, STATUSES, tr } from './i18n.js';

export const CHOICE_META = {
  liked: { emoji: '❤️', label: 'Vu, aimé', style: ButtonStyle.Success },
  disliked: { emoji: '👎', label: 'Vu, pas aimé', style: ButtonStyle.Danger },
  want: { emoji: '🔖', label: 'Ça me tente', style: ButtonStyle.Primary },
  skip: { emoji: '🚫', label: 'Pas pour moi', style: ButtonStyle.Secondary },
};

const DEFAULT_COLOR = 0xc2306b;
const SYNOPSIS_MAX = 350;

export function displayTitle(media) {
  return media.title.english || media.title.romaji || media.title.native;
}

export function cleanSynopsis(raw, max = SYNOPSIS_MAX) {
  if (!raw) return null;
  let text = raw
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&quot;/g, '"')
    .replace(/&#039;|&apos;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/\(Source:[^)]*\)/gi, '')
    .replace(/\[Written by MAL Rewrite\]/gi, '')
    .replace(/\n\s*Notes?:[\s\S]*$/i, '')
    .replace(/\n{2,}/g, '\n')
    .trim();
  // Garder le premier paragraphe s'il est suffisant
  const first = text.split('\n')[0].trim();
  if (first.length >= 120) text = first;
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const lastStop = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('! '), cut.lastIndexOf('? '));
  return lastStop > max * 0.5 ? cut.slice(0, lastStop + 1) : `${cut.replace(/\s+\S*$/, '')}…`;
}

export function formatAiring(media) {
  if (media.season && media.seasonYear) return `${tr(SEASONS, media.season)} ${media.seasonYear}`;
  return String(media.seasonYear ?? media.startDate?.year ?? '—');
}

export function formatFormat(media) {
  const parts = [tr(FORMATS, media.format)];
  if (media.format === 'MOVIE') {
    if (media.duration) parts.push(`${media.duration} min`);
  } else {
    if (media.episodes) parts.push(`${media.episodes} ép.`);
    if (media.duration) parts.push(`${media.duration} min`);
  }
  return parts.join(' · ');
}

export function parseColor(hex) {
  if (!hex || !/^#?[0-9a-f]{6}$/i.test(hex)) return DEFAULT_COLOR;
  return parseInt(hex.replace('#', ''), 16);
}

export function formatDayHeader(date, number, timeZone) {
  const day = new Intl.DateTimeFormat('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', timeZone }).format(date);
  return `🌸 **L'anime du jour** · ${day} · #${number}`;
}

export function buildAnimeEmbed(media, number) {
  const title = displayTitle(media);
  const subtitle = [media.title.native, media.title.romaji !== title ? media.title.romaji : null]
    .filter(Boolean)
    .join(' · ');
  const synopsis = cleanSynopsis(media.description);
  const studio = media.studios?.nodes?.[0]?.name ?? '—';
  const genres = media.genres?.length ? media.genres.map((g) => tr(GENRES, g)).join(' · ') : '—';

  const embed = {
    color: parseColor(media.coverImage?.color),
    author: { name: `Anime du jour #${number}` },
    title,
    url: media.siteUrl,
    fields: [
      { name: '📅 Diffusion', value: formatAiring(media), inline: true },
      { name: '🎬 Studio', value: studio, inline: true },
      { name: '📺 Format', value: formatFormat(media), inline: true },
      { name: '⭐ Note MyAnimeList', value: media.score ? `${media.score.toFixed(2).replace('.', ',')} / 10` : '—', inline: true },
      { name: '📖 Source', value: tr(SOURCES, media.source), inline: true },
      { name: '✅ Statut', value: tr(STATUSES, media.status), inline: true },
      { name: '🏷️ Genres', value: genres, inline: false },
    ],
    footer: { text: 'Source : MyAnimeList · Votez ci-dessous, discutez dans le fil 🧵' },
  };
  const description = [subtitle && `*${subtitle}*`, synopsis].filter(Boolean).join('\n\n');
  if (description) embed.description = description;

  const cover = media.coverImage?.large || media.coverImage?.extraLarge;
  const image = media.bannerImage || media.coverImage?.extraLarge || media.coverImage?.large;
  if (image) embed.image = { url: image };
  if (media.bannerImage && cover) embed.thumbnail = { url: cover };
  return embed;
}

const row = (...components) => ({ type: ComponentType.ActionRow, components });

function voteButton(postId, choice, count) {
  const meta = CHOICE_META[choice];
  return {
    type: ComponentType.Button,
    custom_id: `vote:${postId}:${choice}`,
    style: meta.style,
    emoji: { name: meta.emoji },
    label: `${meta.label} · ${count}`,
  };
}

export function buildVoteRows(postId, counts, siteUrl) {
  const second = [voteButton(postId, 'want', counts.want), voteButton(postId, 'skip', counts.skip)];
  if (siteUrl) {
    second.push({ type: ComponentType.Button, style: ButtonStyle.Link, url: siteUrl, emoji: { name: '🔗' }, label: 'MyAnimeList' });
  }
  return [row(voteButton(postId, 'liked', counts.liked), voteButton(postId, 'disliked', counts.disliked)), row(...second)];
}

export function threadName(title) {
  const name = `💬 ${title} — discussion`;
  return name.length > 100 ? `${name.slice(0, 99)}…` : name;
}

const OPENERS = [
  'Quel personnage vous a le plus marqué, et pourquoi ?',
  'Votre scène préférée ? (sous spoiler !)',
  "Si vous deviez le conseiller à quelqu'un en une phrase, vous diriez quoi ?",
  "L'opening ou l'ending : lequel vous reste en tête ?",
  'Un anime à regarder ensuite si on a aimé celui-ci ?',
  "Qu'est-ce qui vous a accroché (ou fait décrocher) ?",
];

export function buildThreadStarter(title, random = Math.random) {
  const opener = OPENERS[Math.floor(random() * OPENERS.length)];
  return [
    `Fil de discussion pour **${title}** 🌸`,
    `Pour lancer : ${opener}`,
    '-# ⚠️ Spoilers entre `||barres||`, merci pour ceux qui ne l\'ont pas encore vu.',
  ].join('\n');
}

export function buildVoteConfirmation(postId, choice, title) {
  const meta = CHOICE_META[choice];
  return {
    content: `✅ Vote enregistré : **${meta.emoji} ${meta.label}** pour *${title}*. Tu peux changer d'avis quand tu veux.`,
    components: [
      row({
        type: ComponentType.Button,
        custom_id: `unvote:${postId}`,
        style: ButtonStyle.Secondary,
        emoji: { name: '↩️' },
        label: 'Annuler mon vote',
      }),
    ],
  };
}

export function likeRatio(counts) {
  const seen = counts.liked + counts.disliked;
  return seen ? counts.liked / seen : null;
}

export function bar(ratio, width = 10) {
  const filled = Math.round(ratio * width);
  return '█'.repeat(filled) + '░'.repeat(width - filled);
}

/**
 * entries : [{ post, counts, threadMessages }]
 */
export function buildRecapEmbed(entries, { from, to, voters, timeZone, guildId }) {
  const fmt = new Intl.DateTimeFormat('fr-FR', { day: 'numeric', month: 'long', timeZone });
  const lines = entries.map(({ post, counts }) => {
    const r = likeRatio(counts);
    const pct = r == null ? '  — ' : `${String(Math.round(r * 100)).padStart(3)} %`;
    const link = post.message_id
      ? `[${post.title}](https://discord.com/channels/${guildId}/${post.channel_id}/${post.message_id})`
      : post.title;
    return `\`${bar(r ?? 0)} ${pct}\` ${link}`;
  });

  const mostWanted = [...entries].sort((a, b) => b.counts.want - a.counts.want)[0];
  const mostDiscussed = [...entries].sort((a, b) => (b.threadMessages ?? 0) - (a.threadMessages ?? 0))[0];

  const embed = {
    color: 0xff6fa5,
    title: `🏆 Récap de la semaine · ${fmt.format(from)} → ${fmt.format(to)}`,
    description: lines.join('\n') || 'Aucun anime posté cette semaine.',
    footer: { text: `% = part de « aimé » parmi ceux qui l'ont vu · ${voters} votant${voters > 1 ? 's' : ''} cette semaine` },
    fields: [],
  };
  if (mostWanted?.counts.want) {
    const n = mostWanted.counts.want;
    embed.fields.push({ name: '🔖 Le plus attendu', value: `${mostWanted.post.title} · ${n} envie${n > 1 ? 's' : ''}`, inline: true });
  }
  if (mostDiscussed?.threadMessages) {
    embed.fields.push({ name: '💬 Le plus discuté', value: `${mostDiscussed.post.title} · ${mostDiscussed.threadMessages} msg`, inline: true });
  }
  return embed;
}

// Libellé d'une suggestion d'autocomplétion (100 caractères max côté Discord)
export function autocompleteLabel(media, alreadyPosted = false) {
  const year = media.seasonYear ?? media.startDate?.year;
  const meta = [year, media.format ? tr(FORMATS, media.format) : null].filter(Boolean).join(', ');
  const suffix = `${meta ? ` (${meta})` : ''}${alreadyPosted ? ' · déjà posté' : ''}`;
  const title = displayTitle(media);
  const max = 100 - suffix.length;
  return (title.length > max ? `${title.slice(0, max - 1)}…` : title) + suffix;
}
