const { contextBridge, ipcRenderer } = require("electron");

const on = (channel) => (cb) => ipcRenderer.on(channel, (_e, data) => cb(data));

contextBridge.exposeInMainWorld("alm", {
  version: "2.1.11",
  platform: process.platform,
  onOpenTab: on("alm:open-tab"),
  onSearch: on("alm:search"),
  onShortcut: on("alm:shortcut"),
  onBlocked: on("alm:blocked"),
  onStatus: on("alm:status"),
  onDownloads: on("alm:downloads"),
  onPermission: on("alm:permission"),
  onFullscreen: on("alm:fullscreen-state"),
  downloadAction: (id, filePath, action) => ipcRenderer.send("alm:download-action", id, filePath, action),
  permissionAnswer: (id, allow) => ipcRenderer.send("alm:permission-answer", id, !!allow),
  resetPermissions: () => ipcRenderer.send("alm:permission-reset"),
  clearData: () => ipcRenderer.send("alm:clear-data"),
  clearPrivate: () => ipcRenderer.send("alm:clear-private"),
  // Mise à jour automatique
  checkUpdate: () => ipcRenderer.send("alm:update-check"),
  applyUpdate: () => ipcRenderer.send("alm:update-apply"),
  openUpdate: () => ipcRenderer.send("alm:update-open"),
  onUpdateStatus: (cb) => ipcRenderer.on("alm:update-status", (_e, data) => cb(data)),
  onBootUpdate: (cb) => ipcRenderer.on("alm:boot-update", (_e, data) => cb(data)),
  appVersion: () => ipcRenderer.invoke("alm:app-version"),
  isDev: () => ipcRenderer.invoke("alm:is-dev"),
  devRelease: (bump, notes) => ipcRenderer.send("alm:release", String(bump || "patch"), String(notes || "")),
  setAdblock: (enabled) => ipcRenderer.send("alm:adblock", !!enabled),
  adblockState: () => ipcRenderer.invoke("alm:adblock-state"),
  setSiteDisabled: (host, on) => ipcRenderer.send("alm:adblock-site", String(host || ""), !!on),
  setCustomFilters: (text) => ipcRenderer.send("alm:adblock-custom", String(text || "")),
  setListEnabled: (name, on) => ipcRenderer.send("alm:adblock-list", String(name || ""), !!on),
  updateFilters: () => ipcRenderer.send("alm:adblock-update"),
  setAdblockDebug: (on) => ipcRenderer.send("alm:adblock-debug", !!on),
  addFilterList: (name, url) => ipcRenderer.send("alm:adblock-add-list", String(name || ""), String(url || "")),
  setTheme: (light) => ipcRenderer.send("alm:theme", !!light),
  setFullscreen: (on) => ipcRenderer.send("alm:fullscreen", !!on),
  ready: () => ipcRenderer.send("alm:ready"),
  // Réglages (source de vérité : processus principal, fichier userData/settings.json)
  getSettings: () => ipcRenderer.invoke("alm:settings-get"),
  setSetting: (key, value) => ipcRenderer.invoke("alm:settings-set", String(key), value),
  resetSettings: (hard) => ipcRenderer.invoke("alm:settings-reset", !!hard),
  restart: () => ipcRenderer.send("alm:restart"),
  chooseDir: () => ipcRenderer.invoke("alm:choose-dir"),
  clearCookies: () => ipcRenderer.send("alm:clear-cookies"),
  clearCache: () => ipcRenderer.send("alm:clear-cache"),
  notifyTest: () => ipcRenderer.send("alm:notify-test"),
  metrics: () => ipcRenderer.invoke("alm:metrics"),
  setTabCount: (n) => ipcRenderer.send("alm:tab-count", Number(n) || 0),
  extensions: {
    list: () => ipcRenderer.invoke("alm:extensions-list"),
    add: () => ipcRenderer.invoke("alm:extensions-add"),
    remove: (id) => ipcRenderer.invoke("alm:extensions-remove", String(id))
  },
  // Comptes & profils (LOT 5) — fonctions précises uniquement via contextBridge
  accounts: {
    create: (username, password, displayName) => ipcRenderer.invoke("alm:account-create", String(username), String(password), displayName == null ? "" : String(displayName)),
    login: (username, password) => ipcRenderer.invoke("alm:account-login", String(username), String(password)),
    logout: () => ipcRenderer.invoke("alm:account-logout"),
    current: () => ipcRenderer.invoke("alm:account-current"),
    changePassword: (username, oldPassword, newPassword) => ipcRenderer.invoke("alm:account-change-password", String(username), String(oldPassword), String(newPassword)),
    recover: (username, recoveryCode, newPassword) => ipcRenderer.invoke("alm:account-recover", String(username), String(recoveryCode), String(newPassword)),
    delete: (username, password, confirmed) => ipcRenderer.invoke("alm:account-delete", String(username), String(password), !!confirmed),
    profile: (username) => ipcRenderer.invoke("alm:account-profile", String(username)),
    passwordStrength: (pw) => ipcRenderer.invoke("alm:password-strength", String(pw))
  }
});
