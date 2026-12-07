const $ = (id) => document.getElementById(id);
const u = window.almUpdate;

function set(state, payload) { /* petit helper local */ }
function apply(data) {
  if (!data) return;
  const msg = $("uMsg");
  switch (data.state) {
    case "available":
      $("uTitle").textContent = "mise à jour disponible";
      $("uText").textContent = "une nouvelle version est disponible.";
      $("uVer").textContent = (data.current ? data.current + "  →  " : "") + (data.version || "");
      $("uNotes").textContent = data.notes || "";
      $("uUpdate").classList.remove("hidden");
      $("uInstall").classList.add("hidden");
      $("uBar").classList.add("hidden");
      $("uLater").textContent = "plus tard";
      msg.textContent = "";
      break;
    case "checking":
      $("uUpdate").classList.add("hidden");
      $("uInstall").classList.add("hidden");
      $("uBar").classList.add("hidden");
      msg.textContent = "recherche…";
      break;
    case "none":
      $("uTitle").textContent = "à jour";
      $("uText").textContent = "tu as déjà la dernière version.";
      $("uUpdate").classList.add("hidden");
      $("uInstall").classList.add("hidden");
      $("uBar").classList.add("hidden");
      $("uLater").textContent = "fermer";
      msg.textContent = "";
      break;
    case "downloading": {
      $("uUpdate").classList.add("hidden");
      $("uBar").classList.remove("hidden");
      const pct = typeof data.percent === "number" ? data.percent : 0;
      $("uFill").style.transform = "scaleX(" + Math.max(0, Math.min(100, pct)) / 100 + ")";
      msg.textContent = "téléchargement… " + Math.round(pct) + " %";
      break;
    }
    case "downloaded":
      $("uBar").classList.remove("hidden");
      $("uFill").style.transform = "scaleX(1)";
      $("uTitle").textContent = "prêt à installer";
      $("uText").textContent = "redémarre pour installer la version " + (data.version || "") + ".";
      $("uInstall").classList.remove("hidden");
      $("uUpdate").classList.add("hidden");
      $("uLater").textContent = "plus tard";
      msg.textContent = "";
      break;
    case "error":
      // hors ligne / téléchargement interrompu : message clair, l'app n'est pas bloquée
      msg.textContent = "mise à jour impossible : " + (data.message || "erreur");
      $("uUpdate").classList.remove("hidden");
      $("uInstall").classList.add("hidden");
      $("uBar").classList.add("hidden");
      $("uLater").textContent = "fermer";
      break;
  }
}

if (u) {
  u.onUpdate(apply);
  u.onStatus(apply);
  u.version().then((v) => { if (v) $("uVer").textContent = v; }).catch(() => {});
}

$("uUpdate").onclick = () => { if (u) u.download(); };
$("uInstall").onclick = () => { if (u) u.install(); };
$("uLater").onclick = () => { if (u) u.later(); }; // « plus tard » : autoInstallOnAppQuit
