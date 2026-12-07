# mise à jour automatique — ALM Browser

## ce qui se passe

- Au démarrage, l'app installée contrôle GitHub en arrière-plan. La fenêtre principale reste invisible au maximum **2,2 s** : si une petite mise à jour se télécharge vite, un écran noir « mise à jour… » s'affiche à la place, puis l'app s'installe **sans assistant** et se relance.
- Si le téléchargement est long, la fenêtre principale s'ouvre normalement. La mise à jour continue en fond, un toast discret apparaît quand elle est prête, et elle s'installe **à la fermeture** (ou au prochain démarrage).
- Nouveau contrôle **toutes les 2 h** tant que l'app est ouverte.
- En cas de panne réseau, d'erreur ou de Release incomplète : aucun blocage, aucune fenêtre, l'app démarre normalement et réessaiera plus tard.
- Les données (comptes, profils, cookies, cache, favoris, listes du bloqueur) ne sont **jamais** touchées.
- L'installateur NSIS est **toujours silencieux** : aucune fenêtre « installation », même si tu double-cliques l'exe. L'app se relance seule après l'installation.
- La version **portable** (`ALM Browser x.y.z.exe`) ne se met pas à jour toute seule : seuls les installateurs NSIS le font.

## publication : deux méthodes

### 1. en local (CMD)

Créer un token GitHub **classic** avec la seule permission `repo` :
<https://github.com/settings/tokens> → *Generate new token (classic)*.

Dans la session CMD, sans jamais coller le token dans le chat ni dans un fichier du dépôt :

```bat
set GH_TOKEN=ton_token
cd "C:\Users\chris\Documents\Projet par défaut\alm-browser"
npm run release
```

`npm run release` incrémente la version patch, compile, puis publie :

- `ALM-Browser-Setup-x.y.z.exe`
- `ALM-Browser-Setup-x.y.z.exe.blockmap`
- `latest.yml`

La Release est créée **publiée** (jamais en brouillon), avec les trois fichiers. Le script vérifie que `latest.yml` correspond exactement à l'exe (taille + sha512) avant d'envoyer quoi que ce soit.

Pour republier la version déjà présente dans `package.json` (réparer une Release incomplète) :

```bat
npm run release -- same
```

### 2. GitHub Actions (sans compiler en local)

Le workflow `.github/workflows/release.yml` se déclenche quand un tag `v*` est poussé. Il aligne `package.json` sur le tag, compile et publie avec le `GITHUB_TOKEN` du dépôt.

```bat
git tag v2.1.11
git push origin v2.1.11
```

Aucun token personnel n'est nécessaire pour cette méthode. Le dépôt doit rester **public** (sinon l'app installée ne peut pas lire les Releases sans embarquer un token, ce qui est interdit).

Si le code doit rester privé : créer un second dépôt **public** qui ne contient que les Releases, et pointer `build.publish.owner/repo` vers ce dépôt.

### 3. macOS (.dmg)

Le workflow `.github/workflows/build-mac.yml` se déclenche **après** le workflow Windows (ou manuellement) et ajoute les fichiers macOS à la même Release :

- `ALM Browser-x.y.z-arm64.dmg` / `-x64.dmg`
- `ALM Browser-x.y.z-arm64.zip` / `-x64.zip`
- `latest-mac.yml`

Sans secrets Apple, le DMG n'est pas signé : Gatekeeper affiche un avertissement au premier lancement (clic droit → **Ouvrir**, ou `xattr -cr "/Applications/ALM Browser.app"`), et la mise à jour automatique macOS est désactivée au profit d'un lien de téléchargement. Avec `CSC_LINK`, `CSC_KEY_PASSWORD`, `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD` et `APPLE_TEAM_ID`, la build est signée, notarisée et se met à jour toute seule. Détails complets : [MAC.md](MAC.md).

Le nettoyage des assets dans `scripts/release.js` ne supprime que les fichiers Windows : un `.dmg` déjà envoyé par `build-mac` n'est jamais effacé.

## premier test (une seule fois)

1. Installer l'ancienne version (2.1.9 ou antérieure).
2. Publier la version suivante avec une des deux méthodes ci-dessus.
3. Lancer ALM Browser installé : la 2.1.9 possède encore l'ancien système, elle affiche donc **une fois** la fenêtre « mise à jour disponible ». Accepter.
4. À partir de la 2.1.10, refaire le test : installer la version publiée, publier la suivante, relancer. L'installation doit se faire sans aucune fenêtre, sans demande d'administrateur, puis l'app doit revenir sur la nouvelle version avec les données intactes.

Vérifications utiles :

- couper internet puis lancer l'app : elle doit s'ouvrir normalement ;
- publier une mise à jour pendant que l'app est ouverte : elle est détectée au plus tard au contrôle suivant (2 h) ou au redémarrage ;
- dans les Réglages → paramètres avancés → « rechercher une mise à jour », la fenêtre de contrôle reste disponible pour forcer un contrôle manuel.

## sécurité

- Téléchargement HTTPS uniquement ; `electron-updater` vérifie le **sha512** de `latest.yml` et de l'exe avant toute installation.
- Le token GitHub n'est **jamais** embarqué dans l'exe, ni dans `app-update.yml` (qui ne contient que `owner` / `repo`).
- L'installateur NSIS est configuré `oneClick`, `perMachine: false` : installation dans le profil utilisateur, donc aucune élévation administrateur.
- `deleteAppDataOnUninstall: false` : désinstaller ne supprime pas les données.
