// Accès minimal à l'API Discord, sans bibliothèque (compatible Cloudflare Workers).
const API = 'https://discord.com/api/v10';

export const InteractionType = { Ping: 1, ApplicationCommand: 2, MessageComponent: 3, Autocomplete: 4 };
export const ResponseType = {
  Pong: 1,
  ChannelMessage: 4,
  DeferredChannelMessage: 5,
  UpdateMessage: 7,
  AutocompleteResult: 8,
};
export const ComponentType = { ActionRow: 1, Button: 2 };
export const ButtonStyle = { Primary: 1, Secondary: 2, Success: 3, Danger: 4, Link: 5 };
export const OptionType = { Subcommand: 1, String: 3, Integer: 4 };
export const EPHEMERAL = 1 << 6;
export const MANAGE_GUILD = String(1 << 5);
const THREAD_ONE_WEEK = 10080;

function hexToBytes(hex) {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(hex.substr(i * 2, 2), 16);
  return bytes;
}

/**
 * Vérifie la signature Ed25519 qu'exige Discord sur chaque interaction.
 * Renvoie le corps JSON si elle est valide, sinon null.
 */
export async function verifyInteraction(request, publicKey) {
  const signature = request.headers.get('x-signature-ed25519');
  const timestamp = request.headers.get('x-signature-timestamp');
  const body = await request.text();
  if (!signature || !timestamp || !/^[0-9a-f]+$/i.test(signature)) return null;
  try {
    const key = await crypto.subtle.importKey('raw', hexToBytes(publicKey), { name: 'Ed25519' }, false, ['verify']);
    const ok = await crypto.subtle.verify('Ed25519', key, hexToBytes(signature), new TextEncoder().encode(timestamp + body));
    return ok ? JSON.parse(body) : null;
  } catch {
    return null;
  }
}

export class DiscordError extends Error {
  constructor(status, body, path) {
    super(`Discord ${status} sur ${path} : ${body?.message ?? 'erreur inconnue'}${body?.code ? ` (code ${body.code})` : ''}`);
    this.status = status;
    this.code = body?.code;
  }
}

export function createDiscord({ token }) {
  async function request(method, path, body, { auth = true, retry = true } = {}) {
    const headers = { 'User-Agent': 'DiscordBot (https://github.com/Radaxx/BotDiscordAnimeDay, 2.0)' };
    if (auth) headers.Authorization = `Bot ${token}`;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await fetch(API + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    if (res.status === 429 && retry) {
      const wait = Number((await res.json().catch(() => ({}))).retry_after ?? 1);
      await new Promise((r) => setTimeout(r, Math.min(wait, 5) * 1000));
      return request(method, path, body, { auth, retry: false });
    }
    if (res.status === 204) return null;
    const data = await res.json().catch(() => null);
    if (!res.ok) throw new DiscordError(res.status, data, path);
    return data;
  }

  return {
    request,
    sendMessage: (channelId, payload) => request('POST', `/channels/${channelId}/messages`, payload),
    editMessage: (channelId, messageId, payload) => request('PATCH', `/channels/${channelId}/messages/${messageId}`, payload),
    startThread: (channelId, messageId, name) =>
      request('POST', `/channels/${channelId}/messages/${messageId}/threads`, { name, auto_archive_duration: THREAD_ONE_WEEK }),
    getChannel: (channelId) => request('GET', `/channels/${channelId}`),
    getApplication: () => request('GET', '/applications/@me'),
    // Réponse différée d'une interaction (jeton valable 15 minutes, pas d'en-tête Bot)
    editOriginal: (applicationId, interactionToken, payload) =>
      request('PATCH', `/webhooks/${applicationId}/${interactionToken}/messages/@original`, payload, { auth: false }),
    registerGuildCommands: (applicationId, guildId, commands) =>
      request('PUT', `/applications/${applicationId}/guilds/${guildId}/commands`, commands),
  };
}
