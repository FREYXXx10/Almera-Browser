const $ = (id) => document.getElementById(id);
const u = window.almUpdate;

/* Écran minimal affiché pendant une mise à jour rapide au démarrage.
   Il ne prend aucune décision : le processus principal installe puis relance. */
function apply(data) {
  if (!data) return;
  if (data.state === "available") {
    $("sText").textContent = "une nouvelle version est prête.";
    $("sVer").textContent = (data.current ? data.current + "  →  " : "") + (data.version || "");
  } else if (data.state === "downloading") {
    const pct = typeof data.percent === "number" ? Math.max(0, Math.min(100, data.percent)) : 0;
    $("sText").textContent = "téléchargement…";
    $("sFill").style.transform = "scaleX(" + pct / 100 + ")";
    $("sVer").textContent = (data.version ? "version " + data.version + " · " : "") + Math.round(pct) + " %";
  } else if (data.state === "downloaded") {
    $("sText").textContent = "installation…";
    $("sFill").style.transform = "scaleX(1)";
    $("sVer").textContent = data.version ? "version " + data.version : "";
  } else if (data.state === "error") {
    $("sText").textContent = "mise à jour reportée.";
    $("sVer").textContent = "le navigateur va s’ouvrir normalement.";
  }
}

if (u) {
  u.onUpdate(apply);
  u.onStatus(apply);
}
