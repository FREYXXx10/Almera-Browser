const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("almUpdate", {
  onUpdate: (cb) => ipcRenderer.on("alm:update", (_e, data) => cb(data)),
  onStatus: (cb) => ipcRenderer.on("alm:update-status", (_e, data) => cb(data)),
  download: () => ipcRenderer.send("alm:update-download"),
  install: () => ipcRenderer.send("alm:update-install"),
  later: () => ipcRenderer.send("alm:update-later"),
  check: () => ipcRenderer.send("alm:update-check"),
  version: () => ipcRenderer.invoke("alm:app-version")
});
