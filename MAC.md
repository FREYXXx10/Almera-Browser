# macOS — compilation, signature, notarisation

## ce qui est produit

Le workflow `.github/workflows/build-mac.yml` compile, sur un vrai Mac (`macos-latest`), deux architectures :

| fichier | architecture | usage |
| --- | --- | --- |
| `ALM Browser-2.1.11-arm64.dmg` | Apple Silicon (M1/M2/M3/M4) | installation par glisser-déposer |
| `ALM Browser-2.1.11-x64.dmg` | Intel | installation par glisser-déposer |
| `ALM Browser-2.1.11-arm64.zip` | Apple Silicon | mise à jour automatique |
| `ALM Browser-2.1.11-x64.zip` | Intel | mise à jour automatique |
| `latest-mac.yml` | — | index lu par `electron-updater` |

Le DMG contient le fond noir « alm », l'icône de l'app à gauche, la flèche et le raccourci **Applications** à droite. L'identifiant est `com.alm.browser`, la catégorie `public.app-category.utilities`.

Ressources générées depuis `assets/logo.svg` (aucune dépendance externe) :

```bash
npm run mac:assets   # écrit build/icon.icns, build/icon-1024.png, build/dmg-background.png
```

## compilation locale (sur un Mac)

```bash
npm ci
npm run dist:mac     # electron-builder --mac --publish never
```

Les fichiers arrivent dans `dist/`.

## signature : ce qui se passe sans certificat

Un DMG **non signé** s'installe et fonctionne, mais Gatekeeper affiche :

> « ALM Browser » ne peut pas être ouvert car le développeur ne peut pas être vérifié.

Deux contournements, à documenter pour l'utilisateur :

1. clic droit sur l'app → **Ouvrir** → **Ouvrir** (une seule fois) ;
2. ou dans le Terminal :

```bash
xattr -cr "/Applications/ALM Browser.app"
```

Sans signature, la mise à jour automatique macOS est **désactivée proprement** : `macAutoUpdateAllowed()` lance `codesign -dv` sur l'exécutable ; s'il n'est pas signé, aucun appel à `autoUpdater` n'est fait. Le bouton « rechercher une mise à jour » ouvre alors la page GitHub Releases dans le navigateur (`https://github.com/FREYXXx10/Almera-Browser/releases/latest`) au lieu de produire une erreur. Aucun dialogue d'erreur n'apparaît.

## signature + notarisation (recommandé)

Nécessite un compte **Apple Developer Program** (99 $/an).

Secrets à ajouter dans *GitHub → Settings → Secrets and variables → Actions* :

| secret | contenu |
| --- | --- |
| `CSC_LINK` | certificat **Developer ID Application** exporté en `.p12`, encodé en base64 (ou URL/data-URI) |
| `CSC_KEY_PASSWORD` | mot de passe du `.p12` |
| `APPLE_ID` | identifiant Apple du compte développeur |
| `APPLE_APP_SPECIFIC_PASSWORD` | mot de passe d'application généré sur <https://appleid.apple.com> |
| `APPLE_TEAM_ID` | identifiant d'équipe (10 caractères, visible sur developer.apple.com) |

Quand `CSC_LINK` est présent, le workflow ajoute `-c.mac.notarize=true` ; electron-builder signe l'app (hardened runtime + `build/entitlements.mac.plist`) puis la notarise. Sinon il force `CSC_IDENTITY_AUTO_DISCOVERY=false` et produit un DMG non signé.

Créer le `.p12` : Trousseau d'accès → *Mes certificats* → certificat *Developer ID Application* → clic droit → **Exporter**. Puis :

```bash
base64 -i DeveloperID.p12 | pbcopy   # macOS
```

Vérification d'une build signée :

```bash
codesign -dv --verbose=4 "/Applications/ALM Browser.app"
spctl -a -vvv -t install "/Applications/ALM Browser.app"   # doit répondre "accepted"
```

## mise à jour automatique sur macOS

`electron-updater` exige une app **signée** pour remplacer le bundle. Le comportement est donc :

- app signée + notarisée → contrôle au démarrage puis toutes les 2 h, téléchargement silencieux, installation à la fermeture, comme sur Windows ;
- app non signée → aucun contrôle automatique, lien de téléchargement manuel, aucune erreur affichée ;
- build de développement (`npm start`) → auto-update désactivé.

## déclenchement

Le workflow démarre automatiquement **après** le workflow Windows `release` (pour ne pas se faire supprimer ses assets par le nettoyage de la Release), ou manuellement :

*Actions → build-mac → Run workflow* en indiquant le tag (`v2.1.11`).

Il peut aussi être relancé avec le tag vide : il reprend alors le tag du workflow Windows terminé.

## intégration macOS dans l'app

- `titleBarStyle: "hiddenInset"` + `trafficLightPosition` : feux natifs, barre de titre prolongée ; `body.mac` décale le logo et les onglets de 84 px.
- Menu applicatif natif : *ALM Browser* (à propos, vérifier les mises à jour, masquer, quitter), *Fichier*, *Édition*, *Affichage*, *Fenêtre*, *Aide*, avec les raccourcis `Cmd` standard.
- `window-all-closed` ne quitte pas sur macOS ; `activate` rouvre la fenêtre.
- Tous les chemins passent par `app.getPath` (`userData`, `exe`) : aucun chemin Windows codé en dur.
- `uncaughtException` / `unhandledRejection` sont écrits dans `userData/crash.log` (rotation à 1 Mo), jamais dans un dialogue.

## limites connues

- La compilation macOS n'a pas pu être exécutée sur cette machine Windows : elle est validée uniquement par GitHub Actions.
- Sans les secrets Apple, le DMG reste non signé : avertissement Gatekeeper et pas de mise à jour automatique.
- Les builds `arm64` et `x64` sont séparés (pas d'universel) : le fichier distribué est plus petit et `electron-updater` choisit le bon.
