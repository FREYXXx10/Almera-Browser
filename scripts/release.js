#!/usr/bin/env node
"use strict";
/* `npm run release [-- patch|minor|major]`
 * Incrémente la version, compile, signe si possible, publie sur GitHub Releases (electron-builder --publish always).
 * GH_TOKEN (permission `repo`) en variable d'environnement — JAMAIS embarqué dans l'exe distribué.
 * HTTPS + vérification hash/signature electron-updater côté app. NSIS = auto-update ; portable = non.
 */
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const pkgPath = path.join(root, "package.json");

const bump = (process.argv[2] || "patch").toLowerCase();
const notes = process.argv[3] || ""; // notes de version (facultatif)
if (!["patch", "minor", "major"].includes(bump)) { console.error("bump invalide : patch | minor | major"); process.exit(1); }

if (!process.env.GH_TOKEN) { console.error("GH_TOKEN manquant (variable d'environnement, permission `repo`)."); process.exit(1); }

const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
const pub = pkg.build && pkg.build.publish;
if (!pub || !pub.owner || pub.owner.includes("<") || !pub.repo || pub.repo.includes("<")) {
  console.error("package.json build.publish.owner/repo non renseignés (remplace <MON_PSEUDO_GITHUB>/<MON_REPO>)."); process.exit(1);
}

// 1) incrémenter la version
const [maj, min, pat] = String(pkg.version || "0.0.0").split(".").map((n) => parseInt(n, 10) || 0);
let version;
if (bump === "major") version = `${maj + 1}.0.0`;
else if (bump === "minor") version = `${maj}.${min + 1}.0`;
else version = `${maj}.${min}.${pat + 1}`;
pkg.version = version;
fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + "\n");
console.log("version ->", version);

// 2) construire + publier sur GitHub Releases (NSIS auto-update)
const args = ["electron-builder", "--win", "nsis", "--publish", "always"]; if (notes) args.push("--releaseNotes", notes);
console.log(">", "npx", args.join(" "));
execFileSync(process.platform === "win32" ? "npx.cmd" : "npx", args, { cwd: root, stdio: "inherit", env: process.env, shell: true });

console.log("publié sur GitHub Releases :", `${pub.owner}/${pub.repo}`, version);
