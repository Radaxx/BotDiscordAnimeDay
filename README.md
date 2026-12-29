# Anime du Jour 🌸

Bot Discord qui poste chaque jour un anime dans un salon. Chaque post contient :

- une fiche complète tirée de MyAnimeList (via l'API publique [Jikan](https://jikan.moe)) : affiche, titre (et titre japonais), synopsis, date de diffusion, studio, format, note, source, statut et genres ;
- quatre boutons de vote avec compteurs : **❤️ Vu, aimé**, **👎 Vu, pas aimé**, **🔖 Ça me tente**, **🚫 Pas pour moi** ;
- un fil de discussion créé automatiquement, ouvert par une question et un rappel anti-spoil.

Chaque membre a un seul vote par anime. Il peut le changer à tout moment, ou l'annuler depuis la confirmation qui n'est visible que par lui. Chaque dimanche, le bot poste un récap de la semaine : % de « aimé » parmi ceux qui l'ont vu, anime le plus attendu, anime le plus discuté.

## Commandes

| Commande | Qui | Effet |
| --- | --- | --- |
| `/watchlist` | tout le monde | Liste privée des animes marqués 🔖 « Ça me tente » |
| `/anime poster [titre] [mal_id]` | permission « Gérer le serveur » | Poste un anime tout de suite : au hasard, ou celui choisi par son titre (avec suggestions MyAnimeList dès 3 lettres) ou par son id MyAnimeList |
| `/anime recap` | permission « Gérer le serveur » | Poste le récap des 7 derniers jours tout de suite |

## Fonctionnement

Le bot tourne sur **Cloudflare Workers**, sans serveur à maintenir :

- Discord envoie les commandes, clics et saisies à l'URL du Worker (« Interactions Endpoint URL »). Chaque requête est vérifiée avec la clé publique de l'application.
- Un **Cron Trigger** réveille le Worker toutes les heures. À `DAILY_HOUR` (10h par défaut, heure de `TIMEZONE`), il poste l'anime du jour ; le jour `RECAP_WEEKDAY` à `RECAP_HOUR`, il poste le récap. Les changements d'heure été/hiver sont gérés.
- Les posts et les votes sont stockés dans **Cloudflare D1** (SQLite). Les tables sont créées automatiquement.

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

Ouvrez `https://anime-du-jour.<votre-sous-domaine>.workers.dev/setup` dans votre navigateur. La réponse doit contenir `"ok": true` : les tables sont créées et les commandes slash enregistrées.

### 6. Brancher Discord sur le Worker

Developer Portal → **General Information → Interactions Endpoint URL** : collez `https://anime-du-jour.<votre-sous-domaine>.workers.dev/` puis **Save Changes**. Discord vérifie l'URL tout de suite ; s'il refuse, vérifiez `DISCORD_PUBLIC_KEY`.

Testez avec `/anime poster` sur votre serveur.

## Migrer depuis Railway

Faites la bascule d'une traite, en dehors de l'heure du post quotidien, pour éviter un post en double ou manqué.

1. **Exporter les données (facultatif).** Sans export, le bot repart de zéro : numérotation à #1, votes vides, animes déjà postés de nouveau possibles. Pour garder l'historique, avec la [CLI Railway](https://docs.railway.com/guides/cli) :

   ```bash
   railway ssh
   ```

   Puis, dans le terminal du conteneur (adaptez le chemin si votre `DB_PATH` est différent) :

   ```bash
   node -e 'const{DatabaseSync}=require("node:sqlite");const d=new DatabaseSync("/data/anime-du-jour-prod.db");const q=String.fromCharCode(39);const l=v=>v==null?"NULL":typeof v=="string"?q+v.split(q).join(q+q)+q:String(v);for(const t of["posts","votes"])for(const r of d.prepare("SELECT * FROM "+t).all()){const c=Object.keys(r);console.log("INSERT INTO "+t+" ("+c.join(", ")+") VALUES ("+c.map(k=>l(r[k])).join(", ")+");")}' 2>/dev/null
   ```

   Copiez toutes les lignes `INSERT INTO …` affichées. Faites cet export **avant** de fusionner la migration : ensuite, Railway ne pourra plus reconstruire le bot.
2. Suivez les étapes 1 à 5 de l'installation ci-dessus.
3. **Importer les données (si exportées)**, avant tout nouveau post : Cloudflare → D1 → `anime-du-jour` → **Console**, collez les lignes `INSERT INTO …` et exécutez. Le script `scripts/export-railway.mjs` fait le même export à partir d'un fichier de base local.
4. **Arrêter Railway** : service → **Settings → Delete Service** (ou supprimez le déploiement actif).
5. Faites l'étape 6 (Interactions Endpoint URL) et testez avec `/anime poster`.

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
- `src/jikan.js` : requêtes à MyAnimeList via l'API Jikan, converties au format de la fiche
- `src/db.js` : stockage D1 des posts et des votes
- `src/commands.js` : définition des commandes slash
- `src/config.js` : configuration et heure locale
- `src/i18n.js` : traductions françaises des genres, saisons, formats…

## Limites connues

- MyAnimeList ne fournit les synopsis qu'en anglais. Le reste de la fiche est traduit.
- Le bot utilisait AniList à l'origine. AniList bloque les adresses IP de Cloudflare Workers, d'où le passage à MyAnimeList.
