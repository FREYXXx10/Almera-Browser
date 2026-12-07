try { require("node:module").enableCompileCache(); } catch {} // démarrage plus rapide (cache V8)
const { app, BrowserWindow, session, Menu, ipcMain, clipboard, shell, nativeTheme, screen, dialog, Notification } = require("electron");
const { autoUpdater } = require("electron-updater");
const path = require("node:path");
const fs = require("node:fs");
const { BLOCKED_DOMAINS } = require("./blocklist");
const { AdBlockEngine, BUILTIN_COSMETIC } = require("./adblock-engine");
const { Accounts } = require("./accounts");
const { YOUTUBE_AD_CSS, YOUTUBE_MAIN_WORLD_JS, isYoutubeHost, isYoutubeAdRequest, NEVER_BLOCK } = require("./youtube-rules");
const { DEFAULTS: SETTINGS_DEFAULTS, RESTART_KEYS, SECTIONS: SETTINGS_SECTIONS } = require("./settings-schema");

/* ---------- Réglages persistants (settings.json) ----------
   Chargés AVANT toute création de session : certains flags Chromium ne peuvent plus changer ensuite. */
const settingsPath = path.join(app.getPath("userData"), "settings.json");
function sanitizeSetting(key, value) {
  if (!Object.prototype.hasOwnProperty.call(SETTINGS_DEFAULTS, key)) return undefined;
  const def = SETTINGS_DEFAULTS[key];
  if (typeof def === "boolean") return typeof value === "boolean" ? value : def;
  if (typeof def === "number") { const n = Number(value); return Number.isFinite(n) ? Math.round(n) : def; }
  if (Array.isArray(def)) return Array.isArray(value) ? value.filter((v) => typeof v === "string").slice(0, 12) : def;
  if (typeof def === "string") return typeof value === "string" ? value.slice(0, 500) : def;
  return undefined;
}
let settings = { ...SETTINGS_DEFAULTS };
try {
  const saved = JSON.parse(fs.readFileSync(settingsPath, "utf8"));
  for (const k of Object.keys(saved)) { const v = sanitizeSetting(k, saved[k]); if (v !== undefined) settings[k] = v; }
} catch {}
function saveSettings() { try { fs.writeFileSync(settingsPath, JSON.stringify(settings)); } catch {} }

/* ---------- Trace des fenêtres / onglets / popups ----------
   Journal horodaté dans userData/window-trace.log : toute création de fenêtre ou
   d'onglet, toute demande window.open et toute navigation principale. Sert à
   prouver qu'aucune ouverture parasite ne se produit. Rotation à 1 Mo. */
const windowTracePath = path.join(app.getPath("userData"), "window-trace.log");
let traceWrites = 0;
function traceWindow(kind, data, withStack) {
  try {
    if (++traceWrites % 200 === 0) {
      try { if (fs.statSync(windowTracePath).size > 1024 * 1024) fs.renameSync(windowTracePath, windowTracePath + ".old"); } catch {}
    }
    const stack = withStack ? " | " + String((new Error().stack || "").split("\n").slice(2, 6).join(" <- ")) : "";
    fs.appendFile(windowTracePath, `${new Date().toISOString()} ${kind} ${JSON.stringify(data || {})}${stack}\n`, () => {});
  } catch {}
}
app.on("browser-window-created", (_e, w) => {
  let type = "window";
  try { type = w.webContents.getType(); } catch {}
  traceWindow("BrowserWindow", { id: w.id, type, visible: w.isVisible() }, true);
});

/* ---- Mode debug adblock : journalise les requêtes pendant les pubs ----
   Activer : ALM_ADBLOCK_DEBUG=1 (variable d'environnement) ou réglage debug. */
const ADBLOCK_DEBUG = /^(1|true|yes|on)$/i.test(process.env.ALM_ADBLOCK_DEBUG || "");
let adblockDebug = ADBLOCK_DEBUG;
function adlog(...args) { if (adblockDebug) { try { console.log("[adblock]", ...args); } catch {} } }

/* ---- Diagnostic par couche (désactiver une couche à la fois) ----
   couche réseau/listes : ALM_ADBLOCK_LAYER_NETWORK=0 ; (script YouTube + interval : window.__almYtDisable… côté page) */
const LAYER_NETWORK = !/^(0|false|no|off)$/i.test(process.env.ALM_ADBLOCK_LAYER_NETWORK || "");

// Rapidité : cache de compilation V8 (démarrage, ligne 1) + accélération GPU par défaut d'Electron.
// On ne force aucun flag GPU (ne pas casser les machines sans GPU) ; on coupe le travail de fond inutile.
try {
  if (settings.hardwareAcceleration === false) app.disableHardwareAcceleration();
  else {
    // accélération matérielle ACTIVE (ne pas app.disableHardwareAcceleration, pas de --disable-gpu).
    app.commandLine.appendSwitch("enable-gpu-rasterization");
    app.commandLine.appendSwitch("ignore-gpu-blocklist");
  }
  // cache HTTP + connexions conservés par défaut ; désactivables depuis les réglages (redémarrage).
  if (settings.httpCache === false) app.commandLine.appendSwitch("disable-http-cache");
  if (settings.smoothScroll === false) app.commandLine.appendSwitch("disable-smooth-scrolling");
  // on coupe uniquement le travail de fond inutile, sans couper la connexion des pages.
  app.commandLine.appendSwitch("disable-component-update");
  app.commandLine.appendSwitch("disable-domain-reliability");
} catch {}

const PART_NORMAL = "persist:main"; // session persistante : cookies, cache HTTP, connexions conservés
const PART_PRIVATE = "alm-private";

/* ---------- Journal global des erreurs (Windows et macOS) ----------
   Aucun dialogue d'erreur : uncaughtException et unhandledRejection sont écrits
   dans userData/crash.log, avec rotation, puis l'application continue. */
const crashLogPath = path.join(app.getPath("userData"), "crash.log");
function logCrash(kind, err) {
  try {
    const detail = err && (err.stack || err.message || String(err)) || String(err);
    try { if (fs.statSync(crashLogPath).size > 1024 * 1024) fs.renameSync(crashLogPath, crashLogPath + ".old"); } catch {}
    fs.appendFileSync(crashLogPath, `[${new Date().toISOString()}] ${kind} ${detail}\n`);
  } catch {}
  try { console.error("ALM " + kind + ":", err); } catch {}
}
process.on("uncaughtException", (err) => logCrash("uncaughtException", err));
process.on("unhandledRejection", (reason) => logCrash("unhandledRejection", reason));

const IS_MAC = process.platform === "darwin";
const RELEASES_URL = "https://github.com/FREYXXx10/Almera-Browser/releases/latest";

let win = null;
let uiReady = false;
let startupHold = false;          // fenêtre principale retenue le temps du contrôle de mise à jour au démarrage
let startupGateTimer = 0;
let mainWindowReady = false;
let mainWindowShowPending = false;
let adblockOn = settings.blockAds !== false; // réglage persistant (settings.json)
const pendingUrls = [];

app.setAppUserModelId("com.alm.browser");
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) app.quit(); // une seule instance : deux fenêtres sur le même profil le corrompent

// validation expéditeur : processus UI + frame interne (index.html), pas une page web
const fromUI = (e) => {
  if (!win || win.isDestroyed() || e.sender !== win.webContents) return false;
  try {
    const f = e.senderFrame;
    if (!f) return true; // pas de frame exposée : on reste strict sur e.sender
    const u = (f.url || "").toLowerCase();
    if (u.startsWith("javascript:") || u.startsWith("data:") || u.startsWith("file:///")) {
      // fichier interne app uniquement
      return /(^|\/)index\.html(\?|#|$)/.test(u) || u.endsWith("index.html");
    }
    return u === "" || u.startsWith("file://");
  } catch { return false; }
};
const send = (channel, payload) => {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
};

/* ---------- Petits fichiers d'état (userData) ---------- */
const dataFile = (name) => path.join(app.getPath("userData"), name);
function readJson(name, fallback) {
  try { return JSON.parse(fs.readFileSync(dataFile(name), "utf8")); } catch { return fallback; }
}
const pendingWrites = new Map(); // nom -> { value, timer }
function writeJson(name, value) { // écriture différée et asynchrone : jamais bloquante
  const old = pendingWrites.get(name);
  if (old) clearTimeout(old.timer);
  const timer = setTimeout(() => {
    pendingWrites.delete(name);
    fs.writeFile(dataFile(name), JSON.stringify(value), () => {});
  }, 400);
  pendingWrites.set(name, { value, timer });
}
function flushWrites() { // à la fermeture : on écrit tout de suite ce qui était en attente
  for (const [name, { value, timer }] of pendingWrites) {
    clearTimeout(timer);
    try { fs.writeFileSync(dataFile(name), JSON.stringify(value)); } catch {}
  }
  pendingWrites.clear();
}

/* ---------- Réseau local / HTTPS ---------- */
function isLocalHost(h) {
  if (!h.includes(".") || h.startsWith("[")) return true; // intranet, IPv6
  if (h.endsWith(".local") || h.endsWith(".localhost") || h.endsWith(".lan") || h.endsWith(".home.arpa")) return true;
  const m = h.match(/^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/);
  if (!m) return false;
  const a = +m[1], b = +m[2];
  return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31);
}

const httpsFallback = new Set();   // hôtes dont la version HTTPS échoue : on les laisse en HTTP
const recentUpgrades = new Map();  // hôte -> instant de la dernière redirection forcée
// Paramètres de pistage retirés des adresses de page (utm_*, fbclid, gclid…).
const TRACKING_PARAM = /^(utm_[a-z0-9_]+|fbclid|gclid|dclid|gbraid|wbraid|msclkid|yclid|twclid|igshid|mc_eid|_hsenc|_hsmi|mkt_tok|vero_id)$/i;

function stripTracking(url) {
  if (url.search.length < 2) return false;
  const parts = url.search.slice(1).split("&");
  const kept = parts.filter((p) => !TRACKING_PARAM.test(p.split("=")[0]));
  if (kept.length === parts.length) return false;
  url.search = kept.length ? "?" + kept.join("&") : "";
  return true;
}

/* ---------- Adblock ---------- */
const counts = new Map(); // webContentsId -> nombre de requêtes bloquées sur la page
const hostCache = new Map();
let total = 0;
let dirty = false;
let adsTotal = 0;      // publicités réellement bloquées
let trackersTotal = 0; // traqueurs réellement bloqués

// Véritable moteur de filtrage (EasyList/EasyPrivacy + perso + domaines). Réutilise blocklist.js.
const adblockEngine = new AdBlockEngine();
adblockEngine.loadDomains(BLOCKED_DOMAINS, "alm-blocklist"); // ne rien perdre de l'existant

// Listes reconnues + uBlock + Quick fixes + Peter Lowe + anti-popups/annoyances + perso. Cache disque + auto 24h + repli cache.
const FILTER_LISTS = [
  { name: "EasyList", url: "https://easylist.to/easylist/easylist.txt" },
  { name: "EasyPrivacy", url: "https://easylist.to/easylist/easyprivacy.txt" },
  { name: "uBlock filters", url: "https://raw.githubusercontent.com/uBlockOrigin/uAssets/master/filters/filters.txt" },
  { name: "uBlock filters – Quick fixes", url: "https://raw.githubusercontent.com/uBlockOrigin/uAssets/master/filters/quick-fixes.txt" },
  { name: "uBlock filters – Badware risks", url: "https://raw.githubusercontent.com/uBlockOrigin/uAssets/master/filters/badware.txt" },
  { name: "uBlock filters – Privacy", url: "https://raw.githubusercontent.com/uBlockOrigin/uAssets/master/filters/privacy.txt" },
  { name: "uBlock filters – Annoyances", url: "https://raw.githubusercontent.com/uBlockOrigin/uAssets/master/filters/annoyances-others.txt" },
  { name: "Fanboy anti-popups", url: "https://raw.githubusercontent.com/easylist/easylist/master/fanboy-addon/fanboy_annoyance.txt" },
  { name: "Peter Lowe's ad and tracking server list", url: "https://pgl.yoyo.org/adservers/serverlist.php?hostformat=hosts&showintro=0&mimetype=plaintext" }
];
let filterLists = FILTER_LISTS.map((l) => ({ ...l, enabled: true }));

function hostBlocked(host) {
  let r = hostCache.get(host);
  if (r !== undefined) return r;
  r = false;
  for (let h = host; h.includes("."); h = h.slice(h.indexOf(".") + 1)) {
    if (BLOCKED_DOMAINS.has(h)) { r = true; break; }
  }
  if (hostCache.size > 20000) hostCache.clear();
  hostCache.set(host, r);
  return r;
}

function countBlocked(id, kind, info) {
  if (id != null) counts.set(id, (counts.get(id) || 0) + 1);
  total++;
  if (kind === "tracker") trackersTotal++; else adsTotal++;
  dirty = true;
  scheduleFlush();
  adlog("BLOCKED", kind, info || "");
}

function setupProtection(ses) {
  ses.webRequest.onBeforeRequest({ urls: ["http://*/*", "https://*/*", "ws://*/*", "wss://*/*"] }, (details, callback) => {
    let url;
    try { url = new URL(details.url); } catch { return callback({}); }

    // Navigation principale : nettoyage des liens et passage HTTPS, même si le blocage des pubs est coupé.
    if (details.resourceType === "mainFrame") {
      let changed = false;
      const protectedNav = isProtectedUrl(url.toString());
      if (!protectedNav && settings.stripTracking && details.method === "GET" && stripTracking(url)) changed = true;
      // Passage automatique en HTTPS (sauf réseau local ou site qui ne le supporte pas).
      if (settings.httpsOnly && url.protocol === "http:" && !isLocalHost(url.hostname) && !httpsFallback.has(url.hostname)) {
        url.protocol = "https:";
        recentUpgrades.set(url.hostname, Date.now());
        changed = true;
      }
      // (on ne bloque pas la navigation principale : règle absolue anti-casse ; les redirections pub sont traitées par popup + sous-ressources)
      return callback(changed ? { redirectURL: url.toString() } : {});
    }

    // Le reste (publicités, traqueurs, tiers) ne s'applique que si la protection est active.
    if (!adblockOn || !adblockEngine.enabled) return callback({});

    // liste blanche prioritaire : ne jamais filtrer ni modifier (connexion Google, statiques, paiement, auth).
    if (isProtectedUrl(url.toString())) return callback({});

    // Mode strict : requêtes tierces bloquées (hors page principale, hôtes protégés et exceptions).
    if (settings.thirdPartyRequests && details.resourceType !== "mainFrame" && isThirdParty(details) && !NEVER_BLOCK.some((re) => re.test(details.url))) {
      countBlocked(details.webContentsId, "tracker", "tiers " + details.resourceType + " " + details.url);
      return callback({ cancel: true });
    }

    // Site désactivé ? on laisse tout passer.
    const pageHost = (details.frameUrl ? hostOfSafe(details.frameUrl) : "") || hostOfSafe(details.referrer || "") || hostOfSafe(details.initiator || "");
    if (pageHost && adblockEngine.isSiteDisabled(pageHost)) return callback({});

    // Pings d'audit des liens (<a ping>) et beacons : uniquement du pistage.
    if (details.resourceType === "ping") {
      if (settings.blockTrackers) { countBlocked(details.webContentsId, "tracker"); return callback({ cancel: true }); }
      return callback({});
    }

    // Véritable moteur de filtrage au niveau REQUÊTES RÉSEAU.
    const sourceUrl = details.frameUrl || details.referrer || details.initiator || "";
    const urlStr = url.toString();

    // Règle absolue YouTube : ne JAMAIS bloquer la vidéo normale / videoplayback / sous-titres / ressources légitimes.
    if (NEVER_BLOCK.some((re) => re.test(urlStr))) {
      adlog("allow", details.resourceType, urlStr);
      return callback({});
    }

    // Filtres réseau pub YouTube spécifiques (pagead, api/stats/ads, ptracking, get_midroll_, doubleclick, googleads, pubads, imasdk…).
    if (LAYER_NETWORK && settings.youtubeAds && isYoutubeAdRequest(urlStr, url.hostname)) {
      countBlocked(details.webContentsId, "ad", details.resourceType + " " + urlStr);
      return callback({ cancel: true });
    }

    const verdict = LAYER_NETWORK ? adblockEngine.isBlocked(urlStr, {
      type: details.resourceType, resourceType: details.resourceType,
      sourceUrl, pageUrl: sourceUrl, referrer: details.referrer
    }) : { blocked: false };
    if (verdict.blocked) {
      // Les traqueurs peuvent être laissés passer si l'utilisateur le demande (réglage).
      if (verdict.kind === "tracker" && !settings.blockTrackers && !isYoutubeAdRequest(urlStr, url.hostname)) return callback({});
      countBlocked(details.webContentsId, verdict.kind === "tracker" ? "tracker" : "ad", details.resourceType + " " + urlStr);
      return callback({ cancel: true });
    }
    adlog("allow", details.resourceType, urlStr); // mode debug : ce qui passe à travers

    // Conservation du blocage de domaines historique (sécurité + liste ALM) — sans casser les exceptions @@.
    if (LAYER_NETWORK && !NEVER_BLOCK.some((re) => re.test(urlStr)) && hostBlocked(url.hostname)) {
      countBlocked(details.webContentsId, /hotjar|analytic|track|pixel|beacon|metric|stat/i.test(url.hostname) ? "tracker" : "ad", details.resourceType + " " + urlStr);
      return callback({ cancel: true });
    }

    callback({});
  });
}

function hostOfSafe(u) { try { return new URL(u).hostname.toLowerCase(); } catch { return ""; } }

// Domaine « principal » approximatif (exemple.com, exemple.co.uk) pour distinguer first/third-party.
function siteKey(host) {
  const h = String(host || "").toLowerCase().replace(/^www\./, "");
  const parts = h.split(".");
  return parts.length <= 2 ? h : parts.slice(-2).join(".");
}
// Une requête est tierce si son domaine diffère de celui de la page qui la déclenche.
function isThirdParty(details) {
  if (!details) return false;
  const target = hostOfSafe(details.url);
  const page = hostOfSafe(details.frameUrl || details.referrer || details.initiator || "");
  if (!target || !page) return false;
  return siteKey(target) !== siteKey(page);
}

/* LISTE BLANCHE PRIORITAIRE : jamais filtrer NI modifier ces domaines (connexion Google, statiques, paiement, auth).
   Prioritaire sur toutes les listes de filtres + script YouTube. */
const PROTECTED_HOSTS = ["accounts.google.com", "gstatic.com", "googleapis.com", "googleusercontent.com",
  "pay.google.com", "payments.google.com", "accounts.youtube.com", "myaccount.google.com", "signin.google.com",
  // paiement / connexion courants
  "stripe.com", "checkout.stripe.com", "paypal.com", "checkout.shopify.com", "shopify.com", "braintreepayments.com",
  "adyen.com", "klarna.com", "appleid.apple.com", "login.microsoftonline.com", "login.live.com", "auth0.com"];
const PROTECTED_PATH = [/(^|\.)google\.[a-z.]+\/signin/i, /(^|\.)google\.[a-z.]+\/accounts\//i];
function isProtectedUrl(url) {
  let u; try { u = new URL(url); } catch { return false; }
  const h = u.hostname.toLowerCase();
  if (PROTECTED_HOSTS.some((d) => h === d || h.endsWith("." + d))) return true; // inclut *.gstatic.com, *.googleapis.com, *.google.com
  if (PROTECTED_PATH.some((re) => re.test(u.hostname + u.pathname))) return true; // *.google.com/signin, /accounts/
  return false;
}

// Redirections publicitaires : bloquer vers des domaines pub (will-redirect / will-navigate).
function blockAdRedirectFactory(contents) {
  return (e, url) => {
    if (!adblockOn || !adblockEngine.enabled || !LAYER_NETWORK) return;
    if (isProtectedUrl(url)) return; // jamais de redirection bloquée sur connexion/paiement
    const host = hostOfSafe(url);
    const pageHost = hostOfSafe(contents.getURL());
    if (pageHost && adblockEngine.isSiteDisabled(pageHost)) return;
    if (NEVER_BLOCK.some((re) => re.test(String(url)))) return; // jamais la vidéo
    if (hostBlocked(host) || (settings.youtubeAds && isYoutubeAdRequest(url, host))) {
      try { e.preventDefault(); } catch {}
      countBlocked(contents.id, "ad", "redirect " + url);
    }
  };
}

// Intégration @ghostery/adblocker-electron prête (non activée : conflit onBeforeRequest, non vérifiable ici).
// const { setupGhostery } = require("./adblock-ghostery"); // re-wiring séparé requis.

// Compatibilité YouTube : CSS + scriptlets/nettoyage lecteur en MONDE PRINCIPAL (défensif, idempotent).
function injectYouTube(contents) {
  if (!settings.youtubeAds) return;
  if (!adblockOn || !adblockEngine.enabled || contents.isDestroyed()) return;
  let host = ""; try { host = new URL(contents.getURL()).hostname.toLowerCase(); } catch {}
  if (!isYoutubeHost(host)) return; // script YouTube UNIQUEMENT sur youtube.com
  if (adblockEngine.isSiteDisabled(host)) return;
  contents.insertCSS(YOUTUBE_AD_CSS).catch(() => {});
  // diagnostic couche par couche : ALM_ADBLOCK_YT_SCRIPT=0 (a) / ALM_ADBLOCK_YT_INTERVAL=0 (c)
  const disableScript = /^(0|false|no|off)$/i.test(process.env.ALM_ADBLOCK_YT_SCRIPT || "");
  const disableInterval = /^(0|false|no|off)$/i.test(process.env.ALM_ADBLOCK_YT_INTERVAL || "");
  const flags = JSON.stringify({ script: disableScript, interval: disableInterval });
  // executeJavaScript injecte dans le monde principal de la page.
  contents.executeJavaScript("window.__almYtDisable=Object.assign(window.__almYtDisable||{}," + flags + ");").catch(() => {})
    .then(() => contents.executeJavaScript(YOUTUBE_MAIN_WORLD_JS)).catch(() => {});
}

/* ---------- Permissions (caméra, micro, position, notifications…) ---------- */
const AUTO_ALLOW = new Set(["fullscreen", "clipboard-sanitized-write", "pointerLock"]);
const PERM_LABELS = {
  geolocation: "connaître ta position",
  notifications: "t’envoyer des notifications",
  "clipboard-read": "lire ton presse-papiers"
};
const permStore = { normal: readJson("permissions.json", {}), private: {} };
const pendingPerms = new Map();
let permSeq = 0;

const isPrivateSession = (ses) => ses === session.fromPartition(PART_PRIVATE);
const permKey = (origin, permission) => origin + "|" + permission;

function permissionLabel(permission, details) {
  if (permission !== "media") return PERM_LABELS[permission] || null;
  const t = (details && details.mediaTypes) || [];
  const cam = t.includes("video"), mic = t.includes("audio");
  return cam && mic ? "utiliser ta caméra et ton micro" : cam ? "utiliser ta caméra" : mic ? "utiliser ton micro" : "accéder à tes périphériques média";
}

function setupPermissions(ses) {
  const bucket = () => (isPrivateSession(ses) ? permStore.private : permStore.normal);
  ses.setPermissionCheckHandler((_wc, permission, requestingOrigin) => {
    if (AUTO_ALLOW.has(permission)) return true;
    if (permission === "notifications" && !settings.allowNotifications) return false;
    return bucket()[permKey(requestingOrigin, permission)] === true;
  });
  ses.setPermissionRequestHandler((_wc, permission, callback, details) => {
    if (AUTO_ALLOW.has(permission)) return callback(true);
    if (permission === "notifications" && !settings.allowNotifications) return callback(false); // refus automatique
    const label = permissionLabel(permission, details);
    let origin = "";
    try { origin = new URL(details.requestingUrl).origin; } catch {}
    if (!label || !origin || origin === "null") return callback(false);
    const known = bucket()[permKey(origin, permission)];
    if (known !== undefined) return callback(known);
    const id = ++permSeq;
    const timer = setTimeout(() => answer(id, false, true), 90000);
    pendingPerms.set(id, { callback, timer, origin, permission, priv: isPrivateSession(ses) });
    send("alm:permission", { id, host: origin.replace(/^https?:\/\//, ""), label });
  });
}

function answer(id, allow, expired = false) {
  const p = pendingPerms.get(id);
  if (!p) return;
  pendingPerms.delete(id);
  clearTimeout(p.timer);
  try { p.callback(allow); } catch {}
  if (expired) return; // pas de réponse : refusé cette fois, sans mémoriser
  const bucket = p.priv ? permStore.private : permStore.normal;
  bucket[permKey(p.origin, p.permission)] = allow;
  if (!p.priv) writeJson("permissions.json", permStore.normal);
}

ipcMain.on("alm:permission-answer", (e, id, allow) => { if (fromUI(e)) answer(id, !!allow); });
ipcMain.on("alm:permission-reset", (e) => {
  if (!fromUI(e)) return;
  permStore.normal = {};
  permStore.private = {};
  writeJson("permissions.json", {});
});

/* ---------- Téléchargements ---------- */
const downloads = new Map();   // id -> entrée affichable
const activeItems = new Map(); // id -> DownloadItem en cours
let dlSeq = 0;
let dlDirty = false;

function uniquePath(dir, name) {
  const ext = path.extname(name);
  const base = path.basename(name, ext);
  let p = path.join(dir, name);
  for (let i = 1; fs.existsSync(p); i++) p = path.join(dir, `${base} (${i})${ext}`);
  return p;
}

// Extensions à risque : on demande confirmation avant d'enregistrer.
const RISKY_EXT = /\.(exe|msi|msix|bat|cmd|com|scr|pif|ps1|psm1|vbs|vbe|js|jse|wsf|wsh|hta|jar|lnk|reg|dll|sys|apk|dmg|pkg|deb|rpm)$/i;
const SAFE_OPEN_EXT = /\.(pdf|txt|md|csv|log|json|xml|html?|png|jpe?g|gif|webp|bmp|svg|mp4|webm|mkv|mp3|wav|ogg|flac|zip|rar|7z)$/i;
const downloadDir = () => {
  const d = settings.downloadDir;
  try { if (d && fs.existsSync(d) && fs.statSync(d).isDirectory()) return d; } catch {}
  return app.getPath("downloads");
};

function trackDownload(item, isPrivate) {
  const id = `${Date.now()}-${++dlSeq}`;
  const dir = downloadDir();
  const ask = settings.askSave === true;
  const filePath = ask ? "" : uniquePath(dir, item.getFilename());
  if (!ask) item.setSavePath(filePath); // sinon : boîte de dialogue « enregistrer sous » de Chromium
  const name = path.basename(filePath || item.getFilename());
  const entry = { id, name, path: filePath, received: 0, total: item.getTotalBytes(), state: "progressing", private: isPrivate, time: Date.now() };
  downloads.set(id, entry);
  activeItems.set(id, item);
  dlDirty = true;
  scheduleFlush();

  // Fichier à risque : on met en pause et on demande confirmation (réglage sécurité).
  if (settings.blockDangerous && RISKY_EXT.test(item.getFilename()) && !isPrivate) {
    try { item.pause(); } catch {}
    dialog.showMessageBox(win || undefined, {
      type: "warning", buttons: ["télécharger", "annuler"], defaultId: 1, cancelId: 1, noLink: true,
      title: "fichier à risque", message: "télécharger « " + item.getFilename() + " » ?",
      detail: "Ce type de fichier peut exécuter du code sur ton ordinateur. Ne continue que si tu fais confiance à la source."
    }).then((r) => { try { r.response === 0 ? item.resume() : item.cancel(); } catch {} }).catch(() => { try { item.cancel(); } catch {} });
  }

  item.on("updated", (_e, state) => {
    entry.received = item.getReceivedBytes();
    entry.total = item.getTotalBytes();
    entry.state = state === "interrupted" ? "interrupted" : item.isPaused() ? "paused" : "progressing";
    dlDirty = true;
    scheduleFlush();
  });
  item.once("done", (_e, state) => {
    entry.received = item.getReceivedBytes();
    entry.state = state; // completed | cancelled | interrupted
    try {
      const saved = item.getSavePath();
      if (saved) { entry.path = saved; entry.name = path.basename(saved); }
    } catch {}
    activeItems.delete(id);
    dlDirty = true;
    scheduleFlush();
    if (state === "completed") {
      if (settings.openWhenDone && entry.path && SAFE_OPEN_EXT.test(entry.path)) { try { shell.openPath(entry.path); } catch {} }
      if (settings.notifyDownload && win && !win.isDestroyed() && !win.isFocused()) win.flashFrame(true);
      if (settings.notifyDownload) send("alm:status", "téléchargé : " + entry.name);
    } else {
      send("alm:status", "téléchargement " + (state === "cancelled" ? "annulé" : "interrompu") + " : " + entry.name);
    }
  });
}

function safeDownloadPath(p) {
  if (typeof p !== "string") return null;
  const resolved = path.resolve(p);
  return resolved.startsWith(app.getPath("downloads") + path.sep) && fs.existsSync(resolved) ? resolved : null;
}

ipcMain.on("alm:download-action", (e, id, filePath, action) => {
  if (!fromUI(e)) return;
  const item = activeItems.get(id);
  const entry = downloads.get(id);
  if (action === "pause" && item) { item.pause(); if (entry) entry.state = "paused"; dlDirty = true; scheduleFlush(); }
  else if (action === "resume" && item && item.canResume()) { item.resume(); if (entry) entry.state = "progressing"; dlDirty = true; scheduleFlush(); }
  else if (action === "cancel" && item) item.cancel();
  else if (action === "open") { const p = safeDownloadPath(filePath); if (p) shell.openPath(p); }
  else if (action === "show") { const p = safeDownloadPath(filePath); if (p) shell.showItemInFolder(p); }
});

ipcMain.on("alm:clear-data", (e) => {
  if (!fromUI(e)) return;
  const s = session.fromPartition(PART_NORMAL);
  s.clearStorageData().catch(() => {});
  s.clearCache().catch(() => {});
});

ipcMain.on("alm:clear-private", (e) => {
  if (!fromUI(e)) return;
  const s = session.fromPartition(PART_PRIVATE);
  s.clearStorageData().catch(() => {});
  s.clearCache().catch(() => {});
  permStore.private = {};
});

// Envoi groupé (au plus toutes les 300 ms, et seulement quand il y a du nouveau) :
// aucun réveil du processus quand le navigateur est au repos.
let flushTimer = null;
function scheduleFlush() {
  if (flushTimer) return;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    if (dirty) { dirty = false; send("alm:blocked", { counts: Object.fromEntries(counts), total, adsTotal, trackersTotal }); }
    if (dlDirty) {
      dlDirty = false;
      const snap = [...downloads.values()];
      send("alm:downloads", snap);
      snap.forEach((d) => { if (d.state !== "progressing" && d.state !== "paused") downloads.delete(d.id); });
    }
  }, 500); // compteurs par lots (500 ms), pas à chaque requête
}

/* ---------- Fenêtre ---------- */
const state = readJson("window-state.json", {});
const saveState = () => writeJson("window-state.json", state);

function startBounds() {
  const w = Math.max(900, state.width || 1440), h = Math.max(600, state.height || 900);
  const b = { width: w, height: h };
  if (Number.isFinite(state.x) && Number.isFinite(state.y)) {
    const wa = screen.getDisplayMatching({ x: state.x, y: state.y, width: w, height: h }).workArea;
    const visible = state.x < wa.x + wa.width - 80 && state.x + w > wa.x + 80 && state.y >= wa.y - 10 && state.y < wa.y + wa.height - 80;
    if (visible) { b.x = state.x; b.y = state.y; }
  }
  return b;
}

function showMainWindow() {
  if (!win || win.isDestroyed()) return;
  if (!mainWindowReady) { mainWindowShowPending = true; return; }
  mainWindowShowPending = false;
  if (state.maximized) win.maximize();
  if (!win.isVisible()) win.show();
}

function releaseStartupHold() {
  clearTimeout(startupGateTimer);
  startupGateTimer = 0;
  startupHold = false;
  showMainWindow();
}

function createWindow() {
  const light = settings.theme === "light" ? true : settings.theme === "dark" ? false : (typeof state.light === "boolean" ? state.light : !nativeTheme.shouldUseDarkColors);
  mainWindowReady = false;
  mainWindowShowPending = false;
  win = new BrowserWindow({
    ...startBounds(),
    minWidth: 900,
    minHeight: 600,
    show: false,
    backgroundColor: light ? "#ffffff" : "#000000",
    title: "ALM Browser",
    icon: path.join(__dirname, "build", "icon.png"),
    // macOS : barre native masquée avec boutons rouge/jaune/vert (hiddenInset).
    // Windows : overlay natif minimiser/agrandir/fermer, dessiné aux couleurs du thème.
    ...(IS_MAC
      ? { titleBarStyle: "hiddenInset", trafficLightPosition: { x: 15, y: 15 } }
      : { titleBarStyle: "hidden", titleBarOverlay: { color: light ? "#ffffff" : "#000000", symbolColor: light ? "#000000" : "#ffffff", height: 46 } }),
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
      webviewTag: true
    }
  });
  win.setMenuBarVisibility(false);
  win.loadFile(path.join(__dirname, "index.html")); // chemin correct packagé (app.asar)
  win.once("ready-to-show", () => {
    mainWindowReady = true;
    if (mainWindowShowPending || !startupHold) showMainWindow();
  });
  // mesure temporaire : première page
  console.time("alm:first-page");
  win.webContents.once("did-stop-loading", () => console.timeEnd("alm:first-page"));

  // L'interface elle-même ne navigue jamais ailleurs et n'ouvre aucune fenêtre.
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-navigate", (e) => e.preventDefault());
  win.webContents.on("before-input-event", handleInput);

  const remember = () => {
    if (win.isDestroyed() || win.isMinimized() || win.isFullScreen()) return;
    state.maximized = win.isMaximized();
    if (!state.maximized) Object.assign(state, win.getBounds());
    saveState();
  };
  win.on("resize", remember);
  win.on("move", remember);
  win.on("close", (e) => {
    remember();
    if (!quitting && !installingUpdate && settings.confirmClose && tabCount > 1) {
      const r = dialog.showMessageBoxSync(win, {
        type: "question", buttons: ["fermer", "annuler"], defaultId: 1, cancelId: 1, noLink: true,
        message: "fermer " + tabCount + " onglets ?", detail: "la session sera retrouvée au prochain démarrage."
      });
      if (r !== 0) e.preventDefault();
    }
  });
  win.on("enter-full-screen", () => send("alm:fullscreen-state", true));
  win.on("leave-full-screen", () => send("alm:fullscreen-state", false));
  // Boutons précédent / suivant de la souris (Windows).
  win.on("app-command", (_e, cmd) => {
    if (cmd === "browser-backward") send("alm:shortcut", "back");
    else if (cmd === "browser-forward") send("alm:shortcut", "forward");
  });
  win.on("closed", () => { win = null; uiReady = false; });
}

/* ---------- Raccourcis : une seule table, pour l'interface ET les pages ---------- */
function shortcutFor(input) {
  if (input.type !== "keyDown") return null;
  const ctrl = input.control || input.meta;
  const k = input.key.toLowerCase();
  if (!settings.devTools && (k === "f12" || (ctrl && input.shift && k === "i"))) return null; // outils désactivés
  if (k === "f5") return input.control ? "reload-hard" : "reload";
  if (k === "f11") return "fullscreen";
  if (k === "f12") return "devtools";
  if (input.alt && !ctrl) {
    if (k === "arrowleft") return "back";
    if (k === "arrowright") return "forward";
    return null;
  }
  if (!ctrl) return null;
  // Chiffres via la touche physique : sur AZERTY, « 1 » ou « 0 » exigent Maj.
  const digit = /^(?:Digit|Numpad)(\d)$/.exec(input.code || "");
  if (digit && !input.shift && !input.alt) {
    if (digit[1] === "0") return "zoom-reset";
    return digit[1] === "9" ? "tab:last" : "tab:" + digit[1];
  }
  if (k === "n" && input.shift) return "private-tab";
  if (k === "i" && input.shift) return "devtools";
  if (k === "r" && input.shift) return "reload-hard";
  if (k === "t") return input.shift ? "reopen-tab" : "new-tab";
  if (k === "k" || k === "l") return "focus-address";
  if (k === "j") return "downloads";
  if (k === "h") return "history";
  if (k === "d") return "bookmark";
  if (k === "f") return "find";
  if (k === "p") return "print";
  if (k === "w") return "close-tab";
  if (k === "r") return "reload";
  if (k === "tab") return input.shift ? "prev-tab" : "next-tab";
  if (k === "pagedown") return "next-tab";
  if (k === "pageup") return "prev-tab";
  if (k === "+" || k === "=" || input.code === "NumpadAdd") return "zoom-in";
  if (k === "-" || input.code === "NumpadSubtract") return "zoom-out";
  return null;
}

function handleInput(event, input) {
  const name = shortcutFor(input);
  if (name) { event.preventDefault(); send("alm:shortcut", name); }
}

/* ---------- Pages web (webviews) ---------- */
// Script installé dans la page : marque chaque window.open comme provenant ou
// non d'une action utilisateur réelle (événement isTrusted, < 1,5 s).
const POPUP_GUARD_JS = `(function(){
  if (window.__almPopupGuard) return;
  window.__almPopupGuard = true;
  var trustedAt = 0;
  function mark(e){ if (e && e.isTrusted) { trustedAt = Date.now(); window.__almTrustedAt = trustedAt; } }
  ['pointerdown','mousedown','mouseup','click','auxclick','keydown','touchstart','pointerup','submit'].forEach(function(t){
    document.addEventListener(t, mark, true);
  });
  window.__almTrustedAt = 0;
  var origOpen = window.open;
  window.open = function(){
    window.__almPopupAt = Date.now();
    window.__almPopupTrusted = (Date.now() - trustedAt) < 1500;
    return origOpen.apply(window, arguments);
  };
})();`;
// Lu par le processus principal : true seulement si la pop-up suit un vrai geste.
const POPUP_TRUST_JS = `(function(){
  try {
    var now = Date.now();
    var at = Number(window.__almPopupAt) || 0;
    if (at && (now - at) < 2500) {
      var ok = window.__almPopupTrusted === true;
      window.__almPopupTrusted = false; window.__almPopupAt = 0;
      return ok;
    }
    // Pas de window.open scripté : un lien target=_blank suit un événement fiable récent.
    var t = Number(window.__almTrustedAt) || 0;
    return !!(window.__almPopupGuard && t && (now - t) < 1500);
  } catch (e) { return false; }
})()`;

app.on("web-contents-created", (_event, contents) => {
  traceWindow("webContents", { id: contents.id, type: contents.getType(), url: contents.getURL() }, true);
  if (contents.getType() === "window") {
    // Les pages web ne reçoivent jamais Node ni de preload, et n'utilisent que nos deux profils.
    contents.on("will-attach-webview", (e, webPreferences, params) => {
      if (params.partition !== PART_NORMAL && params.partition !== PART_PRIVATE) return e.preventDefault();
      delete webPreferences.preload;
      webPreferences.nodeIntegration = false;
      webPreferences.contextIsolation = true;
      webPreferences.sandbox = true;
      webPreferences.webSecurity = true;
      webPreferences.allowRunningInsecureContent = false;
      webPreferences.spellcheck = settings.spellcheck !== false;
    });
    return;
  }
  if (contents.getType() !== "webview") return;

  const id = contents.id;
  traceWindow("webview", { id, url: contents.getURL(), partition: (() => { try { return contents.session.getPartition ? contents.session.getPartition() : ""; } catch { return ""; } })() }, true);
  try { contents.setBackgroundThrottling(settings.backgroundThrottling !== false); } catch {}
  // Garde pop-ups : un petit script (monde principal) note si window.open vient
  // d'un vrai clic/clavier (événement isTrusted) ou d'un script automatique.
  // Cela évite de dépendre de navigator.userActivation, que Chromium consomme
  // au moment même où la pop-up s'ouvre (le contrôle arrivait donc toujours faux).
  contents.on("dom-ready", () => { contents.executeJavaScript(POPUP_GUARD_JS, false).catch(() => {}); });
  const priv = () => !contents.isDestroyed() && isPrivateSession(contents.session);
  contents.once("destroyed", () => counts.delete(id));
  // Cosmétique + compatibilité YouTube : masquage emplacements pub + saut pub vidéo, sans casser le lecteur.
  contents.on("dom-ready", () => {
    if (!adblockOn || !adblockEngine.enabled) return;
    let host = ""; try { host = new URL(contents.getURL()).hostname.toLowerCase(); } catch {}
    if (host && adblockEngine.isSiteDisabled(host)) return;
    const css = adblockEngine.cosmeticCss(host, BUILTIN_COSMETIC);
    if (css) contents.insertCSS(css).catch(() => {});
    injectYouTube(contents);
  });
  // Injection monde principal au plus tôt (best-effort) + réapplication SPA. YouTube UNIQUEMENT sur youtube.com.
  contents.on("did-start-navigation", (d) => { if (d.isMainFrame && !d.isSameDocument) injectYouTube(contents); });
  contents.on("did-navigate", (_e, url) => {
    injectYouTube(contents);
    if (settings.warnHttp && /^http:/i.test(String(url || ""))) send("alm:status", "connexion non sécurisée (http) : " + hostOfSafe(url));
  });
  // mesure temporaire + instrumentation connexion Google
  contents.on("did-start-navigation", (d) => { if (d.isMainFrame && !d.isSameDocument && hostOfSafe(d.url) === "accounts.google.com") { try { console.time("alm:accounts-google"); } catch {} } });
  contents.on("did-stop-loading", () => { let h = ""; try { h = new URL(contents.getURL()).hostname; } catch {} if (h === "accounts.google.com") { try { console.timeEnd("alm:accounts-google"); } catch {} } });
  const blockAdRedirect = blockAdRedirectFactory(contents);
  contents.on("will-redirect", (e, url) => {
    traceWindow("will-redirect", { id, url: String(url), page: contents.getURL() });
    if (!/^https?:\/\//i.test(String(url))) { try { e.preventDefault(); } catch {} return; }
    blockAdRedirect(e, url);
  });
  contents.on("will-navigate", (e, url) => {
    traceWindow("will-navigate", { id, url: String(url), page: contents.getURL() });
    // seulement http/https (+ internes) ; refuse javascript:, data:, file: venant d'une page web
    if (!/^https?:\/\//i.test(String(url))) { try { e.preventDefault(); } catch {} return; }
    blockAdRedirect(e, url);
  });
  contents.on("did-start-navigation", (details) => {
    if (details.isMainFrame && !details.isSameDocument) { counts.set(id, 0); dirty = true; scheduleFlush(); }
  });

  // Site sans HTTPS fonctionnel : on retombe sur HTTP au lieu d'afficher une erreur.
  contents.on("did-fail-load", (_e, code, _desc, failedUrl, isMainFrame) => {
    if (!isMainFrame || !/^https:/i.test(failedUrl)) return;
    const retryable = code === -100 || code === -101 || code === -102 || code === -107 || code === -113 || code === -118 || (code <= -200 && code > -220);
    if (!retryable) return;
    let host;
    try { host = new URL(failedUrl).hostname; } catch { return; }
    const t = recentUpgrades.get(host);
    if (!t || Date.now() - t > 15000 || isLocalHost(host)) return;
    recentUpgrades.delete(host);
    httpsFallback.add(host);
    contents.loadURL(failedUrl.replace(/^https:/i, "http:")).catch(() => {});
  });

  contents.setWindowOpenHandler(({ url, disposition }) => {
    const pageUrl = contents.getURL();
    const pageHost = hostOfSafe(pageUrl);
    if (!/^https?:\/\//i.test(url)) {
      traceWindow("popup-refuse", { id, url: String(url), disposition, page: pageUrl, reason: "protocole" });
      return { action: "deny" };
    }
    // Bloqueur de pop-ups : fenêtres pub / domaines publicitaires / popups tiers.
    if (adblockOn && adblockEngine.enabled) {
      if (isProtectedUrl(url)) { /* connexion/paiement : jamais bloqué */ }
      else if (!pageHost || !adblockEngine.isSiteDisabled(pageHost)) {
        const popupVerdict = adblockEngine.isBlocked(url, { type: "popup", popup: true, sourceUrl: pageUrl, pageUrl });
        const blockedPopup = popupVerdict.blocked || hostBlocked(hostOfSafe(url));
        if (blockedPopup) {
          countBlocked(contents.id, popupVerdict.kind === "tracker" ? "tracker" : "ad");
          traceWindow("popup-refuse", { id, url, disposition, page: pageUrl, reason: "bloqueur" });
          return { action: "deny" };
        }
      }
    }
    // Connexion / paiement : on n'applique jamais la règle de geste (un site peut
    // ouvrir sa fenêtre d'authentification juste après un échange réseau).
    if (isProtectedUrl(url)) {
      traceWindow("popup-autorise", { id, url, disposition, page: pageUrl, reason: "connexion/paiement" });
      send("alm:open-tab", { url, background: disposition === "background-tab" || settings.openLinksBackground !== false, private: priv() });
      return { action: "deny" };
    }
    // Réglage « autoriser les fenêtres pop-up » désactivé : on refuse tout, mais
    // on le compte (avant, Chromium bloquait sans que le compteur ne bouge).
    if (settings.allowPopups === false) {
      countBlocked(contents.id, "ad", "popup (réglage) " + url);
      traceWindow("popup-refuse", { id, url, disposition, page: pageUrl, reason: "réglage allowPopups" });
      return { action: "deny" };
    }
    // Une page ne peut pas ouvrir un onglet sans action réelle de l'utilisateur.
    // Le script POPUP_GUARD_JS a noté si window.open vient d'un vrai clic.
    // Un window.open automatique (pub, redirection, script) est refusé et compté.
    contents.executeJavaScript(POPUP_TRUST_JS, false)
      .then((active) => {
        if (!active) {
          countBlocked(contents.id, "ad", "popup sans action " + url);
          traceWindow("popup-refuse", { id, url, disposition, page: pageUrl, reason: "sans action utilisateur" });
          return;
        }
        traceWindow("popup-autorise", { id, url, disposition, page: pageUrl });
        send("alm:open-tab", { url, background: disposition === "background-tab" || settings.openLinksBackground !== false, private: priv() });
      })
      .catch(() => {
        countBlocked(contents.id, "ad", "popup sans action " + url);
        traceWindow("popup-refuse", { id, url, disposition, page: pageUrl, reason: "vérification impossible" });
      });
    return { action: "deny" };
  });

  contents.on("before-input-event", handleInput);

  contents.on("context-menu", (_e, p) => {
    const sep = { type: "separator" };
    const open = (url) => send("alm:open-tab", { url, background: true, private: priv() });
    const t = [];
    if (p.misspelledWord) {
      (p.dictionarySuggestions || []).slice(0, 5).forEach((s) => t.push({ label: s, click: () => contents.replaceMisspelling(s) }));
      t.push({ label: "ajouter au dictionnaire", click: () => contents.session.addWordToSpellCheckerDictionary(p.misspelledWord) }, sep);
    }
    if (p.linkURL) {
      t.push(
        { label: "ouvrir dans un nouvel onglet", click: () => open(p.linkURL) },
        { label: "copier l’adresse du lien", click: () => clipboard.writeText(p.linkURL) },
        { label: "enregistrer le lien sous…", click: () => contents.downloadURL(p.linkURL) },
        sep
      );
    }
    if (p.mediaType === "image" && p.srcURL) {
      t.push(
        { label: "ouvrir l’image dans un nouvel onglet", click: () => open(p.srcURL) },
        { label: "enregistrer l’image sous…", click: () => contents.downloadURL(p.srcURL) },
        { label: "copier l’image", click: () => contents.copyImageAt(p.x, p.y) },
        { label: "copier l’adresse de l’image", click: () => clipboard.writeText(p.srcURL) },
        sep
      );
    }
    if ((p.mediaType === "video" || p.mediaType === "audio") && p.srcURL && /^https?:/i.test(p.srcURL)) {
      t.push({ label: "enregistrer le média sous…", click: () => contents.downloadURL(p.srcURL) }, sep);
    }
    if (p.isEditable) {
      t.push({ role: "undo", label: "annuler" }, { role: "redo", label: "rétablir" }, sep,
        { role: "cut", label: "couper" }, { role: "copy", label: "copier" }, { role: "paste", label: "coller" }, { role: "selectAll", label: "tout sélectionner" }, sep);
    } else if (p.selectionText) {
      const q = p.selectionText.trim();
      t.push(
        { role: "copy", label: "copier" },
        { label: `rechercher « ${q.slice(0, 24)} »`, click: () => send("alm:search", { query: q, background: true, private: priv() }) }, // moteur choisi dans l'interface (Google / Mon moteur)
        sep
      );
    }
    const nav = contents.navigationHistory;
    t.push(
      { label: "précédent", enabled: nav.canGoBack(), click: () => nav.goBack() },
      { label: "suivant", enabled: nav.canGoForward(), click: () => nav.goForward() },
      { label: "actualiser", click: () => contents.reload() }
    );
    if (settings.devTools) t.push(sep, { label: "inspecter", click: () => contents.inspectElement(p.x, p.y) });
    Menu.buildFromTemplate(t).popup({ window: win });
  });
});

ipcMain.on("alm:adblock", (e, on) => { if (!fromUI(e)) return; adblockOn = !!on; adblockEngine.enabled = adblockOn; settings.blockAds = !!on; saveSettings(); });

// Désactiver/activer le bloqueur sur un site précis.
ipcMain.on("alm:adblock-site", (e, host, on) => {
  if (!fromUI(e)) return;
  host = String(host || "").toLowerCase().replace(/^www\./, "");
  adblockEngine.setSiteDisabled(host, !!on);
  writeJson("adblock-disabled-sites.json", adblockEngine.listDisabledSites());
});
// Règles personnalisées (syntaxe EasyList).
ipcMain.on("alm:adblock-custom", (e, text) => {
  if (!fromUI(e)) return;
  adblockEngine.setCustomFilters(String(text || ""));
  try { fs.writeFileSync(dataFile("user-filters.txt"), String(text || "")); } catch {}
});
// Gérer les listes de filtres.
ipcMain.on("alm:adblock-list", (e, name, on) => {
  if (!fromUI(e)) return;
  const l = filterLists.find((x) => x.name === name);
  if (l) { l.enabled = !!on; adblockEngine.setListEnabled(name, !!on); writeJson("filter-lists.json", filterLists); }
});
// Mise à jour automatique des listes reconnues.
ipcMain.on("alm:adblock-update", (e) => { if (fromUI(e)) updateFilterLists(); });
// Mode debug.
ipcMain.on("alm:adblock-debug", (e, on) => { if (fromUI(e)) adblockDebug = !!on; });
// Ajouter une liste par URL.
ipcMain.on("alm:adblock-add-list", (e, name, url) => {
  if (!fromUI(e)) return;
  name = String(name || url || "").slice(0, 80); url = String(url || "");
  if (!/^https?:\/\//i.test(url)) return;
  if (!filterLists.some((x) => x.url === url)) { filterLists.push({ name, url, enabled: true }); writeJson("filter-lists.json", filterLists); }
  updateFilterLists();
});

ipcMain.handle("alm:adblock-state", (e) => {
  if (!fromUI(e)) return null;
  return {
    enabled: adblockOn && adblockEngine.enabled,
    total, adsTotal, trackersTotal,
    lists: adblockEngine.listLists(),
    disabledSites: adblockEngine.listDisabledSites(),
    customFilters: adblockEngine.getCustomFilters(),
    filterLists
  };
});

/* ---------- Réglages : application réelle à chaud ---------- */
const webviewContents = () => require("electron").webContents.getAllWebContents().filter((c) => c.getType() === "webview");

function applyRuntimeSettings() {
  [session.fromPartition(PART_NORMAL), session.fromPartition(PART_PRIVATE)].forEach((s) => { try { applySessionRuntime(s); } catch {} });
  webviewContents().forEach((c) => {
    try { c.setBackgroundThrottling(settings.backgroundThrottling !== false); } catch {}
    try { c.setSpellCheckerEnabled(settings.spellcheck !== false); } catch {}
  });
}

function applySettingChanged(key) {
  if (key === "blockAds") { adblockOn = settings.blockAds !== false; adblockEngine.enabled = adblockOn; }
  if (key === "extensionsEnabled") { settings.extensionsEnabled ? loadExtensions() : unloadExtensions(); }
  applyRuntimeSettings();
}

ipcMain.handle("alm:settings-get", (e) => (fromUI(e) ? settings : null));
ipcMain.handle("alm:settings-set", (e, key, value) => {
  if (!fromUI(e)) return null;
  const k = String(key || "");
  const v = sanitizeSetting(k, value);
  if (v === undefined) return settings;
  settings[k] = v;
  saveSettings();
  applySettingChanged(k);
  return settings;
});
ipcMain.handle("alm:settings-reset", async (e, hard) => {
  if (!fromUI(e)) return null;
  settings = { ...SETTINGS_DEFAULTS };
  saveSettings();
  adblockOn = settings.blockAds !== false;
  adblockEngine.enabled = adblockOn;
  applyRuntimeSettings();
  if (hard) {
    const s = session.fromPartition(PART_NORMAL);
    await Promise.allSettled([s.clearStorageData(), s.clearCache()]);
    permStore.normal = {}; permStore.private = {};
    writeJson("permissions.json", {});
  }
  return settings;
});
ipcMain.on("alm:restart", (e) => { if (!fromUI(e)) return; app.relaunch(); app.exit(0); });
ipcMain.on("alm:clear-cookies", async (e) => {
  if (!fromUI(e)) return;
  try { await session.fromPartition(PART_NORMAL).clearStorageData({ storages: ["cookies"] }); } catch {}
  send("alm:status", "cookies effacés");
});
ipcMain.on("alm:clear-cache", async (e) => {
  if (!fromUI(e)) return;
  try { await session.fromPartition(PART_NORMAL).clearCache(); } catch {}
  send("alm:status", "cache vidé");
});
ipcMain.on("alm:notify-test", (e) => {
  if (!fromUI(e)) return;
  try {
    if (!Notification.isSupported()) return send("alm:status", "notifications non prises en charge");
    new Notification({ title: "ALM Browser", body: "les notifications fonctionnent." }).show();
  } catch { send("alm:status", "notification impossible"); }
});
ipcMain.handle("alm:choose-dir", async (e) => {
  if (!fromUI(e)) return null;
  const r = await dialog.showOpenDialog(win || undefined, { properties: ["openDirectory", "createDirectory"], defaultPath: downloadDir() });
  return r.canceled || !r.filePaths[0] ? null : r.filePaths[0];
});
ipcMain.handle("alm:metrics", (e) => {
  if (!fromUI(e)) return null;
  const list = app.getAppMetrics().map((p) => ({
    pid: p.pid, type: p.type, name: p.name || p.serviceName || p.type,
    cpu: p.cpu ? p.cpu.percentCPUUsage : 0,
    memKB: p.memory ? p.memory.workingSetSize : 0
  }));
  return {
    processes: list,
    totalMemKB: list.reduce((n, p) => n + p.memKB, 0),
    totalCpu: list.reduce((n, p) => n + p.cpu, 0)
  };
});

/* Extensions locales (dossier non compressé, manifest.json). */
async function loadExtensions() {
  if (!settings.extensionsEnabled) return;
  const ses = session.fromPartition(PART_NORMAL);
  for (const dir of readJson("extensions.json", [])) { try { await ses.loadExtension(String(dir), { allowFileAccess: true }); } catch {} }
}
async function unloadExtensions() {
  const ses = session.fromPartition(PART_NORMAL);
  try { for (const ext of ses.getAllExtensions()) { try { ses.removeExtension(ext.id); } catch {} } } catch {}
}
ipcMain.handle("alm:extensions-list", (e) => {
  if (!fromUI(e)) return [];
  try { return session.fromPartition(PART_NORMAL).getAllExtensions().map((x) => ({ id: x.id, name: x.name, version: x.version, path: x.path })); } catch { return []; }
});
ipcMain.handle("alm:extensions-add", async (e) => {
  if (!fromUI(e)) return { ok: false, error: "non autorisé" };
  if (!settings.extensionsEnabled) return { ok: false, error: "extensions désactivées dans les réglages" };
  const r = await dialog.showOpenDialog(win || undefined, { title: "dossier de l'extension (manifest.json)", properties: ["openDirectory"] });
  if (r.canceled || !r.filePaths[0]) return { ok: false };
  const dir = r.filePaths[0];
  try {
    const ses = session.fromPartition(PART_NORMAL);
    const ext = await ses.loadExtension(dir, { allowFileAccess: true });
    const list = readJson("extensions.json", []);
    if (!list.includes(dir)) { list.push(dir); writeJson("extensions.json", list); }
    return { ok: true, extension: { id: ext.id, name: ext.name, version: ext.version } };
  } catch (err) { return { ok: false, error: String((err && err.message) || err) }; }
});
ipcMain.handle("alm:extensions-remove", (e, id) => {
  if (!fromUI(e)) return false;
  const ses = session.fromPartition(PART_NORMAL);
  let removedPath = "";
  try { const ext = ses.getExtension(String(id)); removedPath = ext && ext.path; ses.removeExtension(String(id)); } catch {}
  if (removedPath) writeJson("extensions.json", readJson("extensions.json", []).filter((p) => p !== removedPath));
  return true;
});

const listCacheName = (name) => "list-" + String(name).replace(/[^a-z0-9]+/gi, "_").toLowerCase() + ".txt";

async function updateFilterLists() {
  for (const l of filterLists) {
    if (!l.url || l.enabled === false) continue;
    const cache = dataFile(listCacheName(l.name));
    try {
      const res = await fetch(l.url, { headers: { "user-agent": "ALM-Browser-AdBlock" } });
      if (!res.ok) throw new Error("HTTP " + res.status);
      const text = await res.text();
      adblockEngine.loadFilters(text, l.name, l.url, l.enabled !== false);
      try { fs.writeFileSync(cache, text); } catch {} // cache disque sérialisé
      adlog("list updated", l.name);
    } catch {
      // repli sur le cache si le téléchargement échoue
      try { adblockEngine.loadFilters(await fs.promises.readFile(cache, "utf8"), l.name, l.url, l.enabled !== false); adlog("list cache fallback", l.name); } catch {}
    }
  }
  await saveEngineCache();
}

async function loadCachedLists() { // async, jamais readFileSync bloquant
  for (const l of filterLists) {
    if (!l.url || l.enabled === false) continue;
    try { adblockEngine.loadFilters(await fs.promises.readFile(dataFile(listCacheName(l.name)), "utf8"), l.name, l.url, l.enabled !== false); } catch {}
  }
}

async function loadAdBlockState() {
  const savedLists = readJson("filter-lists.json", null);
  if (Array.isArray(savedLists) && savedLists.length) filterLists = savedLists;
  await loadEngineCache(); // moteur chargé depuis le cache disque (engine.bin)
  await loadCachedLists(); // démarrage non bloquant : on sert d'abord le cache disque (async)
  for (const l of filterLists) adblockEngine.setListEnabled(l.name, l.enabled !== false);
  adblockEngine.loadDisabledSites(readJson("adblock-disabled-sites.json", []));
  try { adblockEngine.setCustomFilters(await fs.promises.readFile(dataFile("user-filters.txt"), "utf8")); } catch {}
  await saveEngineCache(); // engine.bin sérialisé
}

const ENGINE_BIN = "engine.bin";
async function saveEngineCache() { try { await fs.promises.writeFile(dataFile(ENGINE_BIN), adblockEngine.serialize()); } catch {} }
async function loadEngineCache() { try { adblockEngine.deserialize(await fs.promises.readFile(dataFile(ENGINE_BIN), "utf8")); } catch {} }
ipcMain.on("alm:fullscreen", (e, on) => { if (fromUI(e) && win) win.setFullScreen(!!on); });
ipcMain.on("alm:theme", (e, light) => {
  if (!fromUI(e)) return;
  state.light = !!light;
  saveState();
  try {
    win.setTitleBarOverlay({ color: light ? "#ffffff" : "#000000", symbolColor: light ? "#000000" : "#ffffff", height: 44 });
    win.setBackgroundColor(light ? "#ffffff" : "#000000");
  } catch {}
});
ipcMain.on("alm:ready", (e) => {
  if (!fromUI(e)) return;
  uiReady = true;
  if (bootUpdateState) send("alm:boot-update", bootUpdateState);
  while (pendingUrls.length) send("alm:open-tab", { url: pendingUrls.shift(), background: false, private: false });
});

function openFromArgs(argv) {
  const urls = argv.filter((a) => /^https?:\/\//i.test(a));
  urls.forEach((u) => (uiReady ? send("alm:open-tab", { url: u, background: false, private: false }) : pendingUrls.push(u)));
}

function defaultUserAgent() {
  // User-Agent : Chrome récent, JAMAIS « Electron » ni « ALM »/« alm-browser » (compat YouTube).
  let ua = app.userAgentFallback
    .replace(/\s*Electron\/\S+/i, "")
    .replace(/\s*alm-browser\/\S+/i, "")
    .replace(/\s*ALM\s+Browser\/\S+/i, "")
    .replace(/\s*ALM\/\S+/i, "")
    .replace(/\s+/g, " ").trim();
  if (!/Chrome\/\d/.test(ua)) ua += " Chrome/131.0.0.0"; // filet : toujours un Chrome récent
  return ua;
}

function proxyConfig() {
  if (settings.proxyMode === "direct") return { mode: "direct" };
  if (settings.proxyMode === "manual" && String(settings.proxyRules || "").trim()) {
    return { mode: "fixed_servers", proxyRules: String(settings.proxyRules).trim(), proxyBypassRules: "<local>" };
  }
  return { mode: "system" };
}

// Applique les réglages qui peuvent changer à chaud (agent, proxy, correcteur).
function applySessionRuntime(ses) {
  try { ses.setUserAgent(String(settings.userAgent || "").trim() || defaultUserAgent()); } catch {}
  try { ses.setSpellCheckerLanguages(settings.languages && settings.languages.length ? settings.languages : ["fr"]); } catch {}
  try { ses.setProxy(proxyConfig()).catch(() => {}); } catch {}
}

const headerName = (headers, name) => Object.keys(headers || {}).find((k) => k.toLowerCase() === name);
function setHeader(headers, name, value) {
  const k = headerName(headers, name);
  if (k && k !== name) delete headers[k];
  headers[name] = value;
}
function removeHeader(headers, name) { const k = headerName(headers, name); if (k) delete headers[k]; }

// En-têtes réels : Do Not Track, langue, référent, cookies tiers.
function setupHeaders(ses) {
  ses.webRequest.onBeforeSendHeaders({ urls: ["http://*/*", "https://*/*"] }, (details, callback) => {
    const headers = details.requestHeaders || {};
    let changed = false;
    if (settings.dnt) { setHeader(headers, "DNT", "1"); changed = true; }
    if (settings.acceptLanguage) { setHeader(headers, "Accept-Language", settings.acceptLanguage); changed = true; }
    if (settings.referrer === "no-referrer") { removeHeader(headers, "Referer"); changed = true; }
    else if (settings.referrer === "origin") {
      const k = headerName(headers, "Referer");
      if (k && isThirdParty(details)) { try { headers[k] = new URL(headers[k]).origin + "/"; changed = true; } catch {} }
    }
    if (!settings.thirdPartyCookies && details.resourceType !== "mainFrame" && !isProtectedUrl(details.url) && isThirdParty(details)) {
      removeHeader(headers, "Cookie"); changed = true;
    }
    callback(changed ? { requestHeaders: headers } : {});
  });
}

function setupSession(ses, isPrivate) {
  applySessionRuntime(ses);
  // session/partition : cookies + cache conservés pour la session normale (persist:main) ; privé reste éphémère volontaire.
  setupHeaders(ses);
  setupPermissions(ses);
  setupProtection(ses);
  ses.on("will-download", (_event, item) => trackDownload(item, isPrivate));
}

/* ---------- Menu macOS natif (Fichier, Édition, Affichage, Fenêtre) ---------- */
function buildApplicationMenu() {
  if (!IS_MAC) { Menu.setApplicationMenu(null); return; }
  const sc = (name) => () => send("alm:shortcut", name);
  const template = [
    {
      label: "ALM Browser",
      submenu: [
        { role: "about", label: "à propos d'alm" },
        { type: "separator" },
        { label: "vérifier les mises à jour…", click: () => applyUpdateNow() },
        { type: "separator" },
        { role: "services", label: "services" },
        { type: "separator" },
        { role: "hide", label: "masquer alm" },
        { role: "hideOthers", label: "masquer les autres" },
        { role: "unhide", label: "tout afficher" },
        { type: "separator" },
        { role: "quit", label: "quitter alm" }
      ]
    },
    {
      label: "Fichier",
      submenu: [
        { label: "nouvel onglet", accelerator: "CmdOrCtrl+T", click: sc("new-tab") },
        { label: "nouvel onglet privé", accelerator: "CmdOrCtrl+Shift+N", click: sc("private-tab") },
        { type: "separator" },
        { label: "fermer l'onglet", accelerator: "CmdOrCtrl+W", click: sc("close-tab") },
        { label: "rouvrir l'onglet fermé", accelerator: "CmdOrCtrl+Shift+T", click: sc("reopen-tab") },
        { type: "separator" },
        { role: "close", label: "fermer la fenêtre" }
      ]
    },
    {
      label: "Édition",
      submenu: [
        { role: "undo", label: "annuler" },
        { role: "redo", label: "rétablir" },
        { type: "separator" },
        { role: "cut", label: "couper" },
        { role: "copy", label: "copier" },
        { role: "paste", label: "coller" },
        { role: "selectAll", label: "tout sélectionner" }
      ]
    },
    {
      label: "Affichage",
      submenu: [
        { label: "recharger", accelerator: "CmdOrCtrl+R", click: sc("reload") },
        { label: "recharger sans cache", accelerator: "CmdOrCtrl+Shift+R", click: sc("reload-hard") },
        { type: "separator" },
        { label: "barre d'adresse", accelerator: "CmdOrCtrl+L", click: sc("focus-address") },
        { label: "rechercher dans la page", accelerator: "CmdOrCtrl+F", click: sc("find") },
        { label: "imprimer", accelerator: "CmdOrCtrl+P", click: sc("print") },
        { type: "separator" },
        { label: "zoom avant", accelerator: "CmdOrCtrl+=", click: sc("zoom-in") },
        { label: "zoom arrière", accelerator: "CmdOrCtrl+-", click: sc("zoom-out") },
        { label: "zoom réel", accelerator: "CmdOrCtrl+0", click: sc("zoom-reset") },
        { type: "separator" },
        { role: "togglefullscreen", label: "plein écran" },
        { role: "toggleDevTools", label: "outils de développement" }
      ]
    },
    {
      label: "Fenêtre",
      submenu: [
        { role: "minimize", label: "réduire" },
        { role: "zoom", label: "agrandir" },
        { type: "separator" },
        { role: "front", label: "tout ramener au premier plan" }
      ]
    },
    {
      label: "Aide",
      submenu: [
        { label: "dernière version (GitHub)", click: () => { try { shell.openExternal(RELEASES_URL).catch(() => {}); } catch {} } },
        { label: "signaler un problème", click: () => { try { shell.openExternal("https://github.com/FREYXXx10/Almera-Browser/issues").catch(() => {}); } catch {} } }
      ]
    }
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

if (gotLock) {
  app.on("second-instance", (_e, argv) => {
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
    openFromArgs(argv.slice(1));
  });

  app.whenReady().then(() => {
    console.time("alm:app-start"); // mesure temporaire
    buildApplicationMenu();
    setupSession(session.fromPartition(PART_NORMAL), false);
    setupSession(session.fromPartition(PART_PRIVATE), true); // en mémoire : rien n'est conservé
    loadExtensions(); // extensions locales installées (si activées)
    // préchargement DNS/TLS vers domaines fréquents (connexion + Google + YouTube), sans bloquer.
    try {
      const s = session.fromPartition(PART_NORMAL);
      if (settings.preconnect) ["https://www.google.com", "https://accounts.google.com", "https://www.gstatic.com", "https://www.googleapis.com",
       "https://ssl.gstatic.com", "https://fonts.gstatic.com", "https://www.youtube.com", "https://i.ytimg.com", "https://www.googlevideo.com"]
        .forEach((u) => { try { s.preconnect(u); } catch {} });
    } catch {}
    // Au démarrage, la fenêtre reste invisible au maximum 2,2 s : le temps de savoir
    // s'il y a une petite mise à jour à installer immédiatement (écran « mise à jour… »).
    startupHold = !isDev();
    createWindow(); // fenêtre non bloquée : show:false + ready-to-show ; pas de tâche lourde avant
    setupAutoUpdater(); // mises à jour silencieuses : contrôle au démarrage + toutes les 2 h
    openFromArgs(process.argv.slice(1));
    app.on("activate", () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });

    // bloqueur : moteur chargé depuis cache disque (engine.bin / list-*.txt), aucun téléchargement au démarrage.
    console.time("alm:create-blocker");
    loadAdBlockState().then(() => console.timeEnd("alm:create-blocker")).catch(() => console.timeEnd("alm:create-blocker"));

    // mise à jour automatique des listes EN ARRIÈRE-PLAN, après chargement première page, puis toutes les 24 h.
    const scheduleUpdates = () => {
      setTimeout(updateFilterLists, 1000); // après première page, une seule fois
      setInterval(updateFilterLists, 24 * 3600 * 1000);
    };
    if (win) { win.once("ready-to-show", () => { console.timeEnd("alm:app-start"); scheduleUpdates(); }); }
    else scheduleUpdates();
  });
}

/* ---------- Comptes & profils (LOT 5) ---------- */
let accounts = null;
function getAccounts() { if (!accounts) accounts = new Accounts(app.getPath("userData")); return accounts; }
function acc(fn) { return (e, ...args) => { if (!fromUI(e)) return { ok: false, error: "expéditeur non autorisé" }; try { return { ok: true, value: fn(getAccounts(), ...args) }; } catch (err) { return { ok: false, error: String((err && err.message) || err) }; } }; }

ipcMain.handle("alm:account-create", acc((a, username, password, displayName) => a.createAccount(String(username), String(password), displayName == null ? "" : String(displayName))));
ipcMain.handle("alm:account-login", acc((a, username, password) => a.login(String(username), String(password))));
ipcMain.handle("alm:account-logout", acc((a) => a.logout()));
ipcMain.handle("alm:account-current", acc((a) => a.current()));
ipcMain.handle("alm:account-change-password", acc((a, username, oldPassword, newPassword) => a.changePassword(String(username), String(oldPassword), String(newPassword))));
ipcMain.handle("alm:account-recover", acc((a, username, recoveryCode, newPassword) => a.recoverWithCode(String(username), String(recoveryCode), String(newPassword))));
ipcMain.handle("alm:account-delete", acc((a, username, password, confirmed) => a.deleteAccount(String(username), String(password), !!confirmed)));
ipcMain.handle("alm:account-profile", acc((a, username) => a.profile(String(username))));
ipcMain.handle("alm:password-strength", (e, pw) => { if (!fromUI(e)) return 0; return require("./accounts").passwordStrength(String(pw)); });

/* ---------- Mise à jour 100 % automatique et silencieuse (electron-updater, NSIS) ----------
   - autoDownload:true, autoInstallOnAppQuit:true.
   - Au démarrage : contrôle immédiat. Si une mise à jour arrive vite (petite mise à jour
     différentielle), on garde la fenêtre principale cachée et on affiche l'écran « mise à jour… ».
     Elle s'installe sans assistant (quitAndInstall(true, true)) puis l'app se relance.
   - Si le téléchargement est long (> 20 s), la fenêtre principale s'ouvre : l'utilisateur navigue,
     la mise à jour s'installe à la fermeture. Un toast discret prévient quand elle est prête.
   - Nouveau contrôle toutes les 2 h. Erreurs silencieuses : jamais de blocage du démarrage.
   - HTTPS + vérification sha512 par electron-updater. Aucun token GitHub dans l'exe. */
let updateWin = null;
let updaterReady = false;
let manualUpdate = false;
let directUpdateInProgress = false;
let updateCheckPromise = null;
let updateReadyInfo = null;
let lastUpdateStatus = null;
let lastUpdateEventAt = 0;
let startupSplash = false;
let splashTimer = 0;
let bootUpdateState = null; // état affiché dans la fenêtre principale (plus de fenêtre séparée)
let installingUpdate = false;
const isDev = () => !app.isPackaged || process.env.NODE_ENV === "development" || process.env.ALM_DEV === "1"; // mode développeur
/* macOS : l'auto-update de electron-updater exige une app signée. Sans signature,
   on ne lance aucun contrôle (aucune erreur) et on renvoie vers la page de
   téléchargement de la dernière version. */
let macSignedCache = null;
function macAutoUpdateAllowed() {
  if (!IS_MAC || !app.isPackaged) return true;
  if (macSignedCache !== null) return macSignedCache;
  try {
    const { spawnSync } = require("node:child_process");
    const r = spawnSync("codesign", ["-dv", "--verbose=0", app.getPath("exe")], { stdio: "ignore", timeout: 5000 });
    macSignedCache = r.status === 0;
  } catch { macSignedCache = false; }
  return macSignedCache;
}
function openManualDownload() {
  const payload = { state: "manual", url: RELEASES_URL, current: app.getVersion(), auto: false };
  lastUpdateStatus = payload;
  send("alm:update-status", payload);
  try { shell.openExternal(RELEASES_URL).catch(() => {}); } catch {}
}
const UPDATE_CHECK_INTERVAL = 2 * 3600 * 1000; // 2 h
const UPDATE_STARTUP_GATE = 2200;              // attente max du contrôle avant d'afficher la fenêtre
const UPDATE_SPLASH_MAX = 20000;               // au-delà, on laisse naviguer (téléchargement en fond)

function sendUpdate(channel, payload) {
  if (updateWin && !updateWin.isDestroyed()) updateWin.webContents.send(channel, payload);
}

function emitUpdate(payload) {
  const p = Object.assign({ current: app.getVersion(), auto: !manualUpdate }, payload);
  lastUpdateStatus = p;
  lastUpdateEventAt = Date.now();
  sendUpdate("alm:update", p);
  // Silencieux pendant une mise à jour automatique ; le toast n'est envoyé qu'une fois prête.
  if (!p.auto || p.state === "downloaded") send("alm:update-status", p);
}

function openUpdateWindow() {
  if (updateWin && !updateWin.isDestroyed()) { updateWin.focus(); return updateWin; }
  updateWin = new BrowserWindow({
    width: 460, height: 360, resizable: false, minimizable: false, maximizable: false,
    parent: win || undefined, modal: !!win, show: false, title: "mise à jour",
    backgroundColor: state.light ? "#fff" : "#000", autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, "preload-update.js"), contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true }
  });
  updateWin.setMenuBarVisibility(false);
  updateWin.loadFile(path.join(__dirname, "update.html"));
  updateWin.once("ready-to-show", () => { if (updateWin && !updateWin.isDestroyed()) updateWin.show(); });
  updateWin.webContents.once("did-finish-load", () => {
    if (lastUpdateStatus && updateWin && !updateWin.isDestroyed()) updateWin.webContents.send("alm:update", lastUpdateStatus);
  });
  updateWin.on("closed", () => {
    updateWin = null;
    directUpdateInProgress = false;
    manualUpdate = false;
  });
  updateWin.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  updateWin.webContents.on("will-navigate", (e) => e.preventDefault());
  return updateWin;
}

function sendBootUpdate(payload) {
  bootUpdateState = payload;
  if (payload) send("alm:boot-update", payload);
}
function closeSplash() {
  clearTimeout(splashTimer);
  splashTimer = 0;
  startupSplash = false;
  bootUpdateState = null;
  send("alm:boot-update", { state: "hidden" });
}

function startSplash(version) {
  if (startupSplash) return;
  startupSplash = true;
  // L'écran « mise à jour… » est un calque dans la fenêtre principale : aucune
  // fenêtre supplémentaire ne s'ouvre toute seule.
  sendBootUpdate({ state: "available", version: version || "" });
  releaseStartupHold();
  clearTimeout(splashTimer);
  splashTimer = setTimeout(() => {
    if (!startupSplash) return;
    // Trop long : on rend la main à l'utilisateur, le téléchargement continue en arrière-plan.
    closeSplash();
    releaseStartupHold();
  }, UPDATE_SPLASH_MAX);
}

function installSilently() {
  if (installingUpdate) return;
  installingUpdate = true;
  console.log("alm:update: installation silencieuse");
  try {
    // (isSilent, isForceRunAfter) : aucun assistant, puis relance automatique de l'app.
    autoUpdater.quitAndInstall(true, true);
  } catch (e) {
    installingUpdate = false;
    console.warn("alm:update: installation impossible :", String((e && e.message) || e));
    if (startupSplash) closeSplash();
    if (startupHold) releaseStartupHold();
  }
}

function updateErrorText(err) {
  const raw = String((err && err.message) || err || "").trim();
  if (/ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ECONNREFUSED|ECONNRESET|network|net::ERR/i.test(raw)) return "pas de connexion internet — réessaie plus tard";
  if (/404|not found|cannot find latest|latest\.yml/i.test(raw)) return "mise à jour introuvable : Release publiée et assets complets (latest.yml + .exe) requis — relance « npm run release -- same »";
  if (/401|403|bad credentials|unauthori[sz]ed/i.test(raw)) return "accès GitHub refusé (dépôt privé ?)";
  if (/sha512|checksum|signature/i.test(raw)) return "fichier de mise à jour invalide (vérification échouée)";
  if (/EBUSY|EPERM|EACCES|access is denied/i.test(raw)) return "installation impossible : ferme ALM Browser puis réessaie";
  return raw || "mise à jour impossible";
}

function releaseNotesText(notes) {
  if (!notes) return "";
  if (typeof notes === "string") return notes;
  if (Array.isArray(notes)) return notes.map((n) => (typeof n === "string" ? n : (n && n.note) || "")).filter(Boolean).join("\n");
  return String(notes);
}

function setupAutoUpdater() {
  if (updaterReady) return;
  updaterReady = true;
  if (!macAutoUpdateAllowed()) { releaseStartupHold(); return; } // macOS non signé : pas d'auto-update
  autoUpdater.logger = console;
  if (isDev()) { releaseStartupHold(); return; } // pas de mise à jour en développement
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.allowDowngrade = false;

  autoUpdater.on("checking-for-update", () => emitUpdate({ state: "checking" }));

  autoUpdater.on("update-available", (info) => {
    updateReadyInfo = null;
    const payload = { state: "available", version: info && info.version, notes: releaseNotesText(info && info.releaseNotes) };
    if (manualUpdate) openUpdateWindow();
    else if (startupHold) startSplash(info && info.version); // calque « mise à jour… » dans la fenêtre principale
    emitUpdate(payload);
    console.log("alm:update: disponible", (info && info.version) || "", manualUpdate ? "(manuel)" : "(auto)");
  });

  autoUpdater.on("update-not-available", (info) => {
    emitUpdate({ state: "none", version: info && info.version });
    if (startupSplash) closeSplash();
    if (startupHold) releaseStartupHold();
    if (manualUpdate) { directUpdateInProgress = false; manualUpdate = false; }
  });

  autoUpdater.on("download-progress", (p) => {
    emitUpdate({ state: "downloading", percent: p && p.percent, transferred: p && p.transferred, total: p && p.total, bytesPerSecond: p && p.bytesPerSecond });
    if (startupSplash) sendBootUpdate({ state: "downloading", percent: p && p.percent });
  });

  autoUpdater.on("update-downloaded", (info) => {
    updateReadyInfo = info;
    const wasManual = manualUpdate;
    const payload = { state: "downloaded", version: info && info.version, notes: releaseNotesText(info && info.releaseNotes) };
    if (!wasManual && startupSplash) {
      // Cas idéal : mise à jour rapide au démarrage -> calque puis installation silencieuse.
      clearTimeout(splashTimer);
      sendBootUpdate({ state: "downloaded", version: (info && info.version) || "" });
      emitUpdate(payload);
      setTimeout(installSilently, 800);
      return;
    }
    emitUpdate(payload);
    directUpdateInProgress = false;
    manualUpdate = false;
    if (!wasManual) {
      // Téléchargement long : l'utilisateur navigue, l'installation se fera à la fermeture.
      console.log("alm:update: prête, installation à la prochaine fermeture");
    }
  });

  // Erreurs (hors ligne, téléchargement coupé, Release incomplète…) : silence côté utilisateur.
  autoUpdater.on("error", (err) => {
    const msg = updateErrorText(err);
    const wasManual = manualUpdate;
    console.warn("alm:update:", msg);
    emitUpdate({ state: "error", message: msg, auto: !wasManual });
    if (startupSplash) closeSplash();
    if (startupHold) releaseStartupHold();
    if (wasManual) { directUpdateInProgress = false; manualUpdate = false; }
  });

  autoUpdater.on("update-cancelled", () => {
    if (startupSplash) closeSplash();
    if (startupHold) releaseStartupHold();
    directUpdateInProgress = false;
    manualUpdate = false;
  });

  // Contrôle immédiat (fenêtre encore cachée), puis toutes les 2 h tant que l'app est ouverte.
  startupHold = true;
  clearTimeout(startupGateTimer);
  startupGateTimer = setTimeout(() => {
    if (startupSplash) return; // l'écran de mise à jour gère sa propre limite
    releaseStartupHold();
  }, UPDATE_STARTUP_GATE);
  setTimeout(() => { checkForUpdates(); }, 150);
  setInterval(() => { checkForUpdates(); }, UPDATE_CHECK_INTERVAL);
}

function checkForUpdates() {
  if (!macAutoUpdateAllowed()) return Promise.resolve(null); // macOS non signé : lien manuel
  if (isDev()) return Promise.resolve(null); // pas de mise à jour en développement
  if (updateCheckPromise) return updateCheckPromise; // jamais deux contrôles en parallèle
  updateCheckPromise = autoUpdater.checkForUpdates()
    .catch((e) => { console.warn("alm:update: contrôle impossible :", updateErrorText(e)); return null; })
    .finally(() => { updateCheckPromise = null; });
  return updateCheckPromise;
}

/* Recherche MANUELLE (réglages → rechercher une mise à jour) : ouvre la fenêtre de contrôle.
   Le téléchargement reste automatique ; l'installation attend le clic « redémarrer et installer ». */
async function applyUpdateNow() {
  if (!macAutoUpdateAllowed()) { openManualDownload(); return; } // macOS non signé : lien GitHub
  if (isDev()) { send("alm:update-status", { state: "error", message: "mise à jour désactivée en développement", auto: false }); return; }
  if (directUpdateInProgress) { manualUpdate = true; openUpdateWindow(); return; }
  manualUpdate = true;
  directUpdateInProgress = true;

  if (updateReadyInfo) {
    lastUpdateStatus = { state: "downloaded", version: updateReadyInfo.version, notes: releaseNotesText(updateReadyInfo.releaseNotes), current: app.getVersion(), auto: false };
    openUpdateWindow();
    send("alm:update-status", lastUpdateStatus);
    directUpdateInProgress = false;
    return;
  }

  lastUpdateStatus = { state: "checking", current: app.getVersion(), auto: false };
  openUpdateWindow();
  sendUpdate("alm:update", lastUpdateStatus);
  send("alm:update-status", lastUpdateStatus);

  try { await checkForUpdates(); } catch { /* géré par l'événement error */ }

  // Filet de sécurité : si le serveur ne répond jamais, on ne laisse pas la fenêtre bloquée.
  setTimeout(() => {
    if (!directUpdateInProgress) return;
    if (lastUpdateStatus && lastUpdateStatus.state !== "checking") return;
    directUpdateInProgress = false;
    manualUpdate = false;
    emitUpdate({ state: "error", message: "aucune réponse du serveur de mise à jour", auto: false });
  }, 60000);
}

/* IPC mise à jour */
const fromUpdate = (e) => !!(updateWin && !updateWin.isDestroyed() && e.sender === updateWin.webContents);
ipcMain.on("alm:update-check", (e) => { if (fromUI(e) || fromUpdate(e)) { if (!macAutoUpdateAllowed()) openManualDownload(); else checkForUpdates(); } });
ipcMain.on("alm:update-apply", (e) => { if (fromUI(e) || fromUpdate(e)) applyUpdateNow(); });
ipcMain.on("alm:update-download", (e) => { if (fromUpdate(e) || fromUI(e)) autoUpdater.downloadUpdate().catch(() => {}); });
ipcMain.on("alm:update-install", (e) => { if (fromUpdate(e) || fromUI(e)) installSilently(); });
ipcMain.on("alm:update-later", (e) => {
  if (!fromUpdate(e)) return;
  directUpdateInProgress = false;
  manualUpdate = false;
  if (updateWin && !updateWin.isDestroyed()) updateWin.close(); // autoInstallOnAppQuit s'en charge à la fermeture
});
ipcMain.on("alm:update-open", (e) => {
  if (!fromUI(e)) return;
  if (!macAutoUpdateAllowed()) { openManualDownload(); return; } // macOS non signé : page de téléchargement
  manualUpdate = true;
  openUpdateWindow(); // la fenêtre reçoit le dernier état connu
});
ipcMain.handle("alm:app-version", (e) => { if (fromUI(e) || fromUpdate(e)) return app.getVersion(); return null; });

/* Mode développeur : publier une mise à jour — UNIQUEMENT hors version distribuée. Token GH_TOKEN en env, jamais embarqué. */
ipcMain.handle("alm:is-dev", (e) => { if (fromUI(e)) return isDev(); return false; });
ipcMain.on("alm:release", (e, bump, notes) => {
  if (!fromUI(e) || !isDev()) return; // désactivé dans la version distribuée
  const { spawn } = require("node:child_process");
  const args = ["run", "release", "--", String(bump || "patch"), String(notes || "")];
  try { spawn(process.platform === "win32" ? "npm.cmd" : "npm", args, { cwd: app.getAppPath(), env: process.env, stdio: "inherit", shell: true }).unref(); } catch {}
});

let quitting = false;
let tabCount = 0;
let exitCleared = false;
ipcMain.on("alm:tab-count", (e, n) => { if (fromUI(e)) tabCount = Math.max(0, Math.min(999, Number(n) || 0)); });

app.on("before-quit", () => {
  quitting = true;
  flushWrites();
  // Mise à jour déjà téléchargée : installation silencieuse + relance automatique,
  // même quand la mise à jour s'installe à la fermeture de l'app.
  if (!installingUpdate && updateReadyInfo) installSilently();
});

// Cookies effacés à la fermeture (réglage) : on laisse Chromium terminer avant de quitter.
app.on("will-quit", (e) => {
  if (exitCleared || !settings.clearCookiesOnExit) return;
  e.preventDefault();
  exitCleared = true;
  session.fromPartition(PART_NORMAL).clearStorageData({ storages: ["cookies"] }).catch(() => {}).finally(() => app.quit());
});
app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
