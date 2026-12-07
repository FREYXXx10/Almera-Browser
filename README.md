# ALM Browser 2.1

Navigateur Windows (Electron/Chromium), design alm : noir/blanc, gras, minuscules.

## Lancer
```powershell
npm install
npm start
```
Installateur : `npm run dist` (dans `dist/`). Mise à jour automatique : voir `MISE-A-JOUR.md`.

## Intégré
- Bloqueur de pubs et traqueurs (liste dans `blocklist.js`), HTTPS automatique (repli en HTTP si le site ne le gère pas), suppression des paramètres de suivi (utm_*, fbclid, gclid…), compteur par page et total
- Onglets : glisser pour réordonner, son coupable par onglet, mise en veille réglable (5 / 10 / 30 min / jamais), retrouvés au démarrage (les onglets en veille ne chargent rien)
- Navigation privée (Ctrl+Maj+N) : les liens ouverts depuis un onglet privé restent privés
- Recherche dans la page (Ctrl+F), page d'erreur claire avec « réessayer » (et rechargement auto au retour d'internet), plein écran vidéo/F11
- Autorisations des sites (caméra, micro, position, notifications) demandées dans une barre, mémorisées par site
- Gestionnaire de téléchargements (Ctrl+J), recherche universelle (Ctrl+K), moteurs de recherche personnalisables
- Accueil : carte « continuer avec ces onglets » (dernières pages visitées, masquable dans les réglages)
- Favoris, historique avec recherche, menu clic droit (correcteur orthographique, copier l'image…), zoom retenu par site, DevTools (F12)
- Fenêtre : taille et position mémorisées, instance unique
- Mise à jour silencieuse : téléchargement en arrière-plan, installation sans assistant au démarrage ou à la fermeture, relance automatique (voir `MISE-A-JOUR.md`)

## Raccourcis
Ctrl+T / W / Maj+T / L / K / R (Maj : sans cache) / F / P / D / H / J, Ctrl+1…9, Ctrl+Tab / PageUp / PageDown,
Alt+←/→ (ou boutons de la souris), Ctrl +/-/0 (pavé numérique et AZERTY pris en charge), F5, F11, F12.
