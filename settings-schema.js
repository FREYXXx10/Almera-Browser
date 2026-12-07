/* Schéma unique des réglages (partagé processus principal <-> interface).
   Node : require("./settings-schema") ; navigateur : window.ALM_SETTINGS.
   Toute valeur par défaut est pensée pour : vitesse, sécurité, confidentialité, stabilité. */
(function (root, factory) {
  const data = factory();
  if (typeof module === "object" && module.exports) module.exports = data;
  else root.ALM_SETTINGS = data;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const DEFAULTS = {
    // général
    startup: "restore",              // restore | home
    defaultZoom: 100,                // 80..150 (%)
    openLinksBackground: true,       // lien ouvert depuis une page -> nouvel onglet en arrière-plan
    confirmClose: true,              // demander avant de fermer plusieurs onglets
    smoothScroll: true,              // redémarrage requis
    // apparence
    theme: "system",                 // system | dark | light
    animations: true,
    compact: false,
    // page d'accueil
    homepage: "",                    // vide = accueil interne alm://home
    showChips: true,
    showContinue: true,
    showStats: true,
    // moteur de recherche
    engine: "google",
    providerDefault: "google",       // google | own
    openSearchNewTab: false,
    // confidentialité
    stripTracking: true,             // supprime utm_*, fbclid, gclid…
    dnt: true,                       // en-tête DNT: 1
    referrer: "strict-origin-when-cross-origin",
    clearOnExit: false,              // effacer l'historique local à la fermeture
    // sécurité
    httpsOnly: true,
    blockDangerous: true,            // avertir avant .exe / .bat / .ps1…
    warnHttp: false,
    allowPopups: true,               // les liens target=_blank s'ouvrent en onglet (désactiver = bloquer window.open)
    // protection contre le pistage
    blockAds: true,
    blockTrackers: true,
    youtubeAds: true,
    thirdPartyRequests: false,       // mode strict : bloque les requêtes tierces
    // cookies et autorisations
    thirdPartyCookies: false,
    clearCookiesOnExit: false,
    // téléchargements
    downloadDir: "",                 // vide = dossier Téléchargements
    askSave: false,
    openWhenDone: false,
    notifyDownload: true,
    // notifications
    allowNotifications: true,
    // performances
    sleepMinutes: 5,                 // 0 = jamais
    backgroundThrottling: true,
    preconnect: true,
    hardwareAcceleration: true,      // redémarrage requis
    httpCache: true,                 // redémarrage requis
    // extensions
    extensionsEnabled: true,
    // langues
    spellcheck: true,
    languages: ["fr", "en-US"],
    acceptLanguage: "fr-FR,fr;q=0.9,en;q=0.8",
    // accessibilité
    reduceMotion: false,
    highContrast: false,
    focusRing: true,
    // avancé
    proxyMode: "system",             // system | direct | manual
    proxyRules: "",
    userAgent: "",
    devTools: false
  };

  const RESTART_KEYS = ["smoothScroll", "hardwareAcceleration", "httpCache"];

  const SECTIONS = [
    {
      id: "general", label: "général", desc: "démarrage, liens, fermeture",
      items: [
        { key: "startup", type: "select", label: "au démarrage", hint: "retrouver la session précédente ou ouvrir l'accueil", options: [["retrouver mes onglets", "restore"], ["page d'accueil", "home"]] },
        { key: "defaultZoom", type: "slider", label: "zoom par défaut", hint: "appliqué aux sites sans réglage propre", min: 80, max: 150, step: 10, unit: " %" },
        { key: "openLinksBackground", type: "toggle", label: "ouvrir les liens en arrière-plan", hint: "l'onglet s'ouvre sans voler le focus" },
        { key: "confirmClose", type: "toggle", label: "confirmer la fermeture", hint: "demande confirmation s'il reste plusieurs onglets" },
        { key: "smoothScroll", type: "toggle", label: "défilement fluide", hint: "redémarrage requis", restart: true }
      ]
    },
    {
      id: "appearance", label: "apparence", desc: "thème, animations, densité",
      items: [
        { key: "theme", type: "select", label: "thème", options: [["système", "system"], ["sombre", "dark"], ["clair", "light"]] },
        { key: "animations", type: "toggle", label: "animations", hint: "transitions des onglets et des panneaux" },
        { key: "compact", type: "toggle", label: "mode compact", hint: "onglets et barres plus serrés" }
      ]
    },
    {
      id: "home", label: "page d'accueil", desc: "accueil, raccourcis, reprise",
      items: [
        { key: "homepage", type: "text", label: "page d'accueil", hint: "vide = accueil interne ; exemple : https://exemple.com", placeholder: "alm://home" },
        { key: "showChips", type: "toggle", label: "afficher les raccourcis", hint: "Google, YouTube, Wikipédia, favoris" },
        { key: "showContinue", type: "toggle", label: "afficher « continuer avec ces onglets »" },
        { key: "showStats", type: "toggle", label: "afficher les compteurs", hint: "pubs et traqueurs bloqués" }
      ]
    },
    {
      id: "search", label: "moteur de recherche", desc: "moteur, fournisseur, ouverture",
      items: [
        { key: "engine", type: "engine", label: "moteur utilisé", hint: "liste des moteurs installés" },
        { key: "providerDefault", type: "select", label: "fournisseur par défaut", options: [["Google", "google"], ["Mon moteur", "own"]] },
        { key: "openSearchNewTab", type: "toggle", label: "ouvrir les recherches dans un nouvel onglet" }
      ]
    },
    {
      id: "privacy", label: "confidentialité", desc: "pistage, en-têtes, sortie",
      items: [
        { key: "stripTracking", type: "toggle", label: "nettoyer les liens de pistage", hint: "utm_*, fbclid, gclid… retirés des adresses" },
        { key: "dnt", type: "toggle", label: "envoyer « Do Not Track »", hint: "en-tête DNT: 1 vers les sites" },
        { key: "referrer", type: "select", label: "référent envoyé", options: [["strict-origin-when-cross-origin", "strict-origin-when-cross-origin"], ["origine seulement", "origin"], ["aucun", "no-referrer"]] },
        { key: "clearOnExit", type: "toggle", label: "effacer l'historique à la fermeture", hint: "les favoris et les réglages sont conservés" }
      ]
    },
    {
      id: "security", label: "sécurité", desc: "https, fichiers, fenêtres",
      items: [
        { key: "httpsOnly", type: "toggle", label: "HTTPS uniquement", hint: "bascule automatique, repli si le site ne le supporte pas" },
        { key: "blockDangerous", type: "toggle", label: "avertir avant les fichiers dangereux", hint: ".exe, .msi, .bat, .ps1, .scr…" },
        { key: "warnHttp", type: "toggle", label: "signaler les pages non sécurisées", hint: "message quand une page s'ouvre en http" },
        { key: "allowPopups", type: "toggle", label: "autoriser les fenêtres pop-up", hint: "désactivé : window.open est bloqué" }
      ]
    },
    {
      id: "tracking", label: "protection contre le pistage", desc: "publicités, traqueurs, tiers",
      items: [
        { key: "blockAds", type: "toggle", label: "bloquer les publicités", hint: "filtrage réseau + cosmétique" },
        { key: "blockTrackers", type: "toggle", label: "bloquer les traqueurs", hint: "analytics, pixels, balises de mesure" },
        { key: "youtubeAds", type: "toggle", label: "publicités YouTube", hint: "règles dédiées, sans casser le lecteur" },
        { key: "thirdPartyRequests", type: "toggle", label: "bloquer les requêtes tierces", hint: "strict : peut gêner certains sites et connexions" }
      ]
    },
    {
      id: "cookies", label: "cookies et autorisations", desc: "cookies, sites, réinitialisation",
      items: [
        { key: "thirdPartyCookies", type: "toggle", label: "accepter les cookies tiers", hint: "désactivé : les cookies tiers ne sont jamais envoyés" },
        { key: "clearCookiesOnExit", type: "toggle", label: "effacer les cookies à la fermeture", hint: "tu devras te reconnecter aux sites" },
        { type: "action", action: "clearCookies", label: "effacer les cookies maintenant", hint: "sans toucher aux favoris ni aux réglages" },
        { type: "action", action: "resetPermissions", label: "réinitialiser les autorisations des sites", hint: "caméra, micro, position, notifications, presse-papiers" }
      ]
    },
    {
      id: "downloads", label: "téléchargements", desc: "dossier, confirmation, fin",
      items: [
        { key: "downloadDir", type: "path", label: "dossier de téléchargement", hint: "vide = dossier Téléchargements de Windows" },
        { key: "askSave", type: "toggle", label: "demander où enregistrer", hint: "une boîte de dialogue à chaque fichier" },
        { key: "openWhenDone", type: "toggle", label: "ouvrir le fichier à la fin", hint: "uniquement pour les types sûrs" },
        { key: "notifyDownload", type: "toggle", label: "notifier la fin d'un téléchargement", hint: "barre de statut + clignotement de la fenêtre" }
      ]
    },
    {
      id: "notifications", label: "notifications", desc: "sites, test",
      items: [
        { key: "allowNotifications", type: "toggle", label: "autoriser les notifications des sites", hint: "désactivé : refus automatique, sans dialogue" },
        { type: "action", action: "testNotification", label: "envoyer une notification de test" }
      ]
    },
    {
      id: "performance", label: "performances", desc: "veille, cache, matériel",
      items: [
        { key: "sleepMinutes", type: "select", label: "mise en veille des onglets inactifs", hint: "libère la mémoire, recharge au clic", options: [["5 min", 5], ["10 min", 10], ["30 min", 30], ["jamais", 0]] },
        { key: "backgroundThrottling", type: "toggle", label: "ralentir les onglets en arrière-plan", hint: "moins de CPU et de batterie" },
        { key: "preconnect", type: "toggle", label: "préconnexion aux sites fréquents", hint: "DNS/TLS anticipés au démarrage" },
        { key: "hardwareAcceleration", type: "toggle", label: "accélération matérielle", hint: "vidéo et rendu plus rapides (redémarrage)", restart: true },
        { key: "httpCache", type: "toggle", label: "cache HTTP", hint: "pages plus rapides (redémarrage)", restart: true }
      ]
    },
    {
      id: "memory", label: "mémoire et processeur", desc: "mesures réelles",
      items: [
        { type: "metrics", label: "utilisation en direct", hint: "rafraîchi toutes les 2 secondes tant que cet onglet est ouvert" },
        { type: "action", action: "sleepTabs", label: "mettre les onglets inactifs en veille maintenant" },
        { type: "action", action: "clearCache", label: "vider le cache" }
      ]
    },
    {
      id: "extensions", label: "extensions", desc: "modules externes",
      items: [
        { key: "extensionsEnabled", type: "toggle", label: "activer les extensions", hint: "chargement local uniquement (dossier non compressé)" },
        { type: "extensions", label: "extensions installées" },
        { type: "action", action: "addExtension", label: "charger une extension (dossier)" }
      ]
    },
    {
      id: "languages", label: "langues", desc: "correcteur, en-têtes",
      items: [
        { key: "spellcheck", type: "toggle", label: "correcteur orthographique", hint: "souligne les fautes dans les champs de texte" },
        { key: "languages", type: "langs", label: "langues du correcteur", options: [["français", ["fr"]], ["français + anglais", ["fr", "en-US"]], ["anglais", ["en-US"]]] },
        { key: "acceptLanguage", type: "select", label: "langue demandée aux sites", options: [["français", "fr-FR,fr;q=0.9,en;q=0.8"], ["anglais", "en-US,en;q=0.9,fr;q=0.8"], ["français + anglais", "fr-FR,fr;q=0.9,en-US;q=0.8,en;q=0.7"]] }
      ]
    },
    {
      id: "accessibility", label: "accessibilité", desc: "mouvement, contraste, focus",
      items: [
        { key: "reduceMotion", type: "toggle", label: "réduire les animations", hint: "mouvements minimaux" },
        { key: "highContrast", type: "toggle", label: "contraste renforcé", hint: "bordures et textes secondaires plus lisibles" },
        { key: "focusRing", type: "toggle", label: "contour de focus visible", hint: "navigation clavier claire" }
      ]
    },
    {
      id: "advanced", label: "paramètres avancés", desc: "réseau, agent, outils",
      items: [
        { key: "proxyMode", type: "select", label: "proxy", options: [["système", "system"], ["direct (sans proxy)", "direct"], ["manuel", "manual"]] },
        { key: "proxyRules", type: "text", label: "règles du proxy", hint: "exemple : http=127.0.0.1:8080 ; https=127.0.0.1:8080", placeholder: "http=127.0.0.1:8080", when: "proxyMode=manual" },
        { key: "userAgent", type: "text", label: "user-agent", hint: "vide = identité Chrome automatique (recommandé)", placeholder: "par défaut" },
        { key: "devTools", type: "toggle", label: "outils de développement", hint: "F12 / Ctrl+Maj+I / Inspecter" },
        { type: "action", action: "restart", label: "redémarrer le navigateur", hint: "applique les réglages marqués « redémarrage »" }
      ]
    },
    {
      id: "reset", label: "réinitialisation", desc: "retour aux valeurs sûres",
      items: [
        { type: "action", action: "resetSettings", label: "réinitialiser les réglages", hint: "données, favoris et historique conservés" },
        { type: "action", action: "resetAll", label: "tout réinitialiser", hint: "réglages + cookies + cache + autorisations (favoris et historique conservés)" }
      ]
    }
  ];

  return { DEFAULTS, RESTART_KEYS, SECTIONS };
});
