import { MANAGE_GUILD, OptionType } from './discord.js';

// Définition des commandes slash, au format de l'API Discord
export const COMMANDS = [
  {
    name: 'anime',
    description: 'Administration du bot Anime du Jour',
    default_member_permissions: MANAGE_GUILD,
    options: [
      {
        type: OptionType.Subcommand,
        name: 'poster',
        description: "Poster l'anime du jour maintenant",
        options: [
          { type: OptionType.String, name: 'titre', description: 'Choisir un anime par son titre', autocomplete: true, max_length: 100 },
          { type: OptionType.Integer, name: 'anilist_id', description: 'Choisir un anime par son id AniList' },
        ],
      },
      { type: OptionType.Subcommand, name: 'recap', description: 'Poster le récap des 7 derniers jours maintenant' },
    ],
  },
  { name: 'watchlist', description: 'Les animes que tu as marqués « Ça me tente »' },
];
