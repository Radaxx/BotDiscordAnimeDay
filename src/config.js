// Configuration lue dans les variables et secrets du Worker (voir wrangler.toml)
// L'id de l'application et celui du serveur sont facultatifs : le bot les déduit du token et du salon
const REQUIRED = ['DISCORD_TOKEN', 'DISCORD_PUBLIC_KEY', 'DISCORD_CHANNEL_ID'];

export function readConfig(env) {
  const missing = REQUIRED.filter((k) => !env[k]);
  if (missing.length) throw new Error(`Configuration manquante : ${missing.join(', ')}`);
  if (!env.DB) throw new Error('Base D1 non liée : ajoutez le binding « DB » (voir wrangler.toml)');
  return {
    token: env.DISCORD_TOKEN,
    publicKey: env.DISCORD_PUBLIC_KEY,
    applicationId: env.DISCORD_APPLICATION_ID || null,
    guildId: env.DISCORD_GUILD_ID || null,
    channelId: env.DISCORD_CHANNEL_ID,
    timezone: env.TIMEZONE || 'Europe/Paris',
    dailyHour: Number(env.DAILY_HOUR ?? 10),
    // 0 = dimanche … 6 = samedi
    recapWeekday: Number(env.RECAP_WEEKDAY ?? 0),
    recapHour: Number(env.RECAP_HOUR ?? 20),
    // Note minimale sur 10 (MyAnimeList) ; une ancienne valeur sur 100 est convertie
    minScore: ((s) => (s > 10 ? s / 10 : s))(Number(env.MIN_SCORE ?? 7)),
    poolSize: Number(env.POOL_SIZE ?? 1000),
  };
}

const WEEKDAYS = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

// Heure et jour locaux (fuseau du serveur Discord) d'un instant donné
export function localTime(date, timeZone) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'short', hour: 'numeric', hourCycle: 'h23' })
      .formatToParts(date)
      .map((p) => [p.type, p.value]),
  );
  return { hour: Number(parts.hour), weekday: WEEKDAYS[parts.weekday] };
}
