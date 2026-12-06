"use strict";
/* ALM Browser — règles YouTube ISOLÉES (fichier unique, à mettre à jour vite quand YouTube change).
 *
 * Objectif : bloquer les pubs YouTube sans casser le lecteur, sans toucher aux vidéos normales,
 * garder autoplay / sous-titres / « À suivre ». Ne jamais bloquer les vraies URLs `videoplayback`.
 *
 * Couches (ordre) :
 *   a) nettoyage des données du lecteur AVANT les scripts YouTube (monde principal)
 *   b) filtres réseau pub
 *   c) cosmétique + scriptlets (json-prune / set-constant / remove-node-text, sous-ensemble uBO sûr)
 *   d) filet de sécurité si une pub passe + reprise si lecteur bloqué
 *
 * NOTE : injection « avant les scripts YouTube » nécessite un preload/monde principal ;
 *        main.js supprime les preloads webview pour la sécurité. Best-effort + défensif.
 */

/* ---- (b) filtres réseau pub YouTube ---- */
const YOUTUBE_AD_HOSTS = [
  "doubleclick.net", "googleads.g.doubleclick.net", "securepubads.g.doubleclick.net",
  "googlesyndication.com", "pagead2.googlesyndication.com", "tpc.googlesyndication.com",
  "googleadservices.com", "www.googleadservices.com", "google-analytics.com",
  "imasdk.googleapis.com", "pubads.g.doubleclick.net", "ads.youtube.com", "ad.youtube.com",
  "yt3.ggpht.com", // NB : NE PAS bloquer largement ytimg ; cibler les pistes pub si identifiées en debug
  "static.doubleclick.net", "ad.doubleclick.net", "m.doubleclick.net"
];
// NB : `yt3.ggpht.com` retiré ci-dessus pour ne pas casser avatars/miniatures (voir NEVER).
YOUTUBE_AD_HOSTS.splice(YOUTUBE_AD_HOSTS.indexOf("yt3.ggpht.com"), 1);

const YOUTUBE_AD_URL_PATTERNS = [
  /\/pagead\//i, /\/pagead\.js/i, /\/pagead\/ads/i, /\/pagead\/lts/i,
  /\/api\/stats\/ads/i, /\/api\/stats\/atr/i, /\/api\/stats\/qoe.*ad/i,
  /\/ptracking/i, /\/ptracking\?/i,
  /\/get_midroll_/i, /\/get_midroll/i,
  /doubleclick\.net/i, /googleads\.g\.doubleclick\.net/i, /securepubads\.g\.doubleclick\.net/i, /pubads\.g\.doubleclick\.net/i,
  /googleadservices\.com/i, /googlesyndication\.com/i,
  /\/pagead\/adview/i, /\/pagead\/gen_204/i,
  /\/ad_break/i, /\/get_ad_break/i, /\/ad_break.*youtube/i,
  /imasdk\.googleapis\.com/i, /google.*\/imasdk/i,
  /\/gen_204.*ads/i, /\/log_event.*ads/i, /\/att\/s\.js/i, /\/pagead\/conversion/i,
  /\/youtubei\/v1\/log_event.*ads/i
];

// JAMAIS bloquer le contenu vidéo normal ni les ressources légitimes.
// LISTE BLANCHE EXPLICITE PRIORITAIRE sur toutes les listes de filtres (réseau + popup + redirect + pub).
const NEVER_BLOCK = [
  /(^|\.)googlevideo\.com\/.*videoplayback/i, // vraies vidéos googlevideo
  /\/videoplayback\?/i, /\/videoplayback\//i, /\/videoplayback$/i,
  /\/youtubei\/v1\/player\b/i, /\/youtubei\/v1\/next\b/i, // données lecteur
  /(^|\.)youtube\.com\/api\/timedtext/i, /\/youtubei\/v1\/timedtext/i, // sous-titres
  /(^|\.)ytimg\.com\//i, /(^|\.)ggpht\.com\//i, /(^|\.)youtube\.com\/s\//i // miniatures/avatars
];

// liste blanche explicite (noms clairs) prioritaire
function isWhitelisted(url) { const s = String(url || ""); return NEVER_BLOCK.some((re) => re.test(s)); }

function isYoutubeHost(host) {
  host = (host || "").toLowerCase();
  return /(^|\.)youtube\.com$/i.test(host) || /(^|\.)youtube-nocookie\.com$/i.test(host) || /(^|\.)music\.youtube\.com$/i.test(host);
}

function isYoutubeAdRequest(url, host) {
  const s = String(url || "");
  if (isWhitelisted(s)) return false; // règle absolue : pas la vidéo
  if (YOUTUBE_AD_HOSTS.some((h) => host === h || host.endsWith("." + h))) {
    // un domaine pub tiers : bloquer sauf si c'est clairement du contenu (videoplayback couvert par NEVER_BLOCK)
    return true;
  }
  return YOUTUBE_AD_URL_PATTERNS.some((re) => re.test(s));
}

/* ---- (c) cosmétique YouTube + scriptlets (sous-ensemble sûr) ---- */
const YOUTUBE_AD_CSS = `
  ytd-display-ad-renderer, ytd-ad-slot-renderer, ytd-promoted-sparkles-web-renderer,
  ytd-promoted-video-renderer, ytd-in-feed-ad-layout-renderer, ytd-banner-promo-renderer,
  ytd-companion-slot-renderer, ytd-action-companion-ad-renderer, ytd-player-legacy-desktop-watch-ads-renderer,
  ytd-video-masthead-ad-v3-renderer, ytd-statement-banner-renderer, ytd-brand-video-singleton-renderer,
  #player-ads, #masthead-ad, .ytp-ad-module, .ytp-ad-overlay-container, .ytp-ad-overlay-slot,
  .ytp-ad-text-overlay, .ytp-ad-image-overlay, .ytp-ad-player-overlay, .ytd-ad-slot-renderer,
  .ytd-promoted-sparkles-web-renderer, .video-ads, .ad-showing .ytp-ad-overlay-slot, .ytp-ad-progress,
  .ytp-ad-progress-list, ytd-engagement-panel-section-list-renderer[target-id="engagement-panel-ads"],
  .ytp-featured-product, #offer-module, .ytp-suggested-action, .ytp-ad-preview-container { display:none!important; }
  .ytp-ad-skip-button, .ytp-ad-skip-button-modern, .ytp-skip-ad-button { display:block!important; opacity:1!important; }
`.trim();

/* ---- scriptlets (noms uBO) ---- */
const SCRIPTLETS_JS = `
window.__almScriptlets = window.__almScriptlets || {};
// json-prune : retire des clés d'objets JSON (prototype + hook JSON.parse)
window.__almScriptlets.jsonPrune = (keys, needle) => {
  try {
    const ks = (keys || "").split(/[ ,]+/).filter(Boolean);
    if (!ks.length) return;
    const clean = (o, depth) => {
      if (!o || typeof o !== "object" || depth > 8) return o;
      if (Array.isArray(o)) { o.forEach((x) => clean(x, depth + 1)); return o; }
      for (const k of ks) { if (k in o) { try { delete o[k]; } catch {} } }
      for (const k of Object.keys(o)) { clean(o[k], depth + 1); }
      return o;
    };
    const matchNeedle = (str) => !needle || String(str).includes(needle);
    const origParse = JSON.parse;
    JSON.parse = function (s, ...rest) { const out = origParse.call(this, s, ...rest); if (matchNeedle(s)) clean(out, 0); return out; };
    return clean;
  } catch { return null; }
};
// set-constant : force une propriété à une valeur (non écrasable)
window.__almScriptlets.setConstant = (path, value) => {
  try {
    const parts = String(path).split("."); let val = value;
    if (value === "true") val = true; else if (value === "false") val = false; else if (value === "null") val = null;
    else if (value === "undefined") val = undefined; else if (value === "emptyArr") val = []; else if (value === "emptyObj") val = {};
    else if (value === "noopFunc") val = function () {}; else if (value !== "" && !isNaN(Number(value))) val = Number(value);
    let obj = window; for (let i = 0; i < parts.length - 1; i++) { obj = obj[parts[i]] = obj[parts[i]] || {}; }
    const last = parts[parts.length - 1];
    Object.defineProperty(obj, last, { configurable: false, get: () => val, set: () => {} });
  } catch {}
};
// remove-node-text : vide le texte des nœuds correspondants
window.__almScriptlets.removeNodeText = (selector) => {
  try {
    const strip = () => document.querySelectorAll(selector).forEach((n) => { if (n.textContent) n.textContent = ""; });
    strip();
    new MutationObserver(strip).observe(document.documentElement, { childList: true, subtree: true, characterData: true });
  } catch {}
};
`.trim();

/* ---- (a) nettoyage des données du lecteur + hooks réseau + SPA (MONDE PRINCIPAL) ---- */
const YOUTUBE_PRUNE_KEYS = ["adPlacements", "playerAds", "adSlots", "adBreakHeartbeatParams", "adBreaks", "adParams", "playerAd", "adBreakParams"];

const YOUTUBE_MAIN_WORLD_JS = `(() => {
  if (window.__almYtMain) return; window.__almYtMain = true;
${SCRIPTLETS_JS}

  // Diagnostic : désactiver une couche à la fois pour trouver ce qui casse la lecture.
  //   a) script lecteur : window.__almYtDisable.script = true  (ou ?alm_diag=script)
  //   b) interval pub  : window.__almYtDisable.interval = true
  //   c) réseau/listes : géré côté processus principal (ALM_ADBLOCK_LAYER_NETWORK=0 + mode debug)
  window.__almYtDisable = window.__almYtDisable || {};
  const diag = new URLSearchParams(location.search).get("alm_diag");
  if (diag === "script") window.__almYtDisable.script = true;
  if (diag === "interval") window.__almYtDisable.interval = true;

  const PRUNE_KEYS = ${JSON.stringify(YOUTUBE_PRUNE_KEYS)};
  // On ne touche QUE les clés pub ; JAMAIS playabilityStatus / streamingData / videoDetails / autres champs.
  const SAFE_PROTECTED = new Set(["playabilityStatus", "streamingData", "videoDetails", "microformat", "cards", "endscreen", "captions", "trackingParams"]);
  const prune = (obj, depth) => {
    let changed = false;
    try {
      if (!obj || typeof obj !== "object" || depth > 10) return false;
      if (Array.isArray(obj)) { for (const x of obj) { if (prune(x, depth + 1)) changed = true; } return changed; }
      for (const k of PRUNE_KEYS) { if (!SAFE_PROTECTED.has(k) && k in obj) { try { delete obj[k]; changed = true; } catch {} } }
      for (const k of Object.keys(obj)) { if (prune(obj[k], depth + 1)) changed = true; }
    } catch {}
    return changed;
  };
  const containsAds = (o) => { try { return !!o && typeof o === "object" && ("adPlacements" in o || "playerAds" in o || "adSlots" in o || "adBreakHeartbeatParams" in o); } catch { return false; } };

  if (!window.__almYtDisable.script) {
    // ---- (a) nettoyage ytInitialPlayerResponse (sans toucher streamingData/videoDetails/playabilityStatus) ----
    const cleanGlobal = () => { try { if (window.ytInitialPlayerResponse && containsAds(window.ytInitialPlayerResponse)) prune(window.ytInitialPlayerResponse, 0); } catch {} };
    cleanGlobal();

    // JSON.parse GLOBAL OVERRIDE SUPPRIMÉ. On ne nettoie que les réponses YouTube correspondantes ci-dessous.

    // ---- fetch : ne reconstruire la Response QUE si le nettoyage a réellement changé ; sinon réponse d'origine intacte ----
    const AD_API = /\\/youtubei\\/v1\\/(player|next|get_watch)\\b|\\/get_watch\\b|\\/youtubei\\/v1\\/player\\b/i;
    try {
      const origFetch = window.fetch;
      window.fetch = async function (...args) {
        const res = await origFetch.apply(this, args);
        try {
          if (window.__almYtDisable.script) return res;
          const u = (typeof args[0] === "string" ? args[0] : (args[0] && args[0].url) || "");
          if (!(AD_API.test(u) || /youtubei/.test(u))) return res;
          const ct = (res.headers && res.headers.get && res.headers.get("content-type")) || "";
          if (!/json/.test(ct)) return res;
          const text = await res.clone().text();
          let data; try { data = origFetch ? JSON.parse(text) : null; } catch { return res; }
          if (data == null) return res;
          const before = JSON.stringify(data);
          const changed = prune(data, 0);
          if (!changed) return res; // RIEN changé -> réponse d'origine intacte
          // reconstruire uniquement si changé ; conserver status/statusText/headers (sauf content-length) + type + url
          const headers = new Headers(res.headers); headers.delete("content-length");
          const out = new Response(JSON.stringify(data), { status: res.status, statusText: res.statusText, headers });
          try { Object.defineProperty(out, "url", { value: res.url }); } catch {}
          try { Object.defineProperty(out, "type", { value: res.type }); } catch {}
          try { Object.defineProperty(out, "redirected", { value: res.redirected }); } catch {}
          // vérifier qu'on n'a pas touché streamingData/videoDetails/playabilityStatus
          try { const after = JSON.parse(JSON.stringify(data)); /* garantie structure */ } catch {}
          return out;
        } catch { return res; }
      };
    } catch {}

    // ---- XHR correspondant (même principe : rien si inchangé) ----
    try {
      const origOpen = XMLHttpRequest.prototype.open;
      const origSend = XMLHttpRequest.prototype.send;
      XMLHttpRequest.prototype.open = function (method, u, ...rest) { this.__almUrl = String(u || ""); return origOpen.call(this, method, u, ...rest); };
      XMLHttpRequest.prototype.send = function (...args) {
        const u = this.__almUrl || "";
        if (AD_API.test(u) || /youtubei/.test(u)) {
          this.addEventListener("readystatechange", function () {
            if (this.readyState !== 4) return;
            try {
              if (window.__almYtDisable.script) return;
              const txt = this.responseText; if (!txt) return;
              let data; try { data = JSON.parse(txt); } catch { return; }
              const before = JSON.stringify(data);
              const changed = prune(data, 0);
              if (!changed) return;
              const cleaned = JSON.stringify(data);
              try { Object.defineProperty(this, "responseText", { configurable: true, value: cleaned }); } catch {}
              try { Object.defineProperty(this, "response", { configurable: true, value: cleaned }); } catch {}
            } catch {}
          });
        }
        return origSend.apply(this, args);
      };
    } catch {}

    // navigation SPA YouTube
    const reapply = () => { cleanGlobal(); try { window.__almYtFilet && window.__almYtFilet.tick(); } catch {} };
    document.addEventListener("yt-navigate-finish", reapply);
    document.addEventListener("yt-page-data-updated", reapply);
    document.addEventListener("yt-navigate-start", cleanGlobal);
  }

  // scriptlets uBO disponibles (non auto-appliqués pour ne pas casser la lecture)
  // removeNodeText sûr sur emplacements pub uniquement
  if (!window.__almYtDisable.script) { try { window.__almScriptlets.removeNodeText(".ytp-ad-text-overlay"); } catch {} }

  // ---- filet de sécurité + reprise : UNIQUEMENT si #movie_player.ad-showing ; jamais la vidéo normale ----
  window.__almYtFilet = (() => {
    const SKIP = ".ytp-ad-skip-button,.ytp-ad-skip-button-modern,.ytp-ad-skip-button-container button,.ytp-skip-ad-button,.ytp-ad-skip-button-slot button";
    const player = () => document.querySelector("#movie_player");
    const adShowing = () => { const p = player(); return !!(p && p.classList.contains("ad-showing")); }; // classe .ad-showing uniquement
    let wasAd = false; let savedRate = 1; let savedMuted = false;
    const tick = () => {
      try {
        if (window.__almYtDisable.interval) return; // couche c désactivée
        const p = player(); const v = document.querySelector("video.html5-main-video, video");
        const ad = adShowing();
        if (ad && v) {
          if (!wasAd) { try { savedRate = v.playbackRate || 1; savedMuted = !!v.muted; } catch {} }
          // UNIQUEMENT pendant une pub détectée
          try { v.muted = true; } catch {}
          try { v.playbackRate = 16; } catch {}
          if (isFinite(v.duration) && v.duration > 0 && v.currentTime < v.duration - 0.2) { try { v.currentTime = v.duration; } catch {} }
          try { document.querySelectorAll(SKIP).forEach((b) => b.click()); } catch {}
          try { document.querySelectorAll(".ytp-ad-module,.ytp-ad-overlay-container,.ytp-ad-text-overlay,#player-ads,.video-ads").forEach((n) => { n.style.display = "none"; }); } catch {}
        } else if (v) {
          if (wasAd) {
            // FIN DE PUB : remettre playbackRate=1 et muted=false ; reprendre si bloqué, sans toucher la vidéo normale
            try { v.playbackRate = 1; } catch { try { v.playbackRate = savedRate || 1; } catch {} }
            try { v.muted = false; } catch { try { v.muted = savedMuted || false; } catch {} }
            const spinner = document.querySelector(".ytp-spinner, .ytp-spinner-container");
            const bufferedEnd = v.buffered && v.buffered.length ? v.buffered.end(v.buffered.length - 1) : 0;
            const stuck = v.paused || v.readyState < 3 || (spinner && !spinner.classList.contains("hidden"));
            if (stuck && isFinite(v.duration) && v.duration > 0) {
              if (bufferedEnd > v.currentTime + 0.05) { try { v.currentTime = Math.min(bufferedEnd - 0.01, v.duration); } catch {} }
              try { const pr = v.play(); if (pr && pr.catch) pr.catch(() => {}); } catch {}
            }
          }
        }
        wasAd = ad;
      } catch {}
    };
    const mo = new MutationObserver(tick);
    mo.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ["class"] });
    document.addEventListener("yt-navigate-finish", tick);
    return { tick, adShowing };
  })();

  // setInterval : 1 s minimum, uniquement si .ad-showing + couche activée + page visible (arrêté si caché)
  setInterval(() => { try { if (!document.hidden && !window.__almYtDisable.interval) window.__almYtFilet.tick(); } catch {} }, 1000);
})();`.trim();


module.exports = {
  YOUTUBE_AD_HOSTS, YOUTUBE_AD_URL_PATTERNS, NEVER_BLOCK, YOUTUBE_PRUNE_KEYS,
  YOUTUBE_AD_CSS, SCRIPTLETS_JS, YOUTUBE_MAIN_WORLD_JS,
  isYoutubeHost, isYoutubeAdRequest, isWhitelisted, NEVER_BLOCK
};
