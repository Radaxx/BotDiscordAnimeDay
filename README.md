# Anime du Jour 🌸

Bot Discord qui poste chaque jour un anime dans un salon. Chaque post contient :

- une fiche complète tirée d'AniList : bannière, titre (et titre japonais), synopsis, date de diffusion, studio, format, note, source, statut et genres. La couleur de la bordure reprend la couleur dominante de l'affiche ;
- quatre boutons de vote avec compteurs : **❤️ Vu, aimé**, **👎 Vu, pas aimé**, **🔖 Ça me tente**, **🚫 Pas pour moi** ;
- un fil de discussion créé automatiquement, ouvert par une question et un rappel anti-spoil.

Chaque membre a un seul vote par anime. Il peut le changer à tout moment, ou l'annuler depuis la confirmation qui n'est visible que par lui. Chaque dimanche, le bot poste un récap de la semaine : % de « aimé » parmi ceux qui l'ont vu, anime le plus attendu, anime le plus discuté.

## Commandes

| Commande | Qui | Effet |
| --- | --- | --- |
| `/watchlist` | tout le monde | Liste privée des animes marqués 🔖 « Ça me tente » |
| `/anime poster [titre] [anilist_id]` | permission « Gérer le serveur » | Poste un anime tout de suite : au hasard, ou celui choisi par son titre (avec suggestions pendant la saisie) ou par son id AniList |
| `/anime recap` | permission « Gérer le serveur » | Poste le récap des 7 derniers jours tout de suite |

## Fonctionnement

Le bot tourne sur **Cloudflare Workers**, sans serveur à maintenir :

- Discord envoie les commandes, clics et saisies à l'URL du Worker (« Interactions Endpoint URL »). Chaque requête est vérifiée avec la clé publique de l'application.
- Un **Cron Trigger** réveille le Worker toutes les heures. À `DAILY_HOUR` (10h par défaut, heure de `TIMEZONE`), il poste l'anime du jour ; le jour `RECAP_WEEKDAY` à `RECAP_HOUR`, il poste le récap. Les changements d'heure été/hiver sont gérés.
- Les posts et les votes sont stockés dans **Cloudflare D1** (SQLite). Les tables sont créées automatiquement.
- Les fiches viennent d'un **catalogue** rangé dans D1 : les 2000 animes les plus populaires d'AniList. AniList refuse les requêtes venant de Cloudflare Workers, donc le catalogue est mis à jour chaque lundi par la GitHub Action « Catalogue AniList », qui tourne sur les serveurs de GitHub. Pendant une commande, le Worker ne lit que sa base : tout répond instantanément.

Le bot n'ayant pas de connexion permanente à Discord, il apparaît « hors ligne » dans la liste des membres. Il fonctionne pourtant normalement.

## Installation sur Cloudflare

Tout se fait depuis les sites de Cloudflare, GitHub et Discord, sans rien installer.

Si le bot n'existe pas encore : créez une application et son bot sur le [Discord Developer Portal](https://discord.com/developers/applications), puis invitez-le avec ce lien (remplacez `CLIENT_ID` par l'Application ID). Il donne les permissions nécessaires : voir les salons, envoyer des messages, intégrer des liens, voir les anciens messages, créer des fils publics, envoyer des messages dans les fils.
`https://discord.com/oauth2/authorize?client_id=CLIENT_ID&scope=bot+applications.commands&permissions=309237730304`

### 1. Créer la base D1

1. Créez un compte sur [dash.cloudflare.com](https://dash.cloudflare.com).
2. Menu **Storage & Databases → D1 SQL Database → Create**, nommez la base `anime-du-jour`.
3. Copiez son **Database ID**.

### 2. Renseigner `wrangler.toml`

Dans `wrangler.toml` (modifiable directement sur GitHub), remplissez :

- `database_id` : l'identifiant D1 de l'étape 1 ;
- `DISCORD_CHANNEL_ID` : clic droit sur le salon → **Copier l'identifiant** (mode développeur activé).

L'id de l'application et celui du serveur sont déduits automatiquement du token et du salon (on peut les forcer avec `DISCORD_APPLICATION_ID` et `DISCORD_GUILD_ID`). Les réglages d'horaire (`DAILY_HOUR`, `RECAP_WEEKDAY`, `RECAP_HOUR`, `TIMEZONE`) et de tirage (`MIN_SCORE`, note minimale sur 10 ; `POOL_SIZE`, nombre d'animes les plus populaires parmi lesquels tirer) se changent aussi ici : chaque déploiement applique les valeurs de ce fichier.

### 3. Déployer le Worker depuis GitHub

1. Menu **Workers & Pages → Create → Import a repository**, connectez GitHub et choisissez ce dépôt, branche `main`.
2. Laissez la commande de déploiement par défaut (`npx wrangler deploy`) et validez.
3. À chaque push sur `main`, Cloudflare redéploie automatiquement.

### 4. Ajouter les deux secrets

Dans le Worker : **Settings → Variables and Secrets → Add**, type **Secret** :

- `DISCORD_TOKEN` : Developer Portal → **Bot → Reset Token** (ou le token déjà utilisé sur Railway) ;
- `DISCORD_PUBLIC_KEY` : Developer Portal → **General Information → Public Key**.

Les secrets ne sont jamais écrasés par un redéploiement.

### 5. Initialiser

Ouvrez `https://anime-du-jour.<votre-sous-domaine>.workers.dev/setup` dans votre navigateur. La réponse doit contenir `"ok": true` : les tables sont créées et les commandes slash enregistrées. Le champ `catalogue` indique combien d'animes sont disponibles.

### 5 bis. Remplir le catalogue

1. Cloudflare → **My Profile → API Tokens → Create Token → Create Custom Token**. Nom : `anime-du-jour catalogue`. Permission : **Account → D1 → Edit**, sur votre compte uniquement. Créez-le et copiez le token (il ne s'affiche qu'une fois).
2. GitHub → dépôt → **Settings → Secrets and variables → Actions → New repository secret**. Nom : `CLOUDFLARE_API_TOKEN`, valeur : le token.
3. GitHub → **Actions → Catalogue AniList → Run workflow**. Comptez 2 à 3 minutes. Ensuite, l'action se relance seule chaque lundi.

`CLOUDFLARE_ACCOUNT_ID` est indiqué dans `.github/workflows/catalog.yml` : remplacez-le si vous installez le bot sur un autre compte.

### 6. Brancher Discord sur le Worker

Developer Portal → **General Information → Interactions Endpoint URL** : collez `https://anime-du-jour.<votre-sous-domaine>.workers.dev/` puis **Save Changes**. Discord vérifie l'URL tout de suite ; s'il refuse, vérifiez `DISCORD_PUBLIC_KEY`.

Testez avec `/anime poster` sur votre serveur.

## Migrer depuis Railway

La migration vers Cloudflare a été faite le 29 décembre 2026, en repartant de zéro (le service Railway était hors ligne). Pour refaire une migration : suivez l'installation ci-dessus, puis supprimez le service Railway (**Settings → Delete Service**) avant de brancher l'Interactions Endpoint URL, pour éviter les posts en double.

## Développement

```bash
npm install
```

```bash
npm test
```

Pour lancer le Worker en local (avec une base D1 locale), créez un fichier `.dev.vars` contenant `DISCORD_TOKEN`, `DISCORD_PUBLIC_KEY`, `DISCORD_APPLICATION_ID` et `DISCORD_GUILD_ID`, puis :

```bash
npm run dev
```

Déploiement manuel, sans l'intégration GitHub :

```bash
npx wrangler login
```

```bash
npm run deploy
```

## Structure

- `src/worker.js` : point d'entrée (interactions, `/setup`, cron)
- `src/bot.js` : post quotidien, récap, votes, commandes, autocomplétion
- `src/messages.js` : embeds, boutons et textes (design A)
- `src/discord.js` : API Discord et vérification des signatures
- `src/catalog.js` : catalogue d'animes dans D1 (recherche, tirage au hasard, fiche)
- `scripts/build-catalog.mjs` et `.github/workflows/catalog.yml` : construction hebdomadaire du catalogue depuis AniList
- `src/db.js` : stockage D1 des posts et des votes
- `src/commands.js` : définition des commandes slash
- `src/config.js` : configuration et heure locale
- `src/i18n.js` : traductions françaises des genres, saisons, formats…

## Limites connues

- AniList ne fournit les synopsis qu'en anglais. Le reste de la fiche est traduit.
- Seuls les animes du catalogue peuvent être postés (les 2000 plus populaires d'AniList). Pour l'agrandir, lancez l'action à la main avec une taille plus grande, ou changez la valeur par défaut dans `.github/workflows/catalog.yml`.
