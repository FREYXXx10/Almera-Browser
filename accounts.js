"use strict";
/* ALM Browser — comptes & profils locaux (module accounts.js).
 *
 * Local-first : tout est stocké sur la machine. Aucun backend requis.
 *  - Mots de passe JAMAIS en clair : hash crypto.scrypt + sel unique + crypto.timingSafeEqual.
 *  - Limitation des tentatives (5 essais puis attente croissante).
 *  - Données sensibles chiffrées avec Electron safeStorage si disponible (sinon fichier local protégé).
 *  - Un profil par compte : session isolée ("persist:<id>"), historique, favoris, réglages, cookies séparés.
 *  - Code de récupération généré à la création (hashé comme un mot de passe).
 *
 * Interface claire pour brancher un serveur plus tard (backend = implémenter createRemote/loginRemote).
 */

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

let safeStorage = null;
try { safeStorage = require("electron").safeStorage; } catch {}

const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64, maxmem: 64 * 1024 * 1024 };
const MAX_ATTEMPTS = 5;
const BASE_LOCK_MS = 1000; // attente croissante : 1s,2s,4s,8s...
const RECOVERY_BYTES = 9;  // code de récupération

function now() { return Date.now(); }
function genSalt() { return crypto.randomBytes(16).toString("hex"); }
function genId() { return "p" + crypto.randomBytes(8).toString("hex"); }

function scryptHash(password, salt) {
  return crypto.scryptSync(String(password), salt, SCRYPT.keylen, { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p, maxmem: SCRYPT.maxmem }).toString("hex");
}

// comparaison constant-time
function safeEqualHex(a, b) {
  const ba = Buffer.from(String(a), "hex"), bb = Buffer.from(String(b), "hex");
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

/* chiffrement des données sensibles : safeStorage Electron si dispo, sinon base64 local (non garanti) */
function encrypt(text) {
  const s = String(text);
  try { if (safeStorage && safeStorage.isEncryptionAvailable()) return { enc: "safeStorage", data: safeStorage.encryptString(s).toString("base64") }; } catch {}
  return { enc: "none", data: Buffer.from(s, "utf8").toString("base64") };
}
function decrypt(obj) {
  try {
    if (!obj || typeof obj.data !== "string") return "";
    if (obj.enc === "safeStorage") return safeStorage.decryptString(Buffer.from(obj.data, "base64"));
    return Buffer.from(obj.data, "base64").toString("utf8");
  } catch { return ""; }
}

/* robustesse mot de passe (pour l'indicateur) : 0..4 */
function passwordStrength(pw) {
  pw = String(pw || "");
  let score = 0;
  if (pw.length >= 8) score++;
  if (pw.length >= 12) score++;
  if (/[a-z]/.test(pw) && /[A-Z]/.test(pw)) score++;
  if (/\d/.test(pw)) score++;
  if (/[^A-Za-z0-9]/.test(pw)) score++;
  return Math.min(4, score);
}

/* validation en direct */
function validateUsername(u) { return /^[a-zA-Z0-9_.-]{3,32}$/.test(String(u || "")); }
function validatePassword(p) { return String(p || "").length >= 8; }

class Accounts {
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.file = path.join(dataDir, "accounts.json");
    this.attempts = new Map(); // username -> { count, lockedUntil }
    this.db = { version: 1, accounts: [], current: null };
    this._load();
  }

  _ensureDir() { try { fs.mkdirSync(this.dataDir, { recursive: true }); } catch {} }
  _load() {
    this._ensureDir();
    try { const raw = fs.readFileSync(this.file, "utf8"); const d = JSON.parse(raw); if (d && Array.isArray(d.accounts)) this.db = d; } catch {}
  }
  _save() { this._ensureDir(); try { fs.writeFileSync(this.file, JSON.stringify(this.db)); } catch {} }

  _find(username) { return this.db.accounts.find((a) => a.username.toLowerCase() === String(username || "").toLowerCase()); }

  profilePartition(account) { return "persist:" + (account && account.id ? account.id : "main"); }
  profileDir(account) { const id = account && account.id ? account.id : "main"; const d = path.join(this.dataDir, "profiles", id); try { fs.mkdirSync(d, { recursive: true }); } catch {} return d; }

  /* Création : validation, sel unique, hash scrypt, code récupération (affiché UNE fois, hashé en base). */
  createAccount(username, password, displayName) {
    username = String(username || "").trim();
    if (!validateUsername(username)) throw new Error("nom d'utilisateur invalide (3-32, lettres/chiffres/._-)");
    if (!validatePassword(password)) throw new Error("mot de passe trop court (8 minimum)");
    if (this._find(username)) throw new Error("nom d'utilisateur déjà utilisé");
    const id = genId();
    const salt = genSalt();
    const recoveryCode = crypto.randomBytes(RECOVERY_BYTES).toString("hex").toUpperCase().replace(/(.{4})/g, "$1-").replace(/-$/, "");
    const recoverySalt = genSalt();
    const account = {
      id, username, displayName: String(displayName || username).slice(0, 64),
      salt, passwordHash: scryptHash(password, salt),
      recoverySalt, recoveryHash: scryptHash(recoveryCode, recoverySalt),
      createdAt: now(), lastLogin: null,
      partition: "persist:" + id,
      // données sensibles chiffrées ; profil isolé
      secret: encrypt(JSON.stringify({ note: "" })),
      profile: { history: [], bookmarks: [], settings: {} }
    };
    this.db.accounts.push(account);
    this._save();
    return { account: this._public(account), recoveryCode }; // recoveryCode renvoyé UNE seule fois
  }

  _checkLocked(username) {
    const key = String(username || "").toLowerCase();
    const a = this.attempts.get(key);
    if (a && a.lockedUntil && a.lockedUntil > now()) { const err = new Error("trop d'essais, réessaie dans " + Math.ceil((a.lockedUntil - now()) / 1000) + "s"); err.lockedUntil = a.lockedUntil; throw err; }
  }
  _registerFailure(username) {
    const key = String(username || "").toLowerCase();
    const a = this.attempts.get(key) || { count: 0, lockedUntil: 0 };
    a.count++;
    if (a.count >= MAX_ATTEMPTS) { const over = a.count - MAX_ATTEMPTS; a.lockedUntil = now() + BASE_LOCK_MS * Math.pow(2, over); } // attente croissante
    this.attempts.set(key, a);
  }
  _resetFailures(username) { this.attempts.delete(String(username || "").toLowerCase()); }

  login(username, password) {
    this._checkLocked(username);
    const acc = this._find(username);
    const ok = acc && safeEqualHex(scryptHash(password, acc.salt), acc.passwordHash);
    if (!ok) { this._registerFailure(username); throw new Error("identifiants invalides"); }
    this._resetFailures(username);
    acc.lastLogin = now();
    this.db.current = acc.id;
    this._save();
    return this._public(acc);
  }

  logout() { this.db.current = null; this._save(); return true; }
  current() { const a = this.db.accounts.find((x) => x.id === this.db.current); return a ? this._public(a) : null; }

  changePassword(username, oldPassword, newPassword) {
    const acc = this._find(username);
    if (!acc) throw new Error("compte introuvable");
    const ok = safeEqualHex(scryptHash(oldPassword, acc.salt), acc.passwordHash);
    if (!ok) throw new Error("ancien mot de passe invalide");
    if (!validatePassword(newPassword)) throw new Error("nouveau mot de passe trop court (8 minimum)");
    acc.salt = genSalt(); acc.passwordHash = scryptHash(newPassword, acc.salt); this._save(); return true;
  }

  recoverWithCode(username, recoveryCode, newPassword) {
    const acc = this._find(username);
    if (!acc) throw new Error("compte introuvable");
    const ok = safeEqualHex(scryptHash(String(recoveryCode || "").toUpperCase(), acc.recoverySalt), acc.recoveryHash);
    if (!ok) throw new Error("code de récupération invalide");
    if (!validatePassword(newPassword)) throw new Error("nouveau mot de passe trop court");
    acc.salt = genSalt(); acc.passwordHash = scryptHash(newPassword, acc.salt); this._save(); return true;
  }

  /* Suppression avec confirmation (appelant doit confirmer ; on exige re-auth du mot de passe). */
  deleteAccount(username, password, confirmed) {
    if (!confirmed) throw new Error("confirmation requise");
    const acc = this._find(username);
    if (!acc) throw new Error("compte introuvable");
    const ok = safeEqualHex(scryptHash(password, acc.salt), acc.passwordHash);
    if (!ok) throw new Error("mot de passe invalide");
    this.db.accounts = this.db.accounts.filter((a) => a.id !== acc.id);
    if (this.db.current === acc.id) this.db.current = null;
    this._save();
    // efface le profil isolé
    try { fs.rmSync(this.profileDir(acc), { recursive: true, force: true }); } catch {}
    return true;
  }

  /* Profil par compte (historique/favoris/réglages séparés). */
  profile(username) {
    const acc = this._find(username); if (!acc) throw new Error("compte introuvable");
    return { partition: acc.partition, dir: this.profileDir(acc), profile: acc.profile };
  }

  _public(a) { return { id: a.id, username: a.username, displayName: a.displayName, createdAt: a.createdAt, lastLogin: a.lastLogin, partition: a.partition }; }

  /* Points d'accroche pour un backend futur (non implémentés : local uniquement). */
  async createRemote() { throw new Error("backend non configuré : comptes locaux uniquement"); }
  async loginRemote() { throw new Error("backend non configuré : comptes locaux uniquement"); }
}

module.exports = { Accounts, passwordStrength, validateUsername, validatePassword, scryptHash, safeEqualHex, encrypt, decrypt };
