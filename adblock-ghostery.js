"use strict";
/* ALM Browser — intégration OPTIONNELLE @ghostery/adblocker-electron.
 *
 * PRÊT À ACTIVER mais NON activé par défaut : `@ghostery/adblocker-electron` s'enregistre sur
 * `session.webRequest.onBeforeRequest` (UN SEUL écouteur par session Chromium) et écraserait le
 * `setupProtection` existant. Pour l'activer proprement il faut :
 *   1) retirer le blocage maison (adblockEngine.isBlocked / hostBlocked / isYoutubeAdRequest) de setupProtection ;
 *   2) conserver `mainFrame` tracking-strip + HTTPS + liste blanche PROTECTED via `will-navigate`/`will-redirect` ;
 *   3) `blocker.on('request-blocked'/'request-redirected', ...)` pour compteurs.
 * NON VÉRIFIABLE dans ce sandbox (GPU/réseau + YouTube). Désactivé par défaut.
 *
 * Activation : ALM_ADBLOCK_GHOSTERY=1 ET après avoir fait le re-wiring ci-dessus.
 */
const fs = require("node:fs");
const { ElectronBlocker } = require("@ghostery/adblocker-electron");
const fetchFn = require("cross-fetch");

async function setupGhostery(ses, lists, cachePath) {
  const blocker = await ElectronBlocker.fromLists(fetchFn, lists, {
    enableCompression: true,
    path: cachePath,
    read: fs.promises.readFile,
    write: fs.promises.writeFile
  });
  // NOTE : appeler enableBlockingInSession uniquement après retrait du blocage maison (un seul onBeforeRequest).
  blocker.enableBlockingInSession(ses);
  try { blocker.enableCosmeticFiltering?.(); } catch {}
  return blocker;
}

module.exports = { setupGhostery };
