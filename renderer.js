const $ = (id) => document.getElementById(id);
const tabsEl = $("tabs");
const stage = $("stage");
const address = $("address");
const homePage = $("homePage");
const errorPage = $("errorPage");
const HOME = "alm://home";
// macOS : les feux rouge/jaune/vert sont natifs, la barre de titre doit leur laisser la place.
if (window.alm && window.alm.platform === "darwin") document.body.classList.add("mac");
const COSMETIC_CSS = [
  "ins.adsbygoogle", "ins[data-ad-client]", "iframe[src*='doubleclick.net']", "iframe[src*='googlesyndication.com']",
  "iframe[src*='googleads']", "div[id^='google_ads_iframe']", "div[id^='div-gpt-ad']", ".adsbygoogle", "a[href*='doubleclick.net']"
].join(",") + "{display:none!important}";

/* Stockage : lu une seule fois, tenu en mémoire, écrit en différé (pas de JSON.parse à chaque frappe). */
const store = (() => {
  const cache = new Map();
  const timers = new Map();
  const flush = (key) => {
    clearTimeout(timers.get(key));
    timers.delete(key);
    try { localStorage.setItem(key, JSON.stringify(cache.get(key))); } catch {}
  };
  const flushAll = () => [...timers.keys()].forEach(flush);
  addEventListener("pagehide", flushAll);
  addEventListener("beforeunload", flushAll);
  return {
    get(key, fallback) {
      if (!cache.has(key)) {
        let v = null;
        try { v = JSON.parse(localStorage.getItem(key)); } catch {}
        cache.set(key, v);
      }
      const v = cache.get(key);
      return v ?? fallback;
    },
    set(key, value) {
      cache.set(key, value);
      if (!timers.has(key)) timers.set(key, setTimeout(() => flush(key), 300));
    },
    setNow(key, value) {
      cache.set(key, value);
      clearTimeout(timers.get(key));
      timers.delete(key);
      try { localStorage.setItem(key, JSON.stringify(value)); } catch {}
    }
  };
})();

/* ---------- Réglages (schéma partagé settings-schema.js) ---------- */
const SCHEMA = (typeof window !== "undefined" && window.ALM_SETTINGS) || { DEFAULTS: {}, SECTIONS: [], RESTART_KEYS: [] };
const SETTINGS_CACHE_KEY = "alm-settings";
let appSettings = Object.assign({}, SCHEMA.DEFAULTS);
try {
  const cached = JSON.parse(localStorage.getItem(SETTINGS_CACHE_KEY) || "{}");
  if (cached && typeof cached === "object") appSettings = Object.assign(appSettings, cached);
} catch {}
const setting = (key) => appSettings[key];
const saveSettingsCache = () => { try { localStorage.setItem(SETTINGS_CACHE_KEY, JSON.stringify(appSettings)); } catch {} };

// Applique immédiatement les réglages visibles (le processus principal applique le reste).
function applyUISettings() {
  if (typeof light !== "undefined") {
    light = appSettings.theme === "system" ? prefersLight() : appSettings.theme === "light";
    applyTheme();
  }
  const body = document.body;
  body.classList.toggle("no-motion", appSettings.animations === false || appSettings.reduceMotion === true);
  body.classList.toggle("compact", !!appSettings.compact);
  body.classList.toggle("contrast", !!appSettings.highContrast);
  body.classList.toggle("no-focus-ring", appSettings.focusRing === false);
  if (appSettings.engine) store.set("alm-engine", appSettings.engine);
  if (appSettings.providerDefault) store.set(SEARCH_PROVIDER_DEFAULT_KEY, appSettings.providerDefault);
  syncPlaceholder();
  if (!homePage.classList.contains("hidden")) renderHome();
}

async function setSettingValue(key, value) {
  appSettings[key] = value;
  saveSettingsCache();
  applyUISettings();
  if (!window.alm || !window.alm.setSetting) return;
  try {
    const saved = await window.alm.setSetting(key, value);
    if (saved && typeof saved === "object") { appSettings = Object.assign({}, SCHEMA.DEFAULTS, saved); saveSettingsCache(); applyUISettings(); }
  } catch {}
}

const settingsAllowPopups = () => appSettings.allowPopups === true;
// Page d'accueil personnalisée : vide = accueil interne (alm://home).
function homeTarget() {
  const h = String(appSettings.homepage || "").trim();
  if (!h) return HOME;
  if (/^(https?:\/\/|file:\/\/)/i.test(h)) return h;
  return "https://" + h;
}

let tabs = [];
let activeId = null;
let nextId = 1;
let panelKind = null;
let panelFilter = "";
let adblockOn = store.get("alm-adblock", true);
const baseTotal = store.get("alm-total", 0);
let totalBlocked = baseTotal;
const closedStack = [];
let htmlFullscreen = false;

const BUILTIN_ENGINES = [
  { id: "google", name: "Google", url: "https://www.google.com/search?q=%s", kw: "g" },
  { id: "ddg", name: "DuckDuckGo", url: "https://duckduckgo.com/?q=%s", kw: "ddg" },
  { id: "bing", name: "Bing", url: "https://www.bing.com/search?q=%s", kw: "b" },
  { id: "qwant", name: "Qwant", url: "https://www.qwant.com/?q=%s", kw: "q" },
  { id: "ecosia", name: "Ecosia", url: "https://www.ecosia.org/search?q=%s", kw: "e" },
  { id: "brave", name: "Brave Search", url: "https://search.brave.com/search?q=%s", kw: "br" },
  { id: "youtube", name: "YouTube", url: "https://www.youtube.com/results?search_query=%s", kw: "yt" },
  { id: "wikipedia", name: "Wikipédia", url: "https://fr.wikipedia.org/w/index.php?search=%s", kw: "w" }
];
const allEngines = () => BUILTIN_ENGINES.concat(store.get("alm-engines-custom", []));
const currentEngine = () => { const all = allEngines(); return all.find((e) => e.id === store.get("alm-engine", "google")) || all[0]; };

/* ---------- Choix du moteur de recherche : [ Google ] [ Mon moteur ] ----------
   Architecture « provider » : changement instantané, sélection persistante, moteur par défaut configurable.
   « Mon moteur » est TOTALEMENT indépendant de Google et Bing : aucun appel, aucun secours, propre index/algorithme. */
const PROVIDER_GOOGLE = "google";
const PROVIDER_OWN = "own";
const SEARCH_PROVIDER_KEY = "alm-search-provider";                 // choix courant persistant
const SEARCH_PROVIDER_DEFAULT_KEY = "alm-search-provider-default"; // configuration du moteur par défaut
const OWN_ENGINE_KEY = "alm-own-engine";                           // configuration de « Mon moteur »
const GOOGLE_SEARCH = "https://www.google.com/search?q=%s";
const PROVIDER_LABEL = { [PROVIDER_GOOGLE]: "Google", [PROVIDER_OWN]: "Mon moteur" };

const defaultProvider = () => (store.get(SEARCH_PROVIDER_DEFAULT_KEY, PROVIDER_GOOGLE) === PROVIDER_OWN ? PROVIDER_OWN : PROVIDER_GOOGLE);
let searchProvider = store.get(SEARCH_PROVIDER_KEY, defaultProvider());
if (searchProvider !== PROVIDER_GOOGLE && searchProvider !== PROVIDER_OWN) searchProvider = defaultProvider();

function ownEngineConfig() {
  const c = store.get(OWN_ENGINE_KEY, {}) || {};
  return { url: typeof c.url === "string" ? c.url : "", name: typeof c.name === "string" && c.name ? c.name : "Mon moteur" };
}

// Requête Google — JAMAIS utilisée quand « Mon moteur » est actif.
const googleSearchUrl = (q) => GOOGLE_SEARCH.replace("%s", encodeURIComponent(q));

// Requête vers MON propre moteur : exclusivement son propre index, aucun Google/Bing, aucun repli.
function ownSearchUrl(q) {
  const cfg = ownEngineConfig();
  if (!cfg.url) return null; // moteur propre non connecté -> pas de résultats, surtout pas de secours Google
  let url;
  if (cfg.url.includes("%s")) url = cfg.url.replace("%s", encodeURIComponent(q));
  else url = cfg.url + (cfg.url.includes("?") ? "&" : "?") + "q=" + encodeURIComponent(q);
  // Sécurité dure : refuse toute cible Google/Bing pour « Mon moteur ».
  const h = hostOf(url);
  if (/(^|\.)google\.[a-z.]+$/i.test(h) || /(^|\.)google\.[a-z.]+/i.test(h) || /(^|\.)bing\.com$/i.test(h)) return null;
  return url;
}

// Construit l'URL de recherche selon le fournisseur sélectionné. Séparation stricte Google / Mon moteur.
function buildSearchUrl(query) {
  const q = String(query || "").trim();
  if (!q) return null;
  if (searchProvider === PROVIDER_OWN) return ownSearchUrl(q); // aucun appel Google/Bing, aucun secours
  return googleSearchUrl(q);
}

function setSearchProvider(provider) {
  searchProvider = provider === PROVIDER_OWN ? PROVIDER_OWN : PROVIDER_GOOGLE;
  store.set(SEARCH_PROVIDER_KEY, searchProvider); // conservé pendant la navigation (et au redémarrage)
  syncProviderToggle();
}
const getSearchProvider = () => searchProvider;

function syncProviderToggle() {
  const box = $("providerToggle");
  if (!box) return;
  box.querySelectorAll("[data-provider]").forEach((b) => {
    const on = b.getAttribute("data-provider") === searchProvider;
    b.classList.toggle("on", on);
    b.setAttribute("aria-checked", String(on));
    b.setAttribute("aria-pressed", String(on));
  });
}
// Les téléchargements interrompus au dernier arrêt sont marqués comme tels.
let downloads = store.get("alm-downloads", []).map((d) => (d.state === "progressing" || d.state === "paused" ? { ...d, state: "interrupted" } : d));

/* ---------- Utilitaires ---------- */

const hostOf = (u) => { try { return new URL(u).hostname; } catch { return ""; } };

function resolve(input) {
  const value = input.trim();
  if (!value || value === HOME) return { url: HOME, label: "accueil" };
  if (/^(https?:\/\/|file:\/\/)\S+$/i.test(value)) return { url: value, label: "ouvrir" };
  if (/^[a-z]:[\\/]/i.test(value)) return { url: "file:///" + value.replace(/\\/g, "/"), label: "ouvrir" };
  if (!/\s/.test(value)) {
    // adresses locales : localhost, IPv4, IPv6, nom:port
    if (/^(localhost|(\d{1,3}\.){3}\d{1,3}|\[[0-9a-f:]+\])(:\d{1,5})?([/?#]\S*)?$/i.test(value) || /^[\w-]+(\.[\w-]+)*:\d{2,5}([/?#]\S*)?$/.test(value)) {
      return { url: "http://" + value, label: "ouvrir" };
    }
    if (/^(?:[\p{L}\p{N}-]+\.)+\p{L}{2,}(?::\d{1,5})?(?:[/?#]\S*)?$/u.test(value)) return { url: "https://" + value, label: "ouvrir" };
  }
  // « Mon moteur » : recherche EXCLUSIVEMENT dans mon propre index/algorithme.
  // Aucun appel Google Search ou Bing Search, aucun résultat Google, aucun secours. (mots-clés + autres moteurs désactivés.)
  if (searchProvider === PROVIDER_OWN) {
    const url = ownSearchUrl(value);
    return { url: url || null, label: "rechercher · " + ownEngineConfig().name, own: true };
  }
  // mots-clés + moteurs existants conservés (ne rien casser).
  const m = value.match(/^(\S+)\s+(.+)$/);
  const eng = (m && allEngines().find((e) => e.kw && e.kw === m[1].toLowerCase())) || null;
  if (eng) return { url: eng.url.replace("%s", encodeURIComponent(m[2])), label: "rechercher · " + eng.name };
  // « Google » : recherche Google.
  if (searchProvider === PROVIDER_GOOGLE) return { url: googleSearchUrl(value), label: "rechercher · Google" };
  const cur = currentEngine();
  return { url: cur.url.replace("%s", encodeURIComponent(value)), label: "rechercher · " + cur.name };
}
const normalize = (input) => resolve(input).url;

const activeTab = () => tabs.find((t) => t.id === activeId);

let statusTimer = 0;
function setStatus(text, ms = 0) {
  const el = $("status");
  clearTimeout(statusTimer);
  el.textContent = text || "";
  el.classList.toggle("hidden", !text);
  if (text && ms) statusTimer = setTimeout(() => setStatus(""), ms);
}

let updateToastTimer = 0;
function showUpdateToast(text, ms = 8000) {
  const el = $("updateToast");
  if (!el) return;
  clearTimeout(updateToastTimer);
  el.textContent = text || "";
  el.classList.toggle("hidden", !text);
  if (text && ms) updateToastTimer = setTimeout(() => el.classList.add("hidden"), ms);
}

const ERRORS = {
  "-105": ["adresse introuvable", "ce site n’existe pas, ou tu n’as plus de connexion."],
  "-106": ["pas de connexion", "vérifie ton réseau : la page se rechargera toute seule au retour d’internet."],
  "-109": ["site injoignable", "l’adresse est inaccessible depuis ton réseau."],
  "-102": ["connexion refusée", "le site n’accepte pas la connexion."],
  "-118": ["trop long", "le site met trop de temps à répondre."],
  "-312": ["port bloqué", "ce port est interdit par mesure de sécurité."],
  "-310": ["trop de redirections", "le site renvoie en boucle vers d’autres adresses."],
  "-324": ["réponse vide", "le site a fermé la connexion sans répondre."]
};
function errorText(code, desc) {
  if (ERRORS[code]) return ERRORS[code];
  if (code <= -200 && code > -220) return ["connexion non sécurisée", "le certificat de sécurité du site est invalide ou expiré : il a été bloqué pour te protéger."];
  return ["la page n’a pas pu s’ouvrir", desc || "erreur inconnue"];
}

/* ---------- Onglets ---------- */

function newTabObject(url, isPrivate) {
  return { id: nextId++, title: "nouvel onglet", url, favicon: "", favBad: "", view: null, ready: false, loading: false, blocked: 0, wcId: null, sleeping: false, last: Date.now(), zoom: 0, private: isPrivate, error: null, pendingError: null, audible: false, muted: false, el: null, parts: null };
}

function makeTab(url = HOME, isPrivate = false, background = false) {
  const tab = newTabObject(HOME, isPrivate);
  const prev = activeTab();
  if (prev && !background) prev.last = Date.now();
  tabs.push(tab);
  if (url !== HOME) loadInTab(tab, url);
  if (background) { renderTabs(); return tab; }
  activeId = tab.id;
  showActive();
  if (url === HOME) address.focus();
  return tab;
}

function createView(tab, url) {
  const view = document.createElement("webview");
  view.className = "browser-view hidden";
  view.setAttribute("partition", tab.private ? "alm-private" : "persist:main");
  // Toujours déclarer allowpopups : sinon Chromium bloque window.open sans nous
  // prévenir, et une popup automatique ne serait pas comptée dans le bloqueur.
  // Le processus principal décide ensuite (réglage + action utilisateur réelle).
  view.setAttribute("allowpopups", "");
  view.setAttribute("src", url);
  const refresh = () => { if (activeId === tab.id) syncToolbar(); };

  view.addEventListener("dom-ready", () => {
    tab.ready = true;
    try { tab.wcId = view.getWebContentsId(); } catch {}
    if (adblockOn) view.insertCSS(COSMETIC_CSS).catch(() => {});
    applyZoom(tab);
    // Le clavier agit tout de suite sur la page (défilement, espace…) sans devoir cliquer dedans.
    if (activeId === tab.id && (document.activeElement === document.body || document.activeElement === view)) { try { view.focus(); } catch {} }
    refresh();
  });
  view.addEventListener("page-title-updated", (e) => {
    tab.title = e.title || "page web";
    if (!tab.private) {
      const history = store.get("alm-history", []);
      const last = history[history.length - 1];
      if (last && last.url === tab.url) { last.title = tab.title; store.set("alm-history", history); }
    }
    renderTabs();
  });
  view.addEventListener("page-favicon-updated", (e) => {
    tab.favicon = (e.favicons && e.favicons[0]) || "";
    if (!tab.private && tab.favicon) {
      const history = store.get("alm-history", []);
      const last = history[history.length - 1];
      if (last && last.url === tab.url) { last.icon = tab.favicon; store.set("alm-history", history); }
    }
    renderTabs();
  });
  view.addEventListener("did-navigate", (e) => {
    if (/^chrome-error:/i.test(e.url)) return; // page d'erreur de Chromium : la nôtre la remplace
    tab.url = e.url; tab.blocked = 0;
    if (tab.error || tab.pendingError) { tab.error = null; tab.pendingError = null; if (activeId === tab.id) renderError(); } // une page s'est bien ouverte (ex. repli HTTP)
    addHistory(tab); refresh(); updateBadge(); renderTabs();
  });
  view.addEventListener("did-navigate-in-page", (e) => {
    if (e.isMainFrame === false || /^chrome-error:/i.test(e.url)) return;
    tab.url = e.url;
    addHistory(tab); // les sites « à une seule page » (YouTube, Gmail…) comptent aussi
    refresh();
    renderTabs();
  });
  view.addEventListener("did-start-loading", () => {
    tab.loading = true;
    tab.pendingError = null;
    if (tab.error) { tab.error = null; if (activeId === tab.id) renderError(); }
    renderTabs(); refresh();
  });
  view.addEventListener("did-stop-loading", () => { tab.loading = false; renderTabs(); refresh(); });
  view.addEventListener("did-fail-load", (e) => {
    if (e.errorCode === -3 || e.isMainFrame === false) return;
    // Léger délai : si le processus principal retente en HTTP, on n'affiche pas d'erreur inutile.
    const err = { code: e.errorCode, desc: e.errorDescription, url: e.validatedURL || tab.url };
    tab.pendingError = err;
    setTimeout(() => {
      if (tab.pendingError !== err || !tab.view || tab.loading) return; // une autre navigation a déjà repris
      tab.pendingError = null;
      tab.error = err;
      tab.loading = false;
      if (tab.title === "nouvel onglet") tab.title = hostOf(err.url) || "erreur";
      renderTabs();
      if (activeId === tab.id) { renderError(); syncToolbar(); }
    }, 250);
  });
  view.addEventListener("render-process-gone", () => {
    tab.error = { code: 0, desc: "le processus de la page s’est arrêté.", url: tab.url, crashed: true };
    tab.loading = false;
    renderTabs();
    if (activeId === tab.id) renderError();
  });
  view.addEventListener("update-target-url", (e) => { if (activeId === tab.id) setStatus(e.url); });
  view.addEventListener("media-started-playing", () => { tab.audible = true; renderTabs(); });
  view.addEventListener("media-paused", () => { tab.audible = false; renderTabs(); });
  view.addEventListener("found-in-page", (e) => {
    if (activeId !== tab.id || !e.result) return;
    const r = e.result;
    $("findCount").textContent = r.matches ? r.activeMatchOrdinal + "/" + r.matches : "0";
    if (findOpen() && document.activeElement !== findInput) findInput.focus(); // la recherche ne vole pas le focus
  });
  // Plein écran d'une vidéo : toute la fenêtre, pas seulement la zone de la page.
  view.addEventListener("enter-html-full-screen", () => { htmlFullscreen = true; window.alm && window.alm.setFullscreen(true); });
  view.addEventListener("leave-html-full-screen", () => { if (htmlFullscreen) { htmlFullscreen = false; window.alm && window.alm.setFullscreen(false); } });

  tab.view = view;
  tab.ready = false;
  tab.sleeping = false;
  stage.appendChild(view);
}

function loadInTab(tab, url) {
  tab.url = url;
  tab.sleeping = false;
  tab.error = null;
  tab.pendingError = null;
  if (!tab.view) return createView(tab, url);
  // Avant « dom-ready », loadURL() lève une exception : on change alors simplement l'attribut src.
  if (!tab.ready) { try { tab.view.src = url; } catch {} return; }
  try { tab.view.loadURL(url).catch(() => {}); } catch {}
}

function showActive() {
  const tab = activeTab();
  if (tab && tab.sleeping && tab.url !== HOME) loadInTab(tab, tab.url); // réveil
  tabs.forEach((t) => t.view && t.view.classList.toggle("hidden", t !== tab));
  const onHome = !(tab && tab.view);
  homePage.classList.toggle("hidden", !onHome);
  if (onHome) renderHome();
  renderError();
  renderTabs();
  syncToolbar();
  updateBadge();
}

/* Les onglets sont créés une fois puis mis à jour sur place : plus de reconstruction complète
   à chaque titre, favicon ou chargement (moins de travail, pas de clignotement, clics fiables). */
let dragId = null;
let lastScrolled = null;

function buildTabEl(tab) {
  const item = document.createElement("div");
  item.setAttribute("role", "tab");
  item.draggable = true;
  const dot = document.createElement("span");
  dot.className = "tab-dot hidden";
  const img = document.createElement("img");
  img.className = "tab-favicon hidden";
  img.alt = "";
  img.draggable = false;
  img.onerror = () => { tab.favBad = tab.favicon; img.classList.add("hidden"); };
  const audio = document.createElement("button");
  audio.className = "tab-audio hidden";
  audio.textContent = "♪";
  audio.onclick = (e) => {
    e.stopPropagation();
    tab.muted = !tab.muted;
    try { tab.view && tab.view.setAudioMuted(tab.muted); } catch {}
    renderTabs();
  };
  const label = document.createElement("span");
  label.className = "tab-label";
  const close = document.createElement("button");
  close.className = "tab-close";
  close.textContent = "×";
  close.title = "Fermer l’onglet";
  close.setAttribute("aria-label", "Fermer l’onglet");
  close.onclick = (e) => { e.stopPropagation(); closeTab(tab.id); };
  item.append(dot, img, audio, label, close);

  item.onclick = () => activateTab(tab.id);
  item.onauxclick = (e) => { if (e.button === 1) closeTab(tab.id); };
  item.ondragstart = (e) => { dragId = tab.id; e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", ""); item.classList.add("dragging"); };
  item.ondragend = () => { dragId = null; item.classList.remove("dragging"); };
  item.ondragover = (e) => {
    if (dragId == null || dragId === tab.id) return;
    e.preventDefault();
    const from = tabs.findIndex((t) => t.id === dragId);
    const to = tabs.findIndex((t) => t.id === tab.id);
    const r = item.getBoundingClientRect();
    const after = e.clientX > r.left + r.width / 2;
    if ((from < to && !after) || (from > to && after)) return;
    const [moved] = tabs.splice(from, 1);
    tabs.splice(tabs.findIndex((t) => t.id === tab.id) + (after ? 1 : 0), 0, moved);
    renderTabs();
  };
  // Onglet créé : petite animation d'entrée (une seule fois, sans casser la mise à jour des classes).
  item.className = "tab entering";
  const endEnter = () => item.classList.remove("entering");
  item.addEventListener("animationend", endEnter, { once: true });
  setTimeout(endEnter, 260); // filet de sécurité (mouvement réduit, onglet masqué…)
  tab.el = item;
  tab.parts = { dot, img, audio, label };
}

function updateTabEl(tab) {
  const el = tab.el, p = tab.parts;
  // Classes gérées individuellement : aucune réécriture de className (préserve « entering », pas de clignotement).
  el.classList.add("tab");
  el.classList.toggle("active", tab.id === activeId);
  el.classList.toggle("sleeping", !!tab.sleeping);
  el.classList.toggle("private", !!tab.private);
  el.classList.toggle("failed", !!tab.error);
  el.setAttribute("aria-selected", tab.id === activeId ? "true" : "false");
  if (p.label.textContent !== tab.title) { p.label.textContent = tab.title; el.title = tab.title; }
  p.dot.classList.toggle("hidden", !tab.loading);
  const showImg = !tab.loading && !!tab.favicon && tab.favBad !== tab.favicon;
  if (showImg && p.img.getAttribute("src") !== tab.favicon) p.img.src = tab.favicon;
  p.img.classList.toggle("hidden", !showImg);
  const showAudio = tab.audible || tab.muted;
  p.audio.classList.toggle("hidden", !showAudio);
  if (showAudio) {
    p.audio.classList.toggle("muted", tab.muted);
    p.audio.title = tab.muted ? "Réactiver le son" : "Couper le son";
    p.audio.setAttribute("aria-label", p.audio.title);
  }
}

/* Rendu groupé : plusieurs événements dans la même image n'entraînent qu'un seul rendu. */
let renderScheduled = false;
function renderTabs() {
  if (renderScheduled) return;
  renderScheduled = true;
  requestAnimationFrame(renderTabsNow);
}
function renderTabsNow() {
  renderScheduled = false;
  tabs.forEach((tab, i) => {
    if (!tab.el) buildTabEl(tab);
    updateTabEl(tab);
    if (tabsEl.children[i] !== tab.el) tabsEl.insertBefore(tab.el, tabsEl.children[i] || null);
  });
  while (tabsEl.children.length > tabs.length) tabsEl.lastElementChild.remove();
  if (lastScrolled !== activeId) {
    lastScrolled = activeId;
    const a = activeTab();
    if (a && a.el) a.el.scrollIntoView({ inline: "nearest", block: "nearest" });
  }
  saveSession();
  if (window.alm && window.alm.setTabCount) window.alm.setTabCount(tabs.length);
}

// Animation de fermeture sans toucher au rendu des onglets : on anime une copie « fantôme ».
function animateTabClose(el) {
  try {
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) return;
    const ghost = el.cloneNode(true);
    ghost.classList.remove("active", "entering", "dragging", "sleeping", "failed");
    ghost.classList.add("tab-ghost");
    ghost.removeAttribute("aria-selected");
    ghost.style.position = "fixed";
    ghost.style.left = r.left + "px";
    ghost.style.top = r.top + "px";
    ghost.style.width = r.width + "px";
    ghost.style.height = r.height + "px";
    ghost.style.margin = "0";
    ghost.style.zIndex = "9999";
    ghost.style.pointerEvents = "none";
    document.body.appendChild(ghost);
    const done = () => ghost.remove();
    ghost.addEventListener("animationend", done, { once: true });
    setTimeout(done, 260);
  } catch {}
}

function activateTab(id) {
  if (id === activeId) return;
  closeFind();
  const prev = activeTab();
  if (prev) prev.last = Date.now();
  activeId = id;
  const tab = activeTab();
  if (tab) tab.last = Date.now();
  showActive();
  focusPage();
}

function focusPage() {
  const tab = activeTab();
  if (tab && tab.view && tab.ready) { try { tab.view.focus(); } catch {} }
}

function closeTab(id) {
  const index = tabs.findIndex((t) => t.id === id);
  if (index < 0) return;
  const tab = tabs[index];
  if (tab.url !== HOME && !tab.private) { closedStack.push(tab.url); if (closedStack.length > 10) closedStack.shift(); }
  const wasActive = activeId === id;
  if (wasActive) closeFind();
  if (tab.view) tab.view.remove();
  if (tab.el) { animateTabClose(tab.el); tab.el.remove(); }
  tabs.splice(index, 1);
  if (tab.private && !tabs.some((t) => t.private) && window.alm) window.alm.clearPrivate(); // efface cookies, cache, stockage
  if (!tabs.length) return makeTab();
  if (wasActive) activeId = tabs[Math.max(0, index - 1)].id;
  showActive();
  if (wasActive) focusPage();
}

function navigate(input) {
  const tab = activeTab();
  if (!tab || !input) return;
  address.blur();
  const resolved = resolve(input);
  const url = resolved.url;
  if (!url) { // « Mon moteur » sans moteur propre connecté : on n'appelle jamais Google/Bing en secours.
    setStatus("mon moteur : aucun résultat (moteur propre non connecté)", 2500);
    closeFind();
    return;
  }
  // Réglage : ouvrir les recherches dans un nouvel onglet.
  if (setting("openSearchNewTab") && /^rechercher/i.test(resolved.label || "") && tab.view) {
    closeFind();
    makeTab(url, tab.private);
    return;
  }
  closeFind();
  if (url === HOME) {
    if (tab.view) tab.view.remove();
    Object.assign(tab, { view: null, url: HOME, title: "nouvel onglet", favicon: "", loading: false, ready: false, sleeping: false, blocked: 0, error: null, pendingError: null });
  } else {
    loadInTab(tab, url);
  }
  showActive();
}

// Mise en veille des onglets inactifs : supprime leur page (RAM/CPU), recharge au clic.
const sleepMs = () => (Number(setting("sleepMinutes")) || 0) * 60 * 1000;
function sleepInactiveNow(force) {
  const limit = sleepMs();
  if (!limit && !force) return 0;
  const now = Date.now();
  let changed = 0;
  tabs.forEach((t) => {
    if (t.id === activeId || !t.view || t.loading) return;
    if (!force && now - t.last < limit) return;
    let audible = false;
    try { audible = t.view.isCurrentlyAudible(); } catch {}
    if (audible) return;
    t.view.remove();
    t.view = null;
    t.ready = false;
    t.wcId = null;
    t.audible = false;
    t.sleeping = true;
    changed++;
  });
  if (changed) renderTabs();
  return changed;
}
setInterval(() => {
  if (document.hidden) return; // pas de rendu/travail quand l'app est cachée
  sleepInactiveNow(false);
}, 60000);

/* ---------- Session : on retrouve ses onglets (les onglets en veille ne chargent rien) ---------- */

function saveSession() {
  const list = tabs.filter((t) => !t.private && t.url !== HOME);
  store.set("alm-session", {
    active: list.findIndex((t) => t.id === activeId),
    tabs: list.map((t) => ({ url: t.url, title: t.title, favicon: t.favicon }))
  });
}

function restoreSession() {
  if (setting("startup") !== "restore") return false; // réglage « page d'accueil »
  if (!store.get("alm-restore", true)) return false;
  const s = store.get("alm-session", null);
  const saved = s && Array.isArray(s.tabs) ? s.tabs.filter((t) => t && /^(https?|file):/i.test(t.url)).slice(0, 40) : [];
  if (!saved.length) return false;
  saved.forEach((t) => {
    const tab = newTabObject(t.url, false);
    tab.title = String(t.title || t.url).slice(0, 200);
    tab.favicon = typeof t.favicon === "string" ? t.favicon : "";
    tab.sleeping = true;
    tabs.push(tab);
  });
  const idx = Number.isInteger(s.active) && s.active >= 0 && s.active < tabs.length ? s.active : tabs.length - 1;
  activeId = tabs[idx].id;
  showActive();
  return true;
}

/* ---------- Page d'erreur ---------- */

function renderError() {
  const tab = activeTab();
  const e = tab && tab.error;
  errorPage.classList.toggle("hidden", !e);
  if (!e) return;
  const [title, text] = e.crashed ? ["la page a planté", e.desc] : errorText(e.code, e.desc);
  $("errTitle").textContent = title;
  $("errText").textContent = text;
  $("errUrl").textContent = e.url;
}

$("errRetry").onclick = () => {
  const tab = activeTab();
  if (!tab || !tab.error) return;
  const url = tab.error.url || tab.url;
  tab.error = null;
  renderError();
  loadInTab(tab, url);
};
// Retour d'internet : les pages qui avaient échoué faute de réseau se rechargent seules.
addEventListener("online", () => {
  tabs.forEach((t) => {
    if (t.error && (t.error.code === -105 || t.error.code === -106 || t.error.code === -109)) {
      const url = t.error.url;
      t.error = null;
      loadInTab(t, url);
    }
  });
  renderError();
});

/* ---------- Barre d'outils ---------- */

function isBookmarked(url) { return store.get("alm-bookmarks", []).some((b) => b.url === url); }

function syncToolbar() {
  const tab = activeTab();
  if (!tab) return;
  const onHome = tab.url === HOME || !tab.view;
  if (document.activeElement !== address) address.value = onHome ? "" : tab.url;
  let canBack = false, canForward = false;
  if (tab.view && tab.ready) {
    try { canBack = tab.view.canGoBack(); canForward = tab.view.canGoForward(); } catch {}
  }
  $("back").disabled = !canBack;
  $("forward").disabled = !canForward;
  $("bookmark").classList.toggle("on", !onHome && isBookmarked(tab.url));
  const secure = tab.url.startsWith("https://");
  $("lockIcon").classList.toggle("hidden", !secure);
  $("searchIcon").classList.toggle("hidden", secure);
  $("loadbar").classList.toggle("on", !!tab.loading);
}

function updateBadge() {
  const tab = activeTab();
  const n = tab && adblockOn ? tab.blocked : 0;
  $("badge").textContent = n > 99 ? "99+" : String(n);
  $("badge").classList.toggle("hidden", !n);
  $("shieldBtn").classList.toggle("off", !adblockOn);
}

/* ---------- Accueil ---------- */

function renderHome() {
  const chips = $("chips");
  chips.textContent = "";
  chips.classList.toggle("hidden", setting("showChips") === false);
  if (setting("showChips") === false) { renderContinue(); renderStats(); syncProviderToggle(); return; }
  const quick = [["google", "https://www.google.com"], ["youtube", "https://www.youtube.com"], ["wikipédia", "https://www.wikipedia.org"]];
  const marks = store.get("alm-bookmarks", []).slice(-6).reverse().map((b) => [b.title || b.url, b.url]);
  [...quick, ...marks].forEach(([label, url]) => {
    const b = document.createElement("button");
    b.className = "chip";
    b.textContent = label;
    b.onclick = () => navigate(url);
    chips.appendChild(b);
  });
  renderContinue();
  renderStats();
  syncProviderToggle();
}

function ago(t) {
  const m = Math.max(1, Math.round((Date.now() - t) / 60000));
  if (m < 60) return "il y a " + m + " min";
  const h = Math.round(m / 60);
  if (h < 24) return "il y a " + h + " h";
  const d = Math.round(h / 24);
  return "il y a " + d + (d > 1 ? " jours" : " jour");
}

// « Continuer avec ces onglets » : les dernières pages visitées, un clic pour reprendre.
function renderContinue() {
  const box = $("continue");
  const t = activeTab();
  const items = [];
  const seen = new Set();
  const history = store.get("alm-history", []);
  for (let i = history.length - 1; i >= 0 && items.length < 5; i--) {
    const e = history[i];
    const key = (e.title || e.url) + "|" + hostOf(e.url);
    if (seen.has(e.url) || seen.has(key)) continue;
    seen.add(e.url); seen.add(key);
    items.push(e);
  }
  const hidden = setting("showContinue") === false || store.get("alm-hide-continue", false) || (t && t.private) || !items.length;
  box.classList.toggle("hidden", !!hidden);
  if (hidden) return;
  const list = $("contList");
  list.textContent = "";
  const frag = document.createDocumentFragment();
  items.forEach((e) => {
    const host = hostOf(e.url).replace(/^www\./, "");
    const row = document.createElement("button");
    row.className = "cont-item";
    const tile = document.createElement("span");
    tile.className = "cont-tile";
    const letter = () => { tile.textContent = (host[0] || "?").toUpperCase(); };
    if (e.icon) {
      const img = document.createElement("img");
      img.alt = "";
      img.src = e.icon;
      img.onerror = () => { img.remove(); letter(); };
      tile.appendChild(img);
    } else letter();
    const txt = document.createElement("span");
    txt.className = "cont-txt";
    const title = document.createElement("b");
    title.textContent = e.title || e.url;
    const sub = document.createElement("small");
    sub.textContent = host + " · " + ago(e.time);
    txt.append(title, sub);
    row.append(tile, txt);
    row.onclick = () => navigate(e.url);
    frag.appendChild(row);
  });
  list.appendChild(frag);
}
$("contHide").onclick = () => { store.set("alm-hide-continue", true); renderContinue(); };
$("contMore").onclick = () => openPanel("history");

function renderStats() {
  const t = activeTab();
  if (setting("showStats") === false) { $("homeStats").textContent = ""; return; }
  $("homeStats").textContent = t && t.private
    ? "navigation privée · historique, cookies et cache effacés à la fermeture"
    : totalBlocked + " pubs et traqueurs bloqués" + (adblockOn ? "" : " · protection désactivée");
}

/* ---------- Historique, favoris, protection ---------- */

function addHistory(tab) {
  if (tab.private || !/^https?:/i.test(tab.url)) return;
  const history = store.get("alm-history", []);
  const last = history[history.length - 1];
  if (last && last.url === tab.url) return;
  history.push({ title: tab.title, url: tab.url, time: Date.now(), icon: tab.favicon || "" });
  store.set("alm-history", history.slice(-1000));
}

function toggleBookmark() {
  const tab = activeTab();
  if (!tab || !tab.view) return;
  let list = store.get("alm-bookmarks", []);
  if (list.some((b) => b.url === tab.url)) list = list.filter((b) => b.url !== tab.url);
  else list.push({ title: tab.title, url: tab.url });
  store.set("alm-bookmarks", list);
  syncToolbar();
  if (panelKind === "bookmarks") renderPanel();
}

async function renderShield(list) {
  const tab = activeTab();
  let st = null;
  try { if (window.alm && window.alm.adblockState) st = await window.alm.adblockState(); } catch {}
  const box = document.createElement("div");
  box.className = "shield-box";

  const row = document.createElement("div");
  row.className = "shield-row";
  const text = document.createElement("div");
  const title = document.createElement("b");
  title.textContent = "bloqueur de pubs";
  const sub = document.createElement("small");
  sub.textContent = "EasyList + EasyPrivacy + perso · réseau · trackers · pop-ups · YouTube";
  text.append(title, sub);
  const sw = document.createElement("button");
  sw.className = "switch" + (adblockOn ? " on" : "");
  sw.setAttribute("role", "switch");
  sw.setAttribute("aria-checked", String(adblockOn));
  sw.setAttribute("aria-label", "bloqueur de pubs");
  sw.title = adblockOn ? "Désactiver" : "Activer";
  sw.onclick = () => {
    adblockOn = !adblockOn;
    store.set("alm-adblock", adblockOn);
    window.alm && window.alm.setAdblock(adblockOn);
    updateBadge();
    renderPanel();
    if (tab && tab.view) tab.view.reload();
  };
  row.append(text, sw);

  const stats = document.createElement("div");
  stats.className = "shield-stats";
  const pageBlocked = adblockOn && tab ? tab.blocked : 0;
  const adsTotal = st ? st.adsTotal : 0;
  const trackersTotal = st ? st.trackersTotal : 0;
  [
    [pageBlocked, "sur cette page"],
    [totalBlocked, "au total"],
    [adsTotal, "pubs bloquées"],
    [trackersTotal, "trackers bloqués"]
  ].forEach(([n, label]) => {
    const d = document.createElement("div");
    const s = document.createElement("strong");
    s.textContent = n;
    const l = document.createElement("small");
    l.textContent = label;
    d.append(s, l);
    stats.appendChild(d);
  });

  // Désactiver le blocage sur ce site précis.
  const host = tab ? hostOf(tab.url).replace(/^www\./, "") : "";
  let siteRow = null;
  if (host) {
    const disabled = !!(st && Array.isArray(st.disabledSites) && st.disabledSites.some((d) => host === d || host.endsWith("." + d)));
    siteRow = document.createElement("div");
    siteRow.className = "shield-row";
    const t = document.createElement("div");
    const b = document.createElement("b"); b.textContent = "ce site";
    const s = document.createElement("small"); s.textContent = disabled ? "blocage désactivé" : "protégé";
    t.append(b, s);
    const siteSw = document.createElement("button");
    siteSw.className = "switch" + (!disabled ? " on" : "");
    siteSw.setAttribute("role", "switch");
    siteSw.setAttribute("aria-checked", String(!disabled));
    siteSw.setAttribute("aria-label", "protection sur ce site");
    siteSw.title = disabled ? "Réactiver sur ce site" : "Désactiver sur ce site";
    siteSw.onclick = () => { window.alm && window.alm.setSiteDisabled(host, !disabled); renderPanel(); if (tab && tab.view) tab.view.reload(); };
    siteRow.append(t, siteSw);
  }

  const note = document.createElement("div");
  note.className = "shield-note";
  note.textContent = "Blocage au niveau des requêtes réseau (Chromium) avec moteur de filtrage EasyList/EasyPrivacy + règles perso. Publicités, trackers, pop-ups, scripts, bannières, superpositions ; YouTube au mieux sans casser le lecteur. Paramètres de suivi (utm_*, fbclid, gclid…) retirés. Aucun blocage à 100 % garanti si un site change ses mécanismes.";

  // Listes de filtres reconnues + mise à jour auto.
  const listsBox = document.createElement("div");
  listsBox.className = "shield-note";
  const lists = (st && Array.isArray(st.lists)) ? st.lists.filter((l) => !l.builtin) : [];
  if (lists.length) {
    const lt = document.createElement("b"); lt.textContent = "listes de filtres"; listsBox.appendChild(lt);
    lists.forEach((l) => {
      const r = document.createElement("div");
      r.style.display = "flex"; r.style.justifyContent = "space-between"; r.style.alignItems = "center"; r.style.gap = "8px"; r.style.margin = "4px 0";
      const name = document.createElement("span"); name.textContent = `${l.name} (${l.count})`;
      const sw2 = document.createElement("button");
      sw2.className = "switch" + (l.enabled ? " on" : ""); sw2.setAttribute("role", "switch"); sw2.setAttribute("aria-checked", String(!!l.enabled));
      sw2.onclick = () => { window.alm && window.alm.setListEnabled(l.name, !l.enabled); renderPanel(); };
      r.append(name, sw2); listsBox.appendChild(r);
    });
  }
  const upd = document.createElement("button");
  upd.className = "btn ghost"; upd.style.marginTop = "8px"; upd.textContent = "mettre à jour les listes";
  upd.onclick = () => { window.alm && window.alm.updateFilters(); upd.textContent = "mise à jour…"; setTimeout(() => { upd.textContent = "mettre à jour les listes"; renderPanel(); }, 1500); };
  listsBox.appendChild(upd);

  // Règles personnalisées (syntaxe EasyList).
  const custBox = document.createElement("div");
  custBox.className = "shield-note";
  const ct = document.createElement("b"); ct.textContent = "règles personnalisées"; custBox.appendChild(ct);
  const ta = document.createElement("textarea");
  ta.value = st ? (st.customFilters || "") : "";
  ta.placeholder = "||exemple-pub.com^\nexample.com##.banniere\n@@||autoriser.com^";
  ta.rows = 3;
  ta.style.width = "100%"; ta.style.marginTop = "6px"; ta.style.fontFamily = "inherit"; ta.style.fontSize = "12px";
  const apply = document.createElement("button");
  apply.className = "btn ghost"; apply.style.marginTop = "6px"; apply.textContent = "appliquer";
  apply.onclick = () => { window.alm && window.alm.setCustomFilters(ta.value); apply.textContent = "appliqué ✓"; setTimeout(() => { apply.textContent = "appliquer"; }, 1200); };
  custBox.append(ta, apply);

  box.append(row, stats);
  if (siteRow) box.appendChild(siteRow);
  box.append(note, listsBox, custBox);
  list.appendChild(box);
}

/* Rendu du panneau groupé (recherche, rafraîchissements multiples → une seule reconstruction par image). */
let panelRenderScheduled = false;
function renderPanel() {
  if (panelRenderScheduled) return;
  panelRenderScheduled = true;
  requestAnimationFrame(renderPanelNow);
}
function renderPanelNow() {
  panelRenderScheduled = false;
  const list = $("panelList");
  list.textContent = "";
  const searchable = panelKind === "history" || panelKind === "bookmarks";
  $("panelClear").classList.toggle("hidden", panelKind === "shield" || panelKind === "settings");
  $("panelSearch").classList.toggle("hidden", !searchable);
  $("panel").classList.toggle("settings-mode", panelKind === "settings");
  if (panelKind === "shield") { $("panelTitle").textContent = "protection"; return renderShield(list); }
  if (panelKind === "downloads") { $("panelTitle").textContent = "téléchargements"; return renderDownloads(list); }
  if (panelKind === "settings") { $("panelTitle").textContent = "réglages"; return renderSettings(list); }

  const key = panelKind === "history" ? "alm-history" : "alm-bookmarks";
  $("panelTitle").textContent = panelKind === "history" ? "historique" : "favoris";
  const q = panelFilter.trim().toLowerCase();
  let items = store.get(key, []).slice().reverse();
  if (q) items = items.filter((x) => (x.title || "").toLowerCase().includes(q) || x.url.toLowerCase().includes(q));
  if (!items.length) {
    const empty = document.createElement("div");
    empty.className = "panel-empty";
    empty.textContent = q ? "aucun résultat." : panelKind === "history" ? "aucune page visitée." : "aucun favori.";
    list.appendChild(empty);
    return;
  }
  const frag = document.createDocumentFragment();
  items.slice(0, 200).forEach((entry) => {
    const row = document.createElement("div");
    row.className = "panel-item";
    const link = document.createElement("button");
    link.className = "panel-link";
    const title = document.createElement("span");
    title.textContent = entry.title || entry.url;
    const url = document.createElement("small");
    url.textContent = entry.url;
    link.append(title, url);
    link.onclick = () => { navigate(entry.url); closePanel(); };
    const del = document.createElement("button");
    del.className = "panel-del";
    del.textContent = "×";
    del.title = "Supprimer";
    del.setAttribute("aria-label", "Supprimer");
    del.onclick = () => {
      store.set(key, store.get(key, []).filter((x) => !(x.url === entry.url && x.time === entry.time)));
      renderPanel();
      syncToolbar();
    };
    row.append(link, del);
    frag.appendChild(row);
  });
  list.appendChild(frag);
}

function openPanel(kind) {
  closeFind();
  if (panelKind === kind && !$("panel").classList.contains("hidden")) return closePanel();
  panelKind = kind;
  panelFilter = "";
  $("panelSearch").value = "";
  renderPanel();
  $("panel").classList.remove("hidden");
  // renderPanel est groupé (image suivante) : on diffère le focus après l'affichage du champ.
  if (kind === "history" || kind === "bookmarks") requestAnimationFrame(() => $("panelSearch").focus());
}

function closePanel() {
  panelKind = null;
  $("panel").classList.add("hidden");
  $("panel").classList.remove("settings-mode");
  clearInterval(metricsTimer);
  resetClearConfirm();
  focusPage();
}

/* ---------- Téléchargements ---------- */

function fmtBytes(n) {
  if (!n || n < 0) return "0 o";
  const units = ["o", "Ko", "Mo", "Go"];
  let i = 0;
  while (n >= 1024 && i < 3) { n /= 1024; i++; }
  return (i ? n.toFixed(n < 10 ? 1 : 0) : Math.round(n)) + " " + units[i];
}

function saveDownloads() { store.set("alm-downloads", downloads.filter((d) => !d.private).slice(-50)); }

function updateDlBadge() {
  const n = downloads.filter((d) => d.state === "progressing" || d.state === "paused").length;
  $("dlBadge").textContent = String(n);
  $("dlBadge").classList.toggle("hidden", !n);
}

function dlAction(d, action) { if (window.alm) window.alm.downloadAction(d.id, d.path, action); }

function renderDownloads(list) {
  const items = downloads.slice().reverse();
  if (!items.length) {
    const e = document.createElement("div");
    e.className = "panel-empty";
    e.textContent = "aucun téléchargement.";
    list.appendChild(e);
    return;
  }
  items.forEach((d) => {
    const live = d.state === "progressing" || d.state === "paused";
    const pct = d.total > 0 ? Math.min(100, Math.round((d.received / d.total) * 100)) : 0;
    const row = document.createElement("div");
    row.className = "dl-item";
    const head = document.createElement("div");
    head.className = "dl-head";
    const name = document.createElement("b");
    name.textContent = d.name;
    name.title = d.path;
    head.appendChild(name);
    if (!live) {
      const del = document.createElement("button");
      del.className = "panel-del";
      del.textContent = "×";
      del.title = "Retirer de la liste";
      del.setAttribute("aria-label", "Retirer de la liste");
      del.onclick = () => { downloads = downloads.filter((x) => x.id !== d.id); saveDownloads(); updateDlBadge(); renderPanel(); };
      head.appendChild(del);
    }
    const info = document.createElement("small");
    info.textContent = live
      ? (d.state === "paused" ? "en pause · " : "") + fmtBytes(d.received) + (d.total > 0 ? " / " + fmtBytes(d.total) + " · " + pct + " %" : "")
      : d.state === "completed" ? fmtBytes(d.total || d.received) + " · terminé"
      : d.state === "cancelled" ? "annulé" : "interrompu";
    row.append(head, info);
    if (live) {
      const bar = document.createElement("div");
      bar.className = "dl-bar";
      const fill = document.createElement("div");
      fill.className = "dl-fill";
      fill.style.transform = "scaleX(" + pct / 100 + ")"; // composité par le GPU, pas de recalcul de mise en page
      bar.appendChild(fill);
      row.appendChild(bar);
    }
    const acts = document.createElement("div");
    acts.className = "dl-actions";
    const btn = (label, fn) => { const b = document.createElement("button"); b.className = "text-btn"; b.textContent = label; b.onclick = fn; acts.appendChild(b); };
    if (live) {
      btn(d.state === "paused" ? "reprendre" : "pause", () => dlAction(d, d.state === "paused" ? "resume" : "pause"));
      btn("annuler", () => dlAction(d, "cancel"));
    } else if (d.state === "completed") {
      btn("ouvrir", () => dlAction(d, "open"));
      btn("afficher le dossier", () => dlAction(d, "show"));
    }
    row.appendChild(acts);
    list.appendChild(row);
  });
}

// Effacer l'historique ou les favoris demande une confirmation (deuxième clic).
let clearTimer = 0;
function resetClearConfirm() {
  clearTimeout(clearTimer);
  $("panelClear").textContent = "effacer";
  $("panelClear").dataset.confirm = "";
}

function clearPanel() {
  if (panelKind === "downloads") {
    downloads = downloads.filter((d) => d.state === "progressing" || d.state === "paused");
    saveDownloads();
    updateDlBadge();
  } else {
    const btn = $("panelClear");
    if (!btn.dataset.confirm) {
      btn.dataset.confirm = "1";
      btn.textContent = "confirmer ?";
      clearTimer = setTimeout(resetClearConfirm, 3000);
      return;
    }
    resetClearConfirm();
    store.set(panelKind === "history" ? "alm-history" : "alm-bookmarks", []);
  }
  renderPanel();
  syncToolbar();
}

/* ---------- Réglages ---------- */

function syncPlaceholder() {
  address.placeholder = "rechercher avec " + currentEngine().name.toLowerCase() + " ou saisir une adresse";
}

function setTitle(box, text) {
  const t = document.createElement("div");
  t.className = "set-title";
  t.textContent = text;
  box.appendChild(t);
}

function renderChoice(box, title, key, options, fallback) {
  setTitle(box, title);
  const row = document.createElement("div");
  row.className = "seg";
  const current = store.get(key, fallback);
  options.forEach(([label, value]) => {
    const b = document.createElement("button");
    b.className = "seg-btn" + (current === value ? " on" : "");
    b.textContent = label;
    b.setAttribute("aria-pressed", String(current === value));
    b.onclick = () => { store.set(key, value); renderPanel(); };
    row.appendChild(b);
  });
  box.appendChild(row);
}

/* ---------- Réglages : centre de contrôle ---------- */
let settingsSection = SCHEMA.SECTIONS[0] ? SCHEMA.SECTIONS[0].id : "general";
let settingsQuery = "";
let metricsTimer = 0;

function fmtMem(kb) {
  const mo = kb / 1024;
  return mo >= 1024 ? (mo / 1024).toFixed(2) + " Go" : Math.round(mo) + " Mo";
}

function settingsAction(name, btn) {
  const flash = (txt) => {
    if (!btn) return;
    const old = btn.dataset.label || btn.textContent;
    btn.dataset.label = old;
    btn.textContent = txt;
    setTimeout(() => { if (btn.isConnected) btn.textContent = old; }, 1600);
  };
  switch (name) {
    case "clearCookies": window.alm && window.alm.clearCookies(); flash("effacés ✓"); break;
    case "resetPermissions": window.alm && window.alm.resetPermissions(); flash("réinitialisées ✓"); break;
    case "testNotification": window.alm && window.alm.notifyTest(); flash("envoyée ✓"); break;
    case "clearCache": window.alm && window.alm.clearCache(); flash("vidé ✓"); break;
    case "sleepTabs": { const n = sleepInactiveNow(true); setStatus(n + (n > 1 ? " onglets" : " onglet") + " en veille", 2500); flash("fait ✓"); break; }
    case "restart": window.alm && window.alm.restart(); break;
    case "addExtension":
      if (!window.alm || !window.alm.extensions) return;
      window.alm.extensions.add().then((r) => {
        if (r && r.ok) { setStatus("extension chargée : " + ((r.extension && r.extension.name) || ""), 4000); renderPanel(); }
        else if (r && r.error) setStatus("extension impossible : " + r.error, 6000);
      }).catch(() => {});
      break;
    case "resetSettings":
      if (!confirm("réinitialiser tous les réglages ? (favoris et historique conservés)")) return;
      window.alm && window.alm.resetSettings(false).then((s) => { if (s) { appSettings = Object.assign({}, SCHEMA.DEFAULTS, s); saveSettingsCache(); applyUISettings(); renderPanel(); } });
      break;
    case "resetAll":
      if (!confirm("tout réinitialiser : réglages, cookies, cache et autorisations ? (favoris et historique conservés)")) return;
      window.alm && window.alm.resetSettings(true).then((s) => { if (s) { appSettings = Object.assign({}, SCHEMA.DEFAULTS, s); saveSettingsCache(); applyUISettings(); renderPanel(); } });
      break;
  }
}

function makeSettingRow(item, sectionLabel) {
  const row = document.createElement("div");
  row.className = "set-row";
  row.dataset.text = (sectionLabel + " " + (item.label || "") + " " + (item.hint || "")).toLowerCase();

  const info = document.createElement("div");
  info.className = "set-info";
  const title = document.createElement("b");
  title.textContent = item.label || "";
  info.appendChild(title);
  if (item.hint) {
    const hint = document.createElement("small");
    hint.textContent = item.hint;
    info.appendChild(hint);
  }
  if (item.restart) {
    const tag = document.createElement("span");
    tag.className = "set-tag";
    tag.textContent = "redémarrage";
    info.appendChild(tag);
  }
  row.appendChild(info);

  const key = item.key;
  const value = key ? appSettings[key] : undefined;

  if (item.type === "toggle" && key) {
    const sw = document.createElement("button");
    sw.type = "button";
    sw.className = "switch" + (value ? " on" : "");
    sw.setAttribute("role", "switch");
    sw.setAttribute("aria-checked", String(!!value));
    sw.setAttribute("aria-label", item.label || key);
    sw.onclick = () => {
      const next = !sw.classList.contains("on");
      sw.classList.toggle("on", next);
      sw.setAttribute("aria-checked", String(next));
      if (key === "blockAds") {
        adblockOn = next;
        store.set("alm-adblock", next);
        window.alm && window.alm.setAdblock(next);
        updateBadge();
        if (!homePage.classList.contains("hidden")) renderStats();
      }
      setSettingValue(key, next);
      if (item.restart) setStatus("redémarrage requis pour appliquer ce réglage", 3500);
    };
    row.appendChild(sw);
  } else if (item.type === "select" && key) {
    const sel = document.createElement("select");
    sel.className = "set-select";
    sel.setAttribute("aria-label", item.label || key);
    (item.options || []).forEach(([label, v]) => {
      const o = document.createElement("option");
      o.value = String(v);
      o.textContent = label;
      sel.appendChild(o);
    });
    sel.value = String(value);
    sel.onchange = () => {
      const numeric = typeof SCHEMA.DEFAULTS[key] === "number";
      const v = numeric ? Number(sel.value) : sel.value;
      setSettingValue(key, numeric && !Number.isFinite(v) ? value : v);
      if (key === "proxyMode") renderPanel();
      if (key === "providerDefault") setSearchProvider(v);
      if (item.restart) setStatus("redémarrage requis pour appliquer ce réglage", 3500);
    };
    row.appendChild(sel);
  } else if (item.type === "slider" && key) {
    const wrap = document.createElement("div");
    wrap.className = "set-field slider";
    const range = document.createElement("input");
    range.type = "range";
    range.className = "set-range";
    range.min = String(item.min);
    range.max = String(item.max);
    range.step = String(item.step || 1);
    range.value = String(value);
    range.setAttribute("aria-label", item.label || key);
    const out = document.createElement("output");
    const paint = () => { out.textContent = range.value + (item.unit || ""); };
    paint();
    range.oninput = paint;
    range.onchange = () => setSettingValue(key, Number(range.value));
    wrap.append(range, out);
    row.appendChild(wrap);
  } else if ((item.type === "text" || item.type === "path") && key) {
    const wrap = document.createElement("div");
    wrap.className = "set-field";
    const input = document.createElement("input");
    input.type = "text";
    input.className = "set-input";
    input.value = value || "";
    input.placeholder = item.placeholder || "";
    input.spellcheck = false;
    input.autocomplete = "off";
    input.setAttribute("aria-label", item.label || key);
    if (item.type === "path") input.readOnly = true;
    input.onchange = () => setSettingValue(key, String(input.value).trim());
    wrap.appendChild(input);
    if (item.type === "path") {
      const browse = document.createElement("button");
      browse.type = "button";
      browse.className = "btn ghost set-mini";
      browse.textContent = "parcourir";
      browse.onclick = () => {
        if (!window.alm || !window.alm.chooseDir) return;
        window.alm.chooseDir().then((dir) => { if (dir) { input.value = dir; setSettingValue(key, dir); } }).catch(() => {});
      };
      wrap.appendChild(browse);
    }
    row.appendChild(wrap);
  } else if (item.type === "engine") {
    const sel = document.createElement("select");
    sel.className = "set-select";
    sel.setAttribute("aria-label", "moteur utilisé");
    allEngines().forEach((eng) => {
      const o = document.createElement("option");
      o.value = eng.id;
      o.textContent = eng.name;
      sel.appendChild(o);
    });
    sel.value = currentEngine().id;
    sel.onchange = () => {
      store.set("alm-engine", sel.value);
      syncPlaceholder();
      setSettingValue("engine", sel.value);
    };
    row.appendChild(sel);
  } else if (item.type === "langs" && key) {
    const opts = item.options || [];
    const sel = document.createElement("select");
    sel.className = "set-select";
    const current = JSON.stringify(value || []);
    opts.forEach(([label, v], i) => {
      const o = document.createElement("option");
      o.value = String(i);
      o.textContent = label;
      if (JSON.stringify(v) === current) o.selected = true;
      sel.appendChild(o);
    });
    sel.onchange = () => setSettingValue(key, opts[Number(sel.value)] ? opts[Number(sel.value)][1] : value);
    row.appendChild(sel);
  } else if (item.type === "action") {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "btn ghost set-mini";
    b.textContent = "exécuter";
    b.onclick = () => settingsAction(item.action, b);
    row.appendChild(b);
  } else if (item.type === "metrics") {
    row.classList.add("stack");
    const box = document.createElement("div");
    box.className = "set-metrics";
    box.textContent = "chargement…";
    row.appendChild(box);
    const paint = () => {
      if (!box.isConnected) return;
      const sec = box.closest(".set-section");
      if (sec && sec.classList.contains("hidden")) return;
      if (!window.alm || !window.alm.metrics) return;
      window.alm.metrics().then((m) => {
        if (!m || !box.isConnected) return;
        box.textContent = "";
        const head = document.createElement("div");
        head.className = "set-metrics-head";
        const tot = document.createElement("b");
        tot.textContent = fmtMem(m.totalMemKB || 0);
        const cp = document.createElement("span");
        cp.textContent = "processeur " + Math.round(m.totalCpu || 0) + " %";
        head.append(tot, cp);
        box.appendChild(head);
        (m.processes || []).slice().sort((a, b) => (b.memKB || 0) - (a.memKB || 0)).slice(0, 8).forEach((p) => {
          const line = document.createElement("div");
          line.className = "set-metric";
          const nm = document.createElement("span");
          nm.textContent = p.name || p.type;
          const mem = document.createElement("b");
          mem.textContent = fmtMem(p.memKB || 0);
          line.append(nm, mem);
          box.appendChild(line);
        });
      }).catch(() => {});
    };
    paint();
    clearInterval(metricsTimer);
    metricsTimer = setInterval(paint, 2000);
  } else if (item.type === "extensions") {
    row.classList.add("stack");
    const box = document.createElement("div");
    box.className = "set-ext-list";
    box.textContent = "chargement…";
    row.appendChild(box);
    if (window.alm && window.alm.extensions) {
      window.alm.extensions.list().then((list) => {
        if (!box.isConnected) return;
        box.textContent = "";
        if (!list || !list.length) { box.textContent = "aucune extension installée."; return; }
        list.forEach((ext) => {
          const line = document.createElement("div");
          line.className = "set-ext";
          const nm = document.createElement("span");
          nm.textContent = (ext.name || ext.id) + (ext.version ? " · v" + ext.version : "");
          const del = document.createElement("button");
          del.type = "button";
          del.className = "panel-del";
          del.textContent = "×";
          del.title = "retirer l'extension";
          del.setAttribute("aria-label", "retirer l'extension");
          del.onclick = () => window.alm.extensions.remove(ext.id).then(() => renderPanel()).catch(() => {});
          line.append(nm, del);
          box.appendChild(line);
        });
      }).catch(() => { box.textContent = "extensions indisponibles."; });
    }
  }
  return row;
}

function buildEngineManager() {
  const box = document.createElement("div");
  box.className = "set-engine-mgr";
  const head = document.createElement("div");
  head.className = "set-title";
  head.textContent = "moteurs installés";
  box.appendChild(head);

  const current = currentEngine().id;
  allEngines().forEach((eng) => {
    const row = document.createElement("div");
    row.className = "eng-row" + (eng.id === current ? " on" : "");
    const pick = document.createElement("button");
    pick.className = "eng-pick";
    const dot = document.createElement("span");
    dot.className = "eng-dot";
    const nm = document.createElement("span");
    nm.textContent = eng.name;
    const kw = document.createElement("small");
    kw.textContent = eng.kw ? eng.kw + " + espace" : "";
    pick.append(dot, nm, kw);
    pick.onclick = () => { store.set("alm-engine", eng.id); syncPlaceholder(); setSettingValue("engine", eng.id); renderPanel(); };
    row.appendChild(pick);
    if (eng.custom) {
      const del = document.createElement("button");
      del.className = "panel-del";
      del.textContent = "×";
      del.title = "supprimer ce moteur";
      del.setAttribute("aria-label", "supprimer ce moteur");
      del.onclick = () => {
        store.set("alm-engines-custom", store.get("alm-engines-custom", []).filter((x) => x.id !== eng.id));
        const next = eng.id === current ? "google" : store.get("alm-engine", "google");
        store.set("alm-engine", next);
        syncPlaceholder();
        setSettingValue("engine", next);
        renderPanel();
      };
      row.appendChild(del);
    }
    box.appendChild(row);
  });

  const form = document.createElement("div");
  form.className = "eng-form";
  const field = (ph) => { const i = document.createElement("input"); i.placeholder = ph; i.autocomplete = "off"; i.spellcheck = false; i.setAttribute("aria-label", ph); return i; };
  const iName = field("nom du moteur");
  const iUrl = field("https://exemple.com/?q=%s");
  const iKw = field("mot-clé (facultatif)");
  const msg = document.createElement("small");
  msg.className = "eng-msg";
  const add = document.createElement("button");
  add.className = "btn";
  add.textContent = "ajouter un moteur";
  add.onclick = () => {
    const name = iName.value.trim(), url = iUrl.value.trim(), kwv = iKw.value.trim().toLowerCase();
    if (!name || !/^https?:\/\/\S+$/i.test(url) || !url.includes("%s")) { msg.textContent = "nom requis ; l’adresse doit commencer par https:// et contenir %s à la place de la recherche."; return; }
    if (kwv && allEngines().some((e) => e.kw === kwv)) { msg.textContent = "ce mot-clé est déjà utilisé."; return; }
    const custom = store.get("alm-engines-custom", []);
    custom.push({ id: "c" + Date.now(), name, url, kw: kwv, custom: true });
    store.set("alm-engines-custom", custom);
    renderPanel();
  };
  form.append(iName, iUrl, iKw, add, msg);
  box.appendChild(form);
  return box;
}

function buildUpdatesBlock() {
  const box = document.createElement("div");
  box.className = "set-update-block";
  const title = document.createElement("div");
  title.className = "set-title";
  title.textContent = "mises à jour";
  box.appendChild(title);
  const info = document.createElement("p");
  info.className = "set-desc";
  info.textContent = "les mises à jour sont téléchargées et installées automatiquement, sans assistant ni demande d'administrateur. la version portable ne se met pas à jour toute seule.";
  box.appendChild(info);
  const actions = document.createElement("div");
  actions.className = "set-actions";
  const mk = (label, fn) => {
    const b = document.createElement("button");
    b.className = "btn ghost";
    b.textContent = label;
    b.onclick = () => { fn(); b.textContent = "en cours…"; setTimeout(() => { if (b.isConnected) b.textContent = label; }, 2200); };
    actions.appendChild(b);
  };
  // Recherche manuelle : ouvre la fenêtre de contrôle ; l'installation attend le clic.
  mk("rechercher une mise à jour", () => window.alm && window.alm.applyUpdate());
  // Mode développeur uniquement (jamais dans la version distribuée).
  if (window.alm && window.alm.isDev) {
    window.alm.isDev().then((dev) => {
      if (!dev) return;
      const b = document.createElement("button");
      b.className = "btn ghost";
      b.textContent = "publier une mise à jour (dev)";
      b.onclick = () => {
        const notes = window.prompt("notes de version :", "") || "";
        const bump = (window.prompt("patch / minor / major :", "patch") || "patch").toLowerCase();
        window.alm.devRelease(["patch", "minor", "major"].includes(bump) ? bump : "patch", notes);
        b.textContent = "publication…"; setTimeout(() => { if (b.isConnected) b.textContent = "publier une mise à jour (dev)"; }, 1800);
      };
      actions.appendChild(b);
    }).catch(() => {});
  }
  box.appendChild(actions);
  return box;
}

function buildSettingsSection(sec) {
  const el = document.createElement("section");
  el.className = "set-section";
  el.dataset.section = sec.id;
  const h = document.createElement("h2");
  h.textContent = sec.label;
  el.appendChild(h);
  if (sec.desc) {
    const p = document.createElement("p");
    p.className = "set-desc";
    p.textContent = sec.desc;
    el.appendChild(p);
  }
  (sec.items || []).forEach((item) => {
    if (item.when) {
      const parts = String(item.when).split("=");
      if (String(appSettings[parts[0]]) !== parts[1]) return;
    }
    el.appendChild(makeSettingRow(item, sec.label));
  });
  if (sec.id === "search") el.appendChild(buildEngineManager());
  if (sec.id === "advanced") el.appendChild(buildUpdatesBlock());
  return el;
}

function renderSettings(list) {
  clearInterval(metricsTimer);
  const panel = $("panel");
  panel.classList.add("settings-mode");
  list.textContent = "";

  const app = document.createElement("div");
  app.className = "set-app";
  const side = document.createElement("aside");
  side.className = "set-side";
  const search = document.createElement("input");
  search.type = "search";
  search.className = "set-search";
  search.placeholder = "rechercher un réglage";
  search.value = settingsQuery;
  search.setAttribute("aria-label", "rechercher un réglage");
  const nav = document.createElement("nav");
  nav.className = "set-nav";
  const main = document.createElement("div");
  main.className = "set-main";
  const sections = new Map();
  SCHEMA.SECTIONS.forEach((sec) => {
    const el = buildSettingsSection(sec);
    sections.set(sec.id, el);
    main.appendChild(el);
  });

  const activate = (id) => {
    settingsSection = id;
    settingsQuery = "";
    search.value = "";
    nav.querySelectorAll("button").forEach((b) => {
      const on = b.dataset.section === id;
      b.classList.toggle("on", on);
      b.setAttribute("aria-current", on ? "true" : "false");
    });
    main.querySelectorAll(".set-section").forEach((el) => {
      const on = el.dataset.section === id;
      el.classList.toggle("hidden", !on);
      if (on) el.querySelectorAll(".set-row").forEach((r) => r.classList.remove("hidden"));
    });
    main.scrollTop = 0;
  };

  SCHEMA.SECTIONS.forEach((sec) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "set-nav-btn";
    b.dataset.section = sec.id;
    b.textContent = sec.label;
    b.onclick = () => activate(sec.id);
    nav.appendChild(b);
  });

  search.oninput = () => {
    settingsQuery = search.value;
    const needle = settingsQuery.trim().toLowerCase();
    if (!needle) { activate(settingsSection); return; }
    SCHEMA.SECTIONS.forEach((sec) => {
      const el = sections.get(sec.id);
      if (!el) return;
      const secHit = sec.label.toLowerCase().includes(needle);
      let found = 0;
      el.querySelectorAll(".set-row").forEach((r) => {
        const hit = secHit || (r.dataset.text || "").includes(needle);
        r.classList.toggle("hidden", !hit);
        if (hit) found++;
      });
      el.classList.toggle("hidden", found === 0);
    });
    nav.querySelectorAll("button").forEach((b) => b.classList.remove("on"));
    main.scrollTop = 0;
  };

  side.append(search, nav);
  app.append(side, main);
  list.appendChild(app);

  const wanted = SCHEMA.SECTIONS.some((s) => s.id === settingsSection) ? settingsSection : (SCHEMA.SECTIONS[0] && SCHEMA.SECTIONS[0].id);
  if (wanted) activate(wanted);
}

/* ---------- Recherche universelle (barre d'adresse) ---------- */

const suggestEl = $("suggest");
let sugItems = [];
let sugIndex = 0;

function buildSuggestions(raw) {
  const q = raw.trim().toLowerCase();
  if (!q) return [];
  const first = resolve(raw);
  const out = [{ kind: first.label, title: raw.trim(), url: first.url, first: true }];
  const seen = new Set([first.url]);
  const hit = (...fields) => fields.some((f) => f && f.toLowerCase().includes(q));
  const add = (item) => { if (seen.has(item.url)) return; seen.add(item.url); out.push(item); };
  tabs.forEach((t) => { if (t.url !== HOME && t.id !== activeId && !t.private && hit(t.title, t.url)) add({ kind: "onglet", title: t.title, url: t.url, tabId: t.id }); });
  store.get("alm-bookmarks", []).forEach((b) => { if (hit(b.title, b.url)) add({ kind: "favori", title: b.title || b.url, url: b.url }); });
  const history = store.get("alm-history", []);
  for (let i = history.length - 1; i >= 0 && out.length < 8; i--) {
    if (hit(history[i].title, history[i].url)) add({ kind: "historique", title: history[i].title || history[i].url, url: history[i].url });
  }
  downloads.forEach((d) => { if (d.state === "completed" && !d.private && hit(d.name)) out.push({ kind: "fichier", title: d.name, dl: d }); });
  return out.slice(0, 9);
}

function renderSuggest() {
  suggestEl.textContent = "";
  if (!sugItems.length) return suggestEl.classList.add("hidden");
  const r = $("addressForm").getBoundingClientRect();
  suggestEl.style.left = r.left + "px";
  suggestEl.style.top = r.bottom + 6 + "px";
  suggestEl.style.width = r.width + "px";
  sugItems.forEach((it, i) => {
    const row = document.createElement("div");
    row.className = "sug-item" + (i === sugIndex ? " sel" : "");
    const t = document.createElement("span");
    t.className = "sug-title";
    t.textContent = it.title;
    const u = document.createElement("small");
    u.className = "sug-url";
    u.textContent = it.first ? "" : (it.url || "");
    const k = document.createElement("em");
    k.className = "sug-kind";
    k.textContent = it.kind;
    row.append(t, u, k);
    row.onmousedown = (e) => { e.preventDefault(); pickSuggestion(i); };
    suggestEl.appendChild(row);
  });
  suggestEl.classList.remove("hidden");
}

function hideSuggest() { sugItems = []; suggestEl.classList.add("hidden"); }

function pickSuggestion(i) {
  const it = sugItems[i];
  hideSuggest();
  address.blur();
  if (!it) return;
  if (it.tabId) activateTab(it.tabId);
  else if (it.dl) dlAction(it.dl, "open");
  else navigate(it.url);
}

/* ---------- Recherche dans la page ---------- */

const findBar = $("findBar");
const findInput = $("findInput");
const findOpen = () => !findBar.classList.contains("hidden");

function openFind() {
  const tab = activeTab();
  if (!tab || !tab.view || !tab.ready) return;
  if (!$("panel").classList.contains("hidden")) { panelKind = null; $("panel").classList.add("hidden"); } // pas de chevauchement
  findBar.classList.remove("hidden");
  findInput.focus();
  findInput.select();
  if (findInput.value) runFind(false, true);
}

function closeFind() {
  if (!findOpen()) return;
  findBar.classList.add("hidden");
  $("findCount").textContent = "";
  const tab = activeTab();
  try { tab && tab.view && tab.view.stopFindInPage("clearSelection"); } catch {}
}

function runFind(forward = true, fresh = false) {
  const tab = activeTab();
  const text = findInput.value;
  if (!tab || !tab.view) return;
  try {
    if (!text) { tab.view.stopFindInPage("clearSelection"); $("findCount").textContent = ""; return; }
    // Electron : passer findNext:false explicitement annule la recherche, on ne l'envoie que pour « suivant ».
    const opts = { forward };
    if (!fresh) opts.findNext = true;
    tab.view.findInPage(text, opts);
  } catch {}
}

findInput.addEventListener("input", () => runFind(true, true));
findInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") { e.preventDefault(); runFind(!e.shiftKey, false); }
  else if (e.key === "Escape") { e.preventDefault(); closeFind(); focusPage(); }
});
$("findNext").onclick = () => runFind(true, false);
$("findPrev").onclick = () => runFind(false, false);
$("findClose").onclick = () => { closeFind(); focusPage(); };

/* ---------- Autorisations demandées par les sites ---------- */

const permQueue = [];
let permCurrent = null;

function showNextPerm() {
  if (permCurrent || !permQueue.length) return;
  permCurrent = permQueue.shift();
  $("permText").textContent = permCurrent.host + " souhaite " + permCurrent.label;
  $("permBar").classList.remove("hidden");
}

function answerPerm(allow) {
  if (!permCurrent) return;
  window.alm && window.alm.permissionAnswer(permCurrent.id, allow);
  permCurrent = null;
  $("permBar").classList.add("hidden");
  showNextPerm();
}
$("permAllow").onclick = () => answerPerm(true);
$("permDeny").onclick = () => answerPerm(false);

/* ---------- Raccourcis, zoom ---------- */

const defaultZoomLevel = () => {
  const pct = Math.max(20, Math.min(300, Number(setting("defaultZoom")) || 100));
  return Math.round((Math.log(pct / 100) / Math.log(1.2)) * 100) / 100;
};

function applyZoom(tab) {
  const saved = store.get("alm-zoom", {})[hostOf(tab.url)];
  const level = typeof saved === "number" ? saved : defaultZoomLevel(); // le zoom est retenu par site
  tab.zoom = level;
  if (level) { try { tab.view.setZoomLevel(level); } catch {} }
}

function zoom(delta) {
  const tab = activeTab();
  if (!tab || !tab.view || !tab.ready) return;
  tab.zoom = delta === 0 ? 0 : Math.max(-3, Math.min(5, tab.zoom + delta));
  try { tab.view.setZoomLevel(tab.zoom); } catch {}
  const host = hostOf(tab.url);
  if (host) {
    const map = { ...store.get("alm-zoom", {}) };
    if (tab.zoom) map[host] = tab.zoom; else delete map[host];
    store.set("alm-zoom", map);
  }
  setStatus("zoom " + Math.round(100 * Math.pow(1.2, tab.zoom)) + " %", 1200);
}

function runShortcut(name) {
  const tab = activeTab();
  if (name.startsWith("tab:")) {
    if (!tabs.length) return;
    const target = name === "tab:last" ? tabs[tabs.length - 1] : tabs[+name.slice(4) - 1];
    return target && activateTab(target.id);
  }
  switch (name) {
    case "new-tab": return makeTab();
    case "private-tab": return makeTab(HOME, true);
    case "downloads": return openPanel("downloads");
    case "history": return openPanel("history");
    case "bookmark": return toggleBookmark();
    case "close-tab": return closeTab(activeId);
    case "focus-address": return address.focus();
    case "reload": return tab && tab.view && tab.view.reload();
    case "reload-hard": return tab && tab.view && tab.view.reloadIgnoringCache();
    case "back": return tab && tab.view && tab.view.canGoBack() && tab.view.goBack();
    case "forward": return tab && tab.view && tab.view.canGoForward() && tab.view.goForward();
    case "find": return openFind();
    case "print": return tab && tab.view && tab.ready && tab.view.print();
    case "fullscreen": return window.alm && window.alm.setFullscreen(!document.body.classList.contains("fs"));
    case "reopen-tab": return closedStack.length && makeTab(closedStack.pop());
    case "zoom-in": return zoom(1);
    case "zoom-out": return zoom(-1);
    case "zoom-reset": return zoom(0);
    case "devtools": return tab && tab.view && tab.view.openDevTools();
    case "next-tab":
    case "prev-tab": {
      if (tabs.length < 2) return;
      const i = tabs.findIndex((t) => t.id === activeId);
      return activateTab(tabs[(i + (name === "next-tab" ? 1 : tabs.length - 1)) % tabs.length].id);
    }
  }
}

// Les raccourcis sont gérés par le processus principal (une seule table, interface et pages).
document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return;
  if (findOpen()) { closeFind(); focusPage(); }
  else if (!$("panel").classList.contains("hidden")) closePanel();
});

/* ---------- Événements ---------- */

$("addressForm").addEventListener("submit", (e) => {
  e.preventDefault();
  if (sugIndex > 0 && sugItems[sugIndex]) pickSuggestion(sugIndex);
  else { hideSuggest(); navigate(address.value); }
});
address.addEventListener("input", () => { sugItems = buildSuggestions(address.value); sugIndex = 0; renderSuggest(); });
address.addEventListener("keydown", (e) => {
  if (e.key === "Escape") { hideSuggest(); address.blur(); const t = activeTab(); address.value = t && t.view ? t.url : ""; focusPage(); }
  else if ((e.key === "ArrowDown" || e.key === "ArrowUp") && sugItems.length) {
    e.preventDefault();
    sugIndex = (sugIndex + (e.key === "ArrowDown" ? 1 : sugItems.length - 1)) % sugItems.length;
    renderSuggest();
  }
});
$("homeSearch").addEventListener("submit", (e) => { e.preventDefault(); navigate($("homeInput").value); $("homeInput").value = ""; });
// Un clic dans la barre sélectionne toute l'adresse (sans que le relâchement du clic annule la sélection).
let justFocused = false;
address.addEventListener("focus", () => { address.select(); justFocused = true; });
address.addEventListener("mouseup", (e) => { if (justFocused) e.preventDefault(); justFocused = false; });
address.addEventListener("blur", () => { justFocused = false; hideSuggest(); syncToolbar(); });
$("panelSearch").addEventListener("input", (e) => { panelFilter = e.target.value; renderPanel(); });
$("newTab").onclick = () => makeTab();
$("back").onclick = () => runShortcut("back");
$("forward").onclick = () => runShortcut("forward");
$("reload").onclick = () => runShortcut("reload");
$("home").onclick = () => navigate(homeTarget());
$("bookmark").onclick = toggleBookmark;
$("shieldBtn").onclick = () => openPanel("shield");
$("bookmarksBtn").onclick = () => openPanel("bookmarks");
$("historyBtn").onclick = () => openPanel("history");
$("panelClose").onclick = closePanel;
$("panelClear").onclick = clearPanel;
$("downloadsBtn").onclick = () => openPanel("downloads");
$("settingsBtn").onclick = () => openPanel("settings");
$("menuBtn").onclick = () => openPanel("settings"); // 3 petits points -> Réglages
$("privateTab").onclick = () => makeTab(HOME, true);
// Sélecteur de moteur de recherche : [ Google ] [ Mon moteur ], changement instantané + persistant.
$("providerToggle").addEventListener("click", (e) => {
  const b = e.target.closest("[data-provider]");
  if (!b) return;
  e.preventDefault();
  setSearchProvider(b.getAttribute("data-provider"));
});

// Les boutons n'ont qu'une infobulle : on la reprend comme nom accessible (lecteurs d'écran).
document.querySelectorAll(".ib[title]").forEach((b) => b.setAttribute("aria-label", b.title.replace(/\s*\(.*\)$/, "")));

/* ---------- Thème ---------- */

const prefersLight = () => matchMedia("(prefers-color-scheme: light)").matches;
let light = appSettings.theme === "system" || !appSettings.theme ? prefersLight() : appSettings.theme === "light";
function applyTheme() {
  document.body.classList.toggle("light", light);
  window.alm && window.alm.setTheme(light);
}
$("themeBtn").onclick = () => {
  const next = light ? "dark" : "light";
  appSettings.theme = next;
  saveSettingsCache();
  setSettingValue("theme", next); // applique + persiste côté processus principal
};
applyTheme();
try { matchMedia("(prefers-color-scheme: light)").addEventListener("change", () => { if (appSettings.theme === "system") applyUISettings(); }); } catch {}

/* ---------- Liaison avec le processus principal ---------- */

if (window.alm) {
  window.alm.onOpenTab((p) => {
    const o = typeof p === "string" ? { url: p } : p;
    // Un lien ouvert depuis un onglet privé reste dans un onglet privé.
    makeTab(o.url, !!o.private, !!o.background);
  });
  // Recherche « rechercher «…» » : utilise le moteur sélectionné (Google / Mon moteur). Pas de secours Google pour Mon moteur.
  window.alm.onSearch((p) => {
    const o = typeof p === "string" ? { query: p } : (p || {});
    if (!o.query) return;
    const url = buildSearchUrl(o.query);
    if (!url) { setStatus("mon moteur : aucun résultat (moteur propre non connecté)", 2500); return; }
    makeTab(url, !!o.private, !!o.background);
  });
  window.alm.onShortcut(runShortcut);
  window.alm.onStatus((msg) => setStatus(msg, 4000));
  window.alm.onFullscreen((on) => document.body.classList.toggle("fs", !!on));
  window.alm.onPermission((p) => { permQueue.push(p); showNextPerm(); });
  window.alm.onDownloads((list) => {
    list.forEach((e) => {
      const i = downloads.findIndex((d) => d.id === e.id);
      if (i < 0) { downloads.push(e); setStatus("téléchargement : " + e.name, 3000); } else downloads[i] = e;
    });
    downloads = downloads.slice(-100);
    saveDownloads();
    updateDlBadge();
    if (panelKind === "downloads") renderPanel();
  });
  window.alm.onBlocked(({ counts, total }) => {
    tabs.forEach((t) => { if (t.wcId != null && counts[t.wcId] != null) t.blocked = counts[t.wcId]; });
    totalBlocked = baseTotal + total;
    store.set("alm-total", totalBlocked);
    updateBadge();
    if (!homePage.classList.contains("hidden")) renderStats();
    if (panelKind === "shield") renderPanel();
  });
  window.alm.setAdblock(adblockOn);
  // Mise à jour : écran « mise à jour… » intégré à la fenêtre principale (aucune fenêtre séparée).
  if (window.alm.onBootUpdate) {
    window.alm.onBootUpdate((d) => {
      const el = $("bootUpdate");
      if (!el) return;
      if (!d || d.state === "hidden") { el.classList.add("hidden"); return; }
      el.classList.remove("hidden");
      const text = $("bootText"), fill = $("bootFill");
      if (d.state === "downloading") {
        const pct = Math.max(0, Math.min(100, Number(d.percent) || 0));
        text.textContent = "mise à jour… " + Math.round(pct) + " %";
        fill.style.transform = "scaleX(" + (pct / 100) + ")";
      } else if (d.state === "downloaded") {
        text.textContent = "mise à jour prête, redémarrage…";
        fill.style.transform = "scaleX(1)";
      } else {
        text.textContent = "mise à jour…";
        fill.style.transform = "scaleX(0)";
      }
    });
  }
  // Mise à jour : automatique et silencieuse. On ne montre un message que si l'utilisateur
  // a lancé une recherche manuelle, ou quand une mise à jour est prête (toast discret).
  if (window.alm.onUpdateStatus) {
    window.alm.onUpdateStatus((d) => {
      if (!d) return;
      if (d.state === "downloaded" && d.auto) {
        showUpdateToast("mise à jour prête, elle s'installera au prochain redémarrage");
        return;
      }
      if (d.auto) return; // contrôle automatique : aucun bruit dans l'interface
      if (d.state === "checking") setStatus("recherche de mise à jour…", 3000);
      else if (d.state === "available") setStatus("mise à jour disponible" + (d.version ? " : " + d.version : "") + " — téléchargement…", 8000);
      else if (d.state === "none") setStatus("déjà à jour" + (d.current ? " (" + d.current + ")" : ""), 4000);
      else if (d.state === "downloaded") setStatus("mise à jour prête — redémarrer et installer", 8000);
      else if (d.state === "error") setStatus("mise à jour impossible : " + String(d.message || "erreur inconnue").slice(0, 140), 9000);
    });
  }
}

syncPlaceholder();
syncProviderToggle();
updateDlBadge();
applyUISettings();
if (!restoreSession()) makeTab(setting("startup") === "home" ? homeTarget() : HOME);
if (window.alm) window.alm.ready(); // liens passés en ligne de commande / par une 2e instance

/* Réglages : le processus principal est la source de vérité (settings.json). */
if (window.alm && window.alm.getSettings) {
  window.alm.getSettings().then((s) => {
    if (!s || typeof s !== "object") return;
    appSettings = Object.assign({}, SCHEMA.DEFAULTS, s);
    saveSettingsCache();
    applyUISettings();
    adblockOn = appSettings.blockAds !== false;
    if (panelKind === "shield" || panelKind === "settings") renderPanel();
  }).catch(() => {});
}

// Effacement de l'historique à la fermeture (réglage confidentialité) — favoris et réglages conservés.
addEventListener("pagehide", () => {
  if (setting("clearOnExit")) store.setNow("alm-history", []);
});
