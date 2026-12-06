"use strict";
/* ALM Browser — moteur de filtrage publicitaire universel.
 *
 * Véritable moteur de filtrage (pas une simple masquage visuel) compatible avec la syntaxe
 * EasyList / EasyPrivacy + règles personnalisées, appliqué au niveau REQUÊTES RÉSEAU (Chromium/Electron).
 *
 * Supporté :
 *   - règles réseau : ||domaine^ , ||domaine/chemin , |ancre , ancre| , * , ^ , sous-chaîne
 *   - expressions régulières : /regex/
 *   - exceptions : @@...
 *   - options : $third-party,~third-party,domain=a|b|~c,script,image,stylesheet,subdocument,document,
 *               xmlhttprequest,ping,font,media,object,websocket,other,all,match-case,important,popup
 *   - listes : EasyList + EasyPrivacy + listes perso (multi-listes, activation), mise à jour auto (à appeler)
 *   - cosmétique : ##sel, domaine##sel, #@# exceptions (CSS injecté), #?# traité comme ## (sous-ensemble sûr)
 *   - domaine pubs/traqueurs réutilisé : BLOCKED_DOMAINS (blocklist.js)
 *
 * Pas de dépendance externe. Unit-testable : `node adblock-engine.js`.
 */

const TRACKER_HINT = /(^|[.-])(ad|ads|adv|advert|advertis|advertising|adservice|adserver|adnxs|adnexus|analytics|track|tracker|tracking|telemetry|metric|stats|pixel|beacon|tag|tags|dmp|retarget|remarket|profiling|scorecard|quant|criteo|taboola|outbrain|popads|popcash|propeller|onclick|bid|bidder|bidswitch|pubmatic|rubicon|openx|appnexus|doubleclick|googlesyndication|googleadservices|googletag|moatads|2mdn|amazon-adsystem|adform|smartadserver|zedo|adroll|hotjar|mouseflow|fullstory|heap|segment|mixpanel|amplitude|clarity|nr-data|newrelic)([.-]|$)/i;

// Types de ressources (Electron -> nomenclature adblock).
const TYPE_MAP = {
  mainFrame: "document", subFrame: "subdocument", subdocument: "subdocument",
  stylesheet: "stylesheet", script: "script", image: "image", font: "font", object: "object",
  xhr: "xmlhttprequest", XMLHttpRequest: "xmlhttprequest", xmlhttprequest: "xmlhttprequest",
  ping: "ping", beacon: "ping", media: "media", webSocket: "websocket", websocket: "websocket",
  cspReport: "other", other: "other", popup: "popup", document: "document"
};
const KNOWN_TYPES = new Set(["document","subdocument","stylesheet","script","image","font","object","xmlhttprequest","ping","media","websocket","other","popup","all"]);

function escapeRe(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); }

function hostOf(u) {
  try { return new URL(u).hostname.toLowerCase(); } catch { return ""; }
}

// eTLD+1 approximatif (sous-ensemble de publicsuffix courants) pour la détection tiers.
const SECOND_LEVEL = new Set([
  "co.uk","org.uk","gov.uk","ac.uk","me.uk","ltd.uk","plc.uk",
  "com.au","net.au","org.au","edu.au","gov.au","com.br","com.mx","com.ar","com.co",
  "co.jp","or.jp","ne.jp","ac.jp","go.jp","co.kr","or.kr","com.cn","net.cn","org.cn","gov.cn",
  "com.tw","org.tw","com.hk","org.hk","com.sg","com.my","com.ph","com.vn","com.tr","com.ru",
  "co.in","net.in","org.in","co.nz","org.nz","co.za","org.za","com.es","com.pt","com.it","com.fr","com.de"
]);
function registrable(host) {
  host = (host || "").toLowerCase().replace(/^www\./, "").replace(/\.$/, "");
  if (!host) return "";
  const ip = /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(":");
  if (ip) return host;
  const parts = host.split(".");
  if (parts.length <= 2) return host;
  const last2 = parts.slice(-2).join(".");
  if (SECOND_LEVEL.has(last2)) return parts.slice(-3).join(".");
  return last2;
}
function isThirdParty(reqHost, srcHost) {
  const a = registrable(reqHost), b = registrable(srcHost);
  if (!a || !b) return true; // source inconnue -> considéré tiers (plus sûr pour l'adblock)
  return a !== b;
}

/* ---------- Compilation d'une règle réseau ---------- */

function parseOptions(raw) {
  const opts = { thirdParty: null, types: null, notTypes: null, domains: null, notDomains: null, matchCase: false, important: false, popup: false };
  if (!raw) return opts;
  for (let piece of raw.split(",")) {
    piece = piece.trim();
    if (!piece) continue;
    let neg = false;
    if (piece.startsWith("~")) { neg = true; piece = piece.slice(1); }
    const eq = piece.indexOf("=");
    const key = (eq >= 0 ? piece.slice(0, eq) : piece).toLowerCase();
    const val = eq >= 0 ? piece.slice(eq + 1) : "";
    if (key === "third-party") opts.thirdParty = !neg;
    else if (key === "first-party") opts.thirdParty = neg; // ~first-party == third-party
    else if (key === "match-case") opts.matchCase = !neg;
    else if (key === "important") opts.important = true;
    else if (key === "popup") opts.popup = !neg;
    else if (key === "domain" || key === "from") {
      const list = val.split("|").map((d) => d.trim().toLowerCase()).filter(Boolean);
      const inc = [], exc = [];
      for (let d of list) { if (d.startsWith("~")) exc.push(d.slice(1)); else inc.push(d); }
      opts.domains = inc.length ? inc : null;
      opts.notDomains = exc.length ? exc : null;
    } else if (KNOWN_TYPES.has(key)) {
      // types de ressource ; alias
      const t = key === "subdocument" ? "subdocument" : key === "sub_frame" ? "subdocument" : key;
      if (neg) { (opts.notTypes ||= new Set()).add(t); }
      else { (opts.types ||= new Set()).add(t); }
    }
    // options inconnues ignorées proprement (ne cassent rien)
  }
  return opts;
}

function patternToRegex(pattern, matchCase) {
  let p = pattern;
  let domainAnchor = false, anchorStart = false, anchorEnd = false;
  if (p.startsWith("||")) { domainAnchor = true; p = p.slice(2); }
  else if (p.startsWith("|")) { anchorStart = true; p = p.slice(1); }
  if (p.endsWith("|")) { anchorEnd = true; p = p.slice(0, -1); }

  // expression régulière explicite /regex/
  if (!domainAnchor && !anchorStart && p.startsWith("/") && p.endsWith("/") && p.length > 1) {
    try { return new RegExp(p.slice(1, -1), matchCase ? "" : "i"); } catch { return null; }
  }

  let re = "";
  for (const ch of p) {
    if (ch === "*") re += ".*";
    else if (ch === "^") re += "(?:[^A-Za-z0-9_.%\\-]|$)"; // séparateur adblock
    else re += escapeRe(ch);
  }
  let prefix;
  if (domainAnchor) prefix = "^(?:https?:\\/\\/)?(?:[^/]*\\.)?"; // début de domaine (sous-domaines inclus)
  else if (anchorStart) prefix = "^";
  else prefix = "";
  try { return new RegExp(prefix + re + (anchorEnd ? "$" : ""), matchCase ? "" : "i"); } catch { return null; }
}

function parseFilterLine(rawLine, source) {
  let line = rawLine.trim();
  if (!line) return null;
  // en-têtes / commentaires
  if (line.startsWith("!") || line.startsWith("[")) return null;
  if (line.startsWith("%")) return null; // lignes d'exclusion de listes ABP

  // cosmétique (traité séparément, retourne aussi un objet 'cosmetic' informatif)
  const cos = parseCosmetic(line, source);
  if (cos) return cos;

  let exception = false;
  if (line.startsWith("@@")) { exception = true; line = line.slice(2); }

  let pattern = line, optionsRaw = "";
  // séparateur d'options $ (attention aux $ dans regex)
  const dollar = findOptionsSeparator(line);
  if (dollar >= 0) { pattern = line.slice(0, dollar); optionsRaw = line.slice(dollar + 1); }
  if (!pattern) return null;
  const options = parseOptions(optionsRaw);
  const regex = patternToRegex(pattern, options.matchCase);
  if (!regex) return null;
  return { kind: "network", exception, pattern, regex, options, source };
}

function findOptionsSeparator(line) {
  // $ qui délimite les options : pas à l'intérieur d'une regex /.../ ni d'une URL contenant $ significatif
  let inRegex = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === "\\" && inRegex) { i++; continue; }
    if (c === "/") inRegex = !inRegex; // approx
    if (c === "$" && !inRegex) return i;
  }
  return -1;
}

function parseCosmetic(line, source) {
  // domaines##sel , domaines#@#sel , domaines#?#sel
  let idx = line.indexOf("#@#"); let exception = true;
  if (idx < 0) { idx = line.indexOf("##"); exception = false; }
  if (idx < 0) { idx = line.indexOf("#?#"); exception = false; }
  if (idx < 0) return null;
  const domainPart = line.slice(0, idx).trim();
  const sepLen = line[idx + 1] === "@" ? 3 : 2;
  const selector = line.slice(idx + sepLen).trim();
  if (!selector) return null;
  const domains = domainPart ? domainPart.split(",").map((d) => d.trim().toLowerCase()).filter(Boolean) : [];
  return { kind: "cosmetic", exception, domains, selector, source };
}

/* ---------- Moteur ---------- */

class AdBlockEngine {
  constructor() {
    this.networkRules = [];   // règles réseau actives
    this.cosmeticRules = [];  // règles cosmétiques actives
    this.lists = new Map();   // name -> { name, url, enabled, rules:[], builtin }
    this.customFilters = "";  // règles personnalisées (texte)
    this.disabledSites = new Set(); // hôtes désactivés
    this.domainSet = new Set();      // domaines bloqués (blocklist + EasyList ||domaine^) optimisés
    this.enabled = true;
    this.blockPopups = true;
    this.version = 1;
  }

  /* Réutilise la liste de domaines existante (blocklist.js). */
  loadDomains(iterable, name = "alm-blocklist") {
    const rules = [];
    for (const d of iterable || []) {
      const domain = String(d).trim().toLowerCase().replace(/^\./, "");
      if (!domain) continue;
      this.domainSet.add(domain);
      rules.push({ kind: "network", exception: false, pattern: "||" + domain + "^", regex: patternToRegex("||" + domain + "^", false), options: {}, source: name });
    }
    this.lists.set(name, { name, url: "", enabled: true, rules, builtin: true });
    this._rebuild();
    return rules.length;
  }

  /* Charge une liste de filtres reconnue (EasyList / EasyPrivacy / custom) à partir de texte. */
  loadFilters(text, name = "list", url = "", enabled = true) {
    const rules = [];
    for (const line of String(text).split(/\r?\n/)) {
      const r = parseFilterLine(line, name);
      if (r) rules.push(r);
    }
    this.lists.set(name, { name, url, enabled, rules });
    this._rebuild();
    return rules.length;
  }

  setListEnabled(name, on) { const l = this.lists.get(name); if (l) { l.enabled = !!on; this._rebuild(); } }
  removeList(name) { this.lists.delete(name); this._rebuild(); }
  listLists() { return [...this.lists.values()].map((l) => ({ name: l.name, url: l.url, enabled: l.enabled, count: l.rules.length, builtin: !!l.builtin })); }

  setCustomFilters(text) { this.customFilters = String(text || ""); this.loadFilters(this.customFilters, "alm-custom", "", true); }
  getCustomFilters() { return this.customFilters; }

  /* Désactivation par site. */
  setSiteDisabled(host, on) { host = (host || "").toLowerCase(); if (on) this.disabledSites.add(host); else this.disabledSites.delete(host); }
  isSiteDisabled(host) { host = (host || "").toLowerCase(); for (const d of this.disabledSites) { if (host === d || host.endsWith("." + d)) return true; } return false; }
  loadDisabledSites(arr) { this.disabledSites = new Set((arr || []).map((s) => String(s).toLowerCase())); }
  listDisabledSites() { return [...this.disabledSites]; }

  _rebuild() {
    this.networkRules = []; this.cosmeticRules = []; this.domainSet = new Set(this.domainSet);
    // reconstruit domainSet à partir des listes + conserve les domaines poussés manuellement
    for (const list of this.lists.values()) {
      if (!list.enabled) continue;
      for (const r of list.rules) {
        if (r.kind === "cosmetic") this.cosmeticRules.push(r);
        else { this.networkRules.push(r); }
      }
    }
    // re-extraire domaines ||domaine^ simples
    for (const list of this.lists.values()) {
      if (!list.enabled) continue;
      for (const r of list.rules) {
        if (r.kind !== "network" || r.exception) continue;
        const m = /^\|\|([a-z0-9_.-]+)\^?$/i.exec(r.pattern);
        if (m && !r.options?.domains && !r.options?.notDomains && !r.options?.types && !r.options?.notTypes && !r.options?.thirdParty && !r.options?.popup) {
          this.domainSet.add(m[1].toLowerCase());
        }
      }
    }
  }

  /* Sérialisation (cache disque engine.bin). Regex recompilées au chargement. */
  serialize() {
    const rules = (r) => r.map((x) => ({ kind: x.kind, exception: x.exception, pattern: x.pattern, options: x.options, source: x.source, domains: x.domains, selector: x.selector }));
    return JSON.stringify({
      version: this.version,
      networkRules: rules(this.networkRules.filter((r) => r.kind !== "cosmetic")),
      cosmeticRules: this.cosmeticRules,
      domainSet: [...this.domainSet],
      disabledSites: [...this.disabledSites],
      customFilters: this.customFilters
    });
  }
  deserialize(json) {
    try {
      const d = typeof json === "string" ? JSON.parse(json) : json;
      this.networkRules = (d.networkRules || []).map((x) => ({ ...x, regex: patternToRegex(x.pattern || "", !!(x.options && x.options.matchCase)) })).filter((x) => x.regex);
      this.cosmeticRules = d.cosmeticRules || [];
      this.domainSet = new Set(d.domainSet || []);
      this.disabledSites = new Set(d.disabledSites || []);
      this.customFilters = d.customFilters || "";
      return true;
    } catch { return false; }
  }

  /* Vérifie si une requête doit être bloquée. */
  isBlocked(url, ctx = {}) {
    if (!this.enabled) return { blocked: false, reason: "off" };
    let u; try { u = new URL(url); } catch { return { blocked: false }; }
    const scheme = u.protocol;
    if (scheme !== "http:" && scheme !== "https:" && scheme !== "ws:" && scheme !== "wss:") return { blocked: false };
    const reqHost = u.hostname.toLowerCase();
    const srcHost = hostOf(ctx.sourceUrl || ctx.referrer || "");
    const pageHost = (ctx.pageUrl ? hostOf(ctx.pageUrl) : srcHost) || srcHost;
    const checkHost = pageHost || srcHost;
    if (checkHost && this.isSiteDisabled(checkHost)) return { blocked: false, reason: "site-disabled" };

    const type = TYPE_MAP[ctx.type] || TYPE_MAP[ctx.resourceType] || "other";
    const thirdParty = ctx.thirdParty != null ? !!ctx.thirdParty : isThirdParty(reqHost, srcHost || pageHost);

    // popup ?
    if ((type === "popup" || ctx.popup) && this.blockPopups) {
      // un popup vers une page de site normal n'est pas forcément pub ; on bloque si domaine pub/troisième règle matche
      if (this._hostBlocked(reqHost) || this._matches(url, { type: "popup", thirdParty, pageHost, srcHost, exceptionCheck: true }).blocked) {
        return { blocked: true, kind: this._trackerKind(reqHost), reason: "popup" };
      }
    }

    const reqType = type;

    // règles EasyList + domaines + exceptions @@ (l'exception prime ; $important prime sur l'exception)
    const r = this._matches(u.toString(), { type: reqType, thirdParty, pageHost, srcHost });
    if (r.blocked) return { blocked: true, kind: r.kind || this._trackerKind(reqHost), reason: r.reason || "filter" };
    return { blocked: false, reason: r.reason || "ok" };
  }

  _hostBlocked(host) {
    for (let h = host; h; h = h.includes(".") ? h.slice(h.indexOf(".") + 1) : "") {
      if (this.domainSet.has(h)) return true;
      if (!h.includes(".")) break;
    }
    return false;
  }

  _trackerKind(host) {
    return TRACKER_HINT.test(host) ? "tracker" : "ad";
  }

  _matches(url, { type, thirdParty, pageHost, srcHost }) {
    let blocked = false, kind = null, reason = null;
    let exception = false; let importantBlock = false;
    const hostsToCheck = [pageHost, srcHost].filter(Boolean);

    // règles normales puis exceptions ; @@ prime ; $important prime sur @@.
    for (const r of this.networkRules) {
      // ne pas bloquer la navigation principale sauf règle explicite $document / $all
      if (type === "document") {
        const o = r.options || {};
        if (!(o.types && (o.types.has("document") || o.types.has("all")))) continue;
      }
      if (!this._ruleApplies(r, url, type, thirdParty, hostsToCheck)) continue;
      if (r.exception) { exception = true; }
      else { blocked = true; kind = this._trackerKind(hostOf(url)); reason = "filter"; if (r.options.important) importantBlock = true; }
    }
    if (importantBlock) return { blocked: true, kind, reason: "important" };
    if (exception) return { blocked: false, reason: "exception" };
    return blocked ? { blocked: true, kind, reason } : { blocked: false };
  }

  _ruleApplies(r, url, type, thirdParty, hostsToCheck) {
    const o = r.options || {};
    // type
    if (o.types && o.types.size) {
      const ok = o.types.has(type) || o.types.has("all") || (o.types.has("subdocument") && type === "subdocument");
      if (!ok) return false;
    }
    if (o.notTypes && o.notTypes.size && (o.notTypes.has(type) || o.notTypes.has("all"))) return false;
    // tiers
    if (o.thirdParty != null && o.thirdParty !== thirdParty) return false;
    // domaines de page
    if (o.domains && o.domains.length) {
      const ok = hostsToCheck.some((h) => o.domains.some((d) => h === d || h.endsWith("." + d)));
      if (!ok) return false;
    }
    if (o.notDomains && o.notDomains.length) {
      const bad = hostsToCheck.some((h) => o.notDomains.some((d) => h === d || h.endsWith("." + d)));
      if (bad) return false;
    }
    // popup
    if (o.popup && type !== "popup") return false;
    // motif
    return r.regex.test(url);
  }

  /* CSS cosmétique à injecter pour un hôte. */
  cosmeticFor(host) {
    host = (host || "").toLowerCase();
    if (!this.enabled || this.isSiteDisabled(host)) return { hide: [], exceptions: [] };
    const hide = [], exceptions = [];
    for (const r of this.cosmeticRules) {
      if (r.domains && r.domains.length) {
        const match = r.domains.some((d) => {
          if (d.startsWith("~")) return false;
          return host === d || host.endsWith("." + d);
        });
        const excluded = r.domains.some((d) => d.startsWith("~") && (host === d.slice(1) || host.endsWith("." + d.slice(1))));
        if (!match || excluded) continue;
      }
      (r.exception ? exceptions : hide).push(r.selector);
    }
    return { hide, exceptions };
  }

  cosmeticCss(host, extra = []) {
    const { hide, exceptions } = this.cosmeticFor(host);
    const exc = new Set(exceptions);
    const sels = [...extra, ...hide].filter((s) => !exc.has(s));
    return sels.length ? sels.join(",") + "{display:none!important}" : "";
  }
}

/* ---------- CSS cosmétique intégrée (minimale, sûre) ---------- */
const BUILTIN_COSMETIC = [
  "ins.adsbygoogle","ins[data-ad-client]","iframe[src*='doubleclick.net']","iframe[src*='googlesyndication.com']",
  "iframe[src*='googleads']","div[id^='google_ads_iframe']","div[id^='div-gpt-ad']",".adsbygoogle","a[href*='doubleclick.net']",
  ".ad-banner",".advertisement",".ads",".ad-container",".ad-wrapper",".ad-slot",".sponsored","[data-ad]","[data-ad-slot]",
  "[data-ad-client]","[id^='ad-']","[id$='-ad']","[class*='advert']","iframe[src*='ads']",".popup-ad",".overlay-ad"
];

/* ---------- Compatibilité YouTube (vrai blocage in-page, non destructeur) ---------- */
// CSS pour masquer les emplacements pub sans toucher au lecteur.
const YOUTUBE_AD_CSS = `
  ytd-display-ad-renderer, ytd-ad-slot-renderer, ytd-promoted-sparkles-web-renderer,
  ytd-promoted-video-renderer, ytd-in-feed-ad-layout-renderer, ytd-banner-promo-renderer,
  ytd-companion-slot-renderer, ytd-action-companion-ad-renderer, ytd-player-legacy-desktop-watch-ads-renderer,
  #player-ads, #masthead-ad, .ytp-ad-module, .ytp-ad-overlay-container, .ytp-ad-text-overlay,
  .ytd-ad-slot-renderer, .ytd-promoted-sparkles-web-renderer, .video-ads, .ad-showing .ytp-ad-overlay-slot,
  ytd-engagement-panel-section-list-renderer[target-id="engagement-panel-ads"] { display:none!important; }
  .ytp-ad-skip-button, .ytp-ad-skip-button-modern { display:block!important; opacity:1!important; }
`.trim();

// Script in-page : saute/neutralise les pubs vidéo sans casser le lecteur ni la vidéo normale.
// Idempotent, défensif, compatible mises à jour YouTube (pas de sélecteurs fragiles pour la logique, juste masquage + skip).
const YOUTUBE_AD_JS = `(() => {
  if (window.__almYtAdblock) return; window.__almYtAdblock = true;
  const SKIP = ".ytp-ad-skip-button,.ytp-ad-skip-button-modern,.ytp-ad-skip-button-container button,.ytp-skip-ad-button";
  const AD = ".ad-showing,.ad-interrupting,.ytp-ad-player-overlay,.ytp-ad-module,.ytp-ad-overlay-container,.video-ads";
  const clickSkip = () => { try { document.querySelectorAll(SKIP).forEach((b)=>b.click()); } catch {} };
  const neutralize = () => {
    try {
      const v = document.querySelector("video.html5-main-video, video");
      const player = document.querySelector(".html5-video-player, #movie_player");
      const adShowing = player && (player.classList.contains("ad-showing") || player.classList.contains("ad-interrupting") || document.querySelector(AD));
      if (adShowing && v) {
        // avancer la pub à la fin si possible, sans toucher à la vidéo normale (seulement quand une pub est détectée)
        if (isFinite(v.duration) && v.duration > 0 && v.currentTime < v.duration - 0.3) { try { v.currentTime = v.duration; } catch {} }
        try { v.muted = v.muted; } catch {}
      }
      clickSkip();
    } catch {}
  };
  const tick = () => neutralize();
  tick();
  const mo = new MutationObserver(() => { clickSkip(); });
  mo.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ["class"] });
  document.addEventListener("yt-navigate-finish", tick);
  document.addEventListener("yt-page-data-updated", tick);
  setInterval(tick, 800);
})();`.trim();

/* ---------- Tests unitaires : `node adblock-engine.js` ---------- */
function selfTest() {
  const assert = require("node:assert");
  const eng = new AdBlockEngine();
  eng.loadDomains(["doubleclick.net", "googlesyndication.com", "hotjar.com"]);
  eng.loadFilters([
    "||ads.example.com^",
    "||tracker.example.com^$third-party",
    "/banner-\\d+\\.gif/",
    "example.com##.ad-banner",
    "@@||ads.example.com/allowed^",
    "||evil.com^$script,domain=foo.com",
    "||metric.com^$important"
  ].join("\n"), "EasyList-test");

  // domaine bloqué + sous-domaine
  assert.strictEqual(eng.isBlocked("https://stats.doubleclick.net/x", { type: "script", sourceUrl: "https://site.com" }).blocked, true);
  assert.strictEqual(eng.isBlocked("https://a.b.doubleclick.net/x", { type: "image", sourceUrl: "https://site.com" }).blocked, true);
  // pas de blocage document principal
  assert.strictEqual(eng.isBlocked("https://doubleclick.net/page", { type: "mainFrame", sourceUrl: "" }).blocked, false);
  // EasyList ||domaine^
  assert.strictEqual(eng.isBlocked("https://ads.example.com/x", { type: "script", sourceUrl: "https://site.com" }).blocked, true);
  // exception @@ prime
  assert.strictEqual(eng.isBlocked("https://ads.example.com/allowed", { type: "script", sourceUrl: "https://site.com" }).blocked, false);
  // third-party
  assert.strictEqual(eng.isBlocked("https://tracker.example.com/x", { type: "image", sourceUrl: "https://site.com" }).blocked, true);
  assert.strictEqual(eng.isBlocked("https://tracker.example.com/x", { type: "image", sourceUrl: "https://tracker.example.com" }).blocked, false);
  // type script + domain=
  assert.strictEqual(eng.isBlocked("https://evil.com/x", { type: "script", sourceUrl: "https://foo.com/a" }).blocked, true);
  assert.strictEqual(eng.isBlocked("https://evil.com/x", { type: "script", sourceUrl: "https://bar.com/a" }).blocked, false);
  assert.strictEqual(eng.isBlocked("https://evil.com/x", { type: "image", sourceUrl: "https://foo.com/a" }).blocked, false);
  // regex
  assert.strictEqual(eng.isBlocked("https://x.com/banner-123.gif", { type: "image", sourceUrl: "https://x.com" }).blocked, true);
  // important
  assert.strictEqual(eng.isBlocked("https://metric.com/x", { type: "script", sourceUrl: "https://metric.com" }).blocked, true);
  // cosmétique
  const cos = eng.cosmeticFor("example.com");
  assert.ok(cos.hide.includes(".ad-banner"));
  // désactivation par site
  eng.setSiteDisabled("example.com", true);
  assert.strictEqual(eng.isBlocked("https://ads.example.com/x", { type: "script", sourceUrl: "https://example.com" }).blocked, false);
  eng.setSiteDisabled("example.com", false);
  // cosmétique intégrée + CSS
  const css = eng.cosmeticCss("example.com", BUILTIN_COSMETIC);
  assert.ok(css.includes("ins.adsbygoogle"));
  assert.ok(css.endsWith("{display:none!important}"));
  // YouTube constantes présentes
  assert.ok(YOUTUBE_AD_CSS.includes("ytp-ad"));
  assert.ok(YOUTUBE_AD_JS.includes("__almYtAdblock"));
  console.log("adblock-engine: tous les tests passent ✓");
}

if (require.main === module) selfTest();

module.exports = {
  AdBlockEngine, BUILTIN_COSMETIC, YOUTUBE_AD_CSS, YOUTUBE_AD_JS,
  parseFilterLine, patternToRegex, registrable, isThirdParty, hostOf, TYPE_MAP
};
