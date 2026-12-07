#!/usr/bin/env node
"use strict";
/* `npm run release [-- patch|minor|major|same]`
 * Incrémente la version (ou pas avec `same`), compile avec electron-builder SANS publication,
 * puis publie les assets sur GitHub Releases de façon séquentielle et déterministe :
 *   1. tag git (créé via l'API au HEAD de la branche par défaut)
 *   2. brouillon de Release
 *   3. upload exe -> blockmap -> latest.yml (ordre important)
 *   4. publication de la Release (draft = false)
 *
 * Pourquoi pas `--publish always` : electron-builder lance plusieurs uploads en parallèle et
 * peut créer la Release deux fois. Une des tentatives échoue en 422 et la Release reste
 * incomplète (exe présent, latest.yml manquant) -> electron-updater renvoie 404.
 *
 * GH_TOKEN (permission `repo`) en variable d'environnement — JAMAIS embarqué dans l'exe.
 */
const { spawn } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const pkgPath = path.join(root, "package.json");
const distDir = path.join(root, "dist");

const bump = (process.argv[2] || "patch").toLowerCase();
const notes = process.argv[3] || "";
if (!["patch", "minor", "major", "same"].includes(bump)) {
  console.error("bump invalide : patch | minor | major | same (same = publier la version actuelle sans l'incrémenter)");
  process.exit(1);
}
if (!process.env.GH_TOKEN) {
  console.error("GH_TOKEN manquant (variable d'environnement, permission `repo`).");
  process.exit(1);
}

const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
const pub = pkg.build && pkg.build.publish;
if (!pub || !pub.owner || pub.owner.includes("<") || !pub.repo || pub.repo.includes("<")) {
  console.error("package.json build.publish.owner/repo non renseignés.");
  process.exit(1);
}

const apiBase = `https://api.github.com/repos/${pub.owner}/${pub.repo}`;
const authHeaders = {
  Authorization: `Bearer ${process.env.GH_TOKEN}`,
  Accept: "application/vnd.github+json",
  "User-Agent": "alm-browser-release",
  "X-GitHub-Api-Version": "2022-11-28"
};
const jsonHeaders = { ...authHeaders, "Content-Type": "application/json" };

async function apiJson(url, init) {
  const res = await fetch(url, { ...init, headers: { ...jsonHeaders, ...((init && init.headers) || {}) } });
  if (!res.ok) {
    let detail = "";
    try { detail = (await res.json()).message || ""; } catch {}
    throw new Error(`${res.status} ${res.statusText}${detail ? " - " + detail : ""}`);
  }
  return res.status === 204 ? null : res.json();
}

/* Traduit l'erreur brute en cause lisible. */
function hintFor(text) {
  const t = String(text || "");
  if (/401|Bad credentials|Requires authentication/i.test(t)) return "token refusé (401) : révoqué, expiré ou mal copié -> régénère un token classic avec la permission `repo`";
  if (/403|Resource not accessible|Forbidden/i.test(t)) return "accès refusé (403) : le token n'a pas la permission `repo`";
  if (/404|Not Found/i.test(t)) return "introuvable (404) : vérifie owner/repo dans package.json et les droits du token";
  if (/422|already_exists|must have a valid tag/i.test(t)) return "conflit (422) : le tag ou un fichier existe déjà -> relance la commande (le script remplace les assets et republie)";
  if (/ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ECONNRESET|ECONNREFUSED|socket hang up|proxy|self signed/i.test(t)) return "réseau/proxy : impossible de joindre api.github.com (VPN, pare-feu, antivirus)";
  if (/EPERM|EBUSY|resource busy/i.test(t)) return "fichier verrouillé : ferme ALM Browser et l'explorateur sur dist\\win-unpacked puis relance";
  return "";
}

function fail(msg) {
  console.error("\n! " + msg);
  const hint = hintFor(msg);
  if (hint) console.error("-> " + hint);
  process.exit(1);
}

/* 0) vérifications AVANT de compiler : token + dépôt (erreur claire en 2 s). */
let defaultBranch = "main";
async function preflight() {
  if (process.env.GITHUB_ACTIONS === "true") {
    // Le GITHUB_TOKEN d'Actions est un jeton d'installation : /user est interdit,
    // mais il peut créer la Release et envoyer les assets (permissions contents: write).
    console.log("token : GitHub Actions (GITHUB_TOKEN)");
  } else {
    let res;
    try { res = await fetch("https://api.github.com/user", { headers: authHeaders }); }
    catch (e) { throw new Error("réseau : " + String((e && e.message) || e)); }
    if (res.status === 401) throw new Error("token GitHub refusé (401)");
    if (!res.ok) throw new Error(`GitHub API ${res.status} ${res.statusText}`);
    const me = await res.json();
    const scopes = res.headers.get("x-oauth-scopes");
    console.log("token :", me.login, scopes ? `(permissions: ${scopes})` : "(token fine-grained)");
  }

  const repo = await fetch(`${apiBase}`, { headers: authHeaders });
  if (repo.status === 404) throw new Error(`dépôt ${pub.owner}/${pub.repo} introuvable (404)`);
  if (repo.status === 403) throw new Error("accès GitHub refusé (403)");
  if (!repo.ok) throw new Error(`dépôt ${pub.owner}/${pub.repo} : ${repo.status} ${repo.statusText}`);
  const data = await repo.json();
  defaultBranch = data.default_branch || "main";
  console.log("dépôt :", data.full_name, data.private ? "(privé -> l'app ne pourra PAS se mettre à jour)" : "(public)");
  if (data.private) console.warn("! dépôt privé : electron-updater ne peut pas lire les Releases -> passe le dépôt en public");
}

/* 1) incrémenter la version */
function bumpVersion() {
  const [maj, min, pat] = String(pkg.version || "0.0.0").split(".").map((n) => parseInt(n, 10) || 0);
  let version;
  if (bump === "same") version = String(pkg.version || "0.0.0");
  else if (bump === "major") version = `${maj + 1}.0.0`;
  else if (bump === "minor") version = `${maj}.${min + 1}.0`;
  else version = `${maj}.${min}.${pat + 1}`;
  pkg.version = version;
  fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + "\n");
  console.log("version ->", version);
  return version;
}

/* 2) construire SANS publier (sortie en direct + journal de diagnostic) */
function build() {
  return new Promise((resolve) => {
    const args = ["electron-builder", "--win", "nsis", "--publish", "never"];
    const cmd = process.platform === "win32" ? "npx.cmd" : "npx";
    console.log(">", "npx", args.join(" "));
    // Le token ne doit jamais entrer dans le processus de build ni dans l'exe.
    const buildEnv = { ...process.env };
    delete buildEnv.GH_TOKEN;
    delete buildEnv.GITHUB_TOKEN;
    const child = spawn(cmd, args, { cwd: root, env: buildEnv, shell: true });
    let out = "";
    const logPath = path.join(distDir, "publish.log");
    const write = (chunk, stream) => { const s = chunk.toString(); out += s; stream.write(s); };
    child.stdout.on("data", (d) => write(d, process.stdout));
    child.stderr.on("data", (d) => write(d, process.stderr));
    child.on("error", (e) => resolve({ code: -1, out: String((e && e.message) || e) }));
    child.on("close", (code) => {
      try { fs.mkdirSync(distDir, { recursive: true }); fs.writeFileSync(logPath, out); } catch {}
      resolve({ code, out });
    });
  });
}

/* 3) retrouver et vérifier les fichiers produits par electron-builder.
   On refuse de publier si latest.yml ne correspond pas EXACTEMENT à l'exe
   (sinon electron-updater télécharge puis rejette le fichier : hash invalide). */
function findArtifacts(version) {
  if (!fs.existsSync(distDir)) throw new Error("dossier dist introuvable : le build a-t-il abouti ?");
  const files = fs.readdirSync(distDir);
  const setupName = files.find((f) => new RegExp(`^ALM Browser Setup ${version.replace(/\./g, "\\.")}\\.exe$`, "i").test(f));
  if (!setupName) throw new Error(`installeur introuvable dans dist (ALM Browser Setup ${version}.exe)`);
  const exePath = path.join(distDir, setupName);
  const ymlPath = path.join(distDir, "latest.yml");
  const blockmapPath = exePath + ".blockmap";
  for (const p of [exePath, ymlPath, blockmapPath]) {
    if (!fs.existsSync(p)) throw new Error("fichier manquant pour la publication : " + path.basename(p));
  }

  const size = fs.statSync(exePath).size;
  const sha512 = crypto.createHash("sha512").update(fs.readFileSync(exePath)).digest("base64");
  const yml = fs.readFileSync(ymlPath, "utf8");
  const ymlVersion = (yml.match(/^version:\s*(\S+)/m) || [])[1];
  const ymlSize = Number((yml.match(/\bsize:\s*(\d+)/) || [])[1] || 0);
  const ymlSha = (yml.match(/\bsha512:\s*(\S+)/) || [])[1];
  if (ymlVersion !== version) throw new Error(`latest.yml (${ymlVersion}) ne correspond pas à la version ${version}`);
  if (ymlSize !== size || ymlSha !== sha512) throw new Error("latest.yml ne correspond pas à l'exe (taille/hash) : relance le build");

  const assetExe = `ALM-Browser-Setup-${version}.exe`;
  const assetBlockmap = assetExe + ".blockmap";
  console.log("exe :", setupName, `(${size} octets)`);
  console.log("assets GitHub :", assetExe, "+ blockmap + latest.yml");
  return { exePath, ymlPath, blockmapPath, assetExe, assetBlockmap, size, sha512 };
}

/* 4) tag git sur le HEAD de la branche par défaut (évite le 422 « valid tag ») */
async function ensureTag(version) {
  const tag = "v" + version;
  const existing = await fetch(`${apiBase}/git/ref/tags/${tag}`, { headers: authHeaders });
  if (existing.ok) { console.log("tag :", tag, "déjà présent"); return tag; }
  const branch = await fetch(`${apiBase}/git/ref/heads/${defaultBranch}`, { headers: authHeaders });
  if (!branch.ok) throw new Error(`branche ${defaultBranch} introuvable (${branch.status})`);
  const sha = (await branch.json()).object.sha;
  try {
    await apiJson(`${apiBase}/git/refs`, {
      method: "POST",
      body: JSON.stringify({ ref: `refs/tags/${tag}`, sha })
    });
    console.log("tag créé :", tag, "->", sha.slice(0, 7));
  } catch (e) {
    if (!/422|already exists/i.test(String(e.message))) throw e;
    console.log("tag :", tag, "déjà présent");
  }
  return tag;
}

/* 5) Release : brouillon temporaire, remplacement des assets, puis publication. */
async function publishRelease(version, art) {
  const tag = await ensureTag(version);
  let release = null;
  const found = await fetch(`${apiBase}/releases/tags/${tag}`, { headers: authHeaders });
  if (found.ok) release = await found.json();
  else if (found.status !== 404) throw new Error(`lecture de la Release : ${found.status} ${found.statusText}`);

  if (!release) {
    release = await apiJson(`${apiBase}/releases`, {
      method: "POST",
      body: JSON.stringify({
        tag_name: tag,
        name: version,
        draft: true,
        prerelease: false,
        target_commitish: defaultBranch,
        body: notes || ""
      })
    });
    console.log("Release créée (brouillon temporaire) :", tag);
  } else {
    console.log("Release existante :", tag, release.draft ? "(brouillon)" : "(publiée)");
    // on ne remplace que nos propres assets Windows : les .dmg/.zip macOS
    // deja envoyes par build-mac.yml sont conserves.
    for (const asset of release.assets || []) {
      const name = asset.name || "";
      if (/^ALM[- ]Browser.*\.(exe|blockmap)$/i.test(name) || name === "latest.yml") {
        await apiJson(`${apiBase}/releases/assets/${asset.id}`, { method: "DELETE" });
        console.log("ancien asset supprimé :", asset.name);
      }
    }
  }

  const upload = async (name, filePath) => {
    const body = fs.readFileSync(filePath);
    const res = await fetch(`https://uploads.github.com/repos/${pub.owner}/${pub.repo}/releases/${release.id}/assets?name=${encodeURIComponent(name)}`, {
      method: "POST",
      headers: { ...authHeaders, "Content-Type": "application/octet-stream", "Content-Length": String(body.length) },
      body
    });
    if (!res.ok) {
      let detail = "";
      try { detail = (await res.json()).message || ""; } catch {}
      throw new Error(`upload ${name} : ${res.status} ${res.statusText}${detail ? " - " + detail : ""}`);
    }
    const asset = await res.json();
    console.log("envoyé :", asset.name, `(${asset.size} octets)`);
  };

  // ordre volontaire : binaires d'abord, latest.yml en dernier
  await upload(art.assetExe, art.exePath);
  await upload(art.assetBlockmap, art.blockmapPath);
  await upload("latest.yml", art.ymlPath);

  release = await apiJson(`${apiBase}/releases/${release.id}`, {
    method: "PATCH",
    body: JSON.stringify({ draft: false, prerelease: false, name: version, body: notes || release.body || "" })
  });
  console.log("Release publiée :", release.html_url);
  return release;
}

/* 6) vérification finale : assets présents + latest.yml cohérent. */
async function verify(release, art) {
  const fresh = await apiJson(`${apiBase}/releases/${release.id}`);
  const names = (fresh.assets || []).map((a) => a.name);
  const checks = [
    ["latest.yml", names.includes("latest.yml")],
    [art.assetExe, names.includes(art.assetExe)],
    [art.assetBlockmap, names.includes(art.assetBlockmap)]
  ];
  for (const [label, ok] of checks) console.log(ok ? "  ok     " : "  MANQUE ", label);
  if (checks.some(([, ok]) => !ok)) throw new Error("assets incomplets après publication");
  const latest = (fresh.assets || []).find((a) => a.name === "latest.yml");
  const exe = (fresh.assets || []).find((a) => a.name === art.assetExe);
  if (!latest || !latest.size) throw new Error("latest.yml vide");
  if (!exe || exe.size !== art.size) throw new Error("taille de l'exe distant différente du build local");
  return fresh;
}

async function main() {
  await preflight();
  const version = bumpVersion();
  const { code, out } = await build();
  if (code !== 0) {
    const tail = out.trim().split(/\r?\n/).slice(-25).join("\n");
    console.error("\n--- échec du build (code " + code + ") ---");
    if (tail) console.error(tail);
    const hint = hintFor(out);
    if (hint) console.error("\n-> " + hint);
    console.error("-> journal : " + path.join(distDir, "publish.log"));
    console.error("-> la version reste " + version + " (relance avec `same` une fois corrigé)");
    process.exit(1);
  }
  const art = findArtifacts(version);
  const release = await publishRelease(version, art);
  await verify(release, art);
  console.log("\npublié sur GitHub Releases :", `${pub.owner}/${pub.repo}`, version);
  console.log("le navigateur détectera la mise à jour au prochain contrôle (150 ms après le démarrage, puis toutes les 2 h).");
}

main().catch((e) => fail(String((e && e.message) || e)));
