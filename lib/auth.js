// Authentification admin (lien secret, ADMIN_ACCESS_KEY) + client (mots de passe hashés
// bcrypt), sessions par cookie signé (HMAC, sans dépendance JWT). Pas de table "sessions"
// en base -- le cookie contient directement les données signées, vérifiées à chaque requête.
const crypto = require("crypto");
const bcrypt = require("bcryptjs");

const ADMIN_COOKIE = "tc_admin_session";
const CUSTOMER_COOKIE = "tc_customer_session";
const SESSION_DURATION_MS = 1000 * 60 * 60 * 24 * 14; // 14 jours

function getSecret() {
  const secret = process.env.SESSION_SECRET;
  if (!secret) {
    throw new Error("SESSION_SECRET manquant -- voir .env.local.example");
  }
  return secret;
}

function hashPassword(password) {
  return bcrypt.hash(password, 10);
}

function verifyPassword(password, hash) {
  return bcrypt.compare(password, hash);
}

function sign(payloadObj) {
  const payload = Buffer.from(JSON.stringify(payloadObj)).toString("base64url");
  const sig = crypto.createHmac("sha256", getSecret()).update(payload).digest("base64url");
  return payload + "." + sig;
}

function verify(token) {
  if (!token) return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  var payload = parts[0], sig = parts[1];
  var expected;
  try {
    expected = crypto.createHmac("sha256", getSecret()).update(payload).digest("base64url");
  } catch (e) {
    return null;
  }
  if (sig.length !== expected.length) return null;
  var ok;
  try {
    ok = crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected));
  } catch (e) {
    return null; // longueurs incompatibles après décodage -> pas une comparaison valide
  }
  if (!ok) return null;
  try {
    var data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    if (data.exp && Date.now() > data.exp) return null;
    return data;
  } catch (e) {
    return null;
  }
}

function parseCookies(req) {
  var header = (req.headers && req.headers.cookie) || "";
  var out = {};
  header.split(";").forEach(function (pair) {
    var idx = pair.indexOf("=");
    if (idx === -1) return;
    var k = pair.slice(0, idx).trim();
    var v = pair.slice(idx + 1).trim();
    if (k) out[k] = decodeURIComponent(v);
  });
  return out;
}

function appendCookie(res, cookie) {
  var existing = res.getHeader("Set-Cookie");
  if (!existing) res.setHeader("Set-Cookie", cookie);
  else if (Array.isArray(existing)) res.setHeader("Set-Cookie", existing.concat(cookie));
  else res.setHeader("Set-Cookie", [existing, cookie]);
}

function isProd() {
  return process.env.VERCEL_ENV === "production" || process.env.NODE_ENV === "production";
}

function createSession(res, cookieName, data) {
  var token = sign(Object.assign({}, data, { exp: Date.now() + SESSION_DURATION_MS }));
  var cookie =
    cookieName + "=" + encodeURIComponent(token) +
    "; Path=/; HttpOnly; SameSite=Lax; Max-Age=" + Math.floor(SESSION_DURATION_MS / 1000) +
    (isProd() ? "; Secure" : "");
  appendCookie(res, cookie);
}

function clearSession(res, cookieName) {
  appendCookie(res, cookieName + "=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0" + (isProd() ? "; Secure" : ""));
}

function getSession(req, cookieName) {
  var cookies = parseCookies(req);
  return verify(cookies[cookieName]);
}

// ---------- Accès admin par lien secret (ADMIN_ACCESS_KEY, voir api/auth/admin.js) ----------
const ADMIN_KEY_MIN_LENGTH = 32;

function getAdminKey() {
  return String(process.env.ADMIN_ACCESS_KEY || "").trim();
}

// "missing" | "too_short" | "ok"
function adminKeyStatus() {
  var key = getAdminKey();
  if (!key) return "missing";
  if (key.length < ADMIN_KEY_MIN_LENGTH) return "too_short";
  return "ok";
}

// Comparaison en temps constant : on compare les empreintes SHA-256 (toujours 32 octets)
// pour que la durée ne dépende ni de la longueur ni du contenu de la clé reçue.
function adminKeyMatches(candidate) {
  if (adminKeyStatus() !== "ok") return false;
  if (typeof candidate !== "string" || !candidate) return false;
  var a = crypto.createHash("sha256").update(candidate.trim()).digest();
  var b = crypto.createHash("sha256").update(getAdminKey()).digest();
  return crypto.timingSafeEqual(a, b);
}

// Empreinte de la clé actuelle, glissée dans le cookie de session admin : si le gérant
// change ADMIN_ACCESS_KEY dans Vercel, toutes les sessions ouvertes avec l'ancienne clé
// (lien partagé par erreur, téléphone perdu...) sont refusées dès la requête suivante.
function adminKeyFingerprint() {
  return crypto.createHmac("sha256", getSecret()).update("admin-key:" + getAdminKey()).digest("base64url").slice(0, 22);
}

// requireAdmin/requireCustomer : à appeler en tout début de handler. Si non authentifié,
// répond directement 401 et renvoie null -- le handler appelant doit alors `return`.
function requireAdmin(req, res) {
  var session = getSession(req, ADMIN_COOKIE);
  var valid = session && session.role === "admin" && adminKeyStatus() === "ok";
  if (valid) {
    var expected = adminKeyFingerprint();
    var got = String(session.kf || "");
    valid = got.length === expected.length && crypto.timingSafeEqual(Buffer.from(got), Buffer.from(expected));
  }
  if (!valid) {
    res.status(401).json({ error: "Non authentifié." });
    return null;
  }
  return session;
}

function requireCustomer(req, res) {
  var session = getSession(req, CUSTOMER_COOKIE);
  if (!session || session.role !== "customer") {
    res.status(401).json({ error: "Non authentifié." });
    return null;
  }
  return session;
}

// Le checkout invité reste valide (voir Phase 4 du plan) : cette variante ne renvoie
// jamais 401, juste null si personne n'est connecté, pour rattacher la commande à un
// compte quand une session existe sans jamais l'exiger.
function getOptionalCustomer(req) {
  return getSession(req, CUSTOMER_COOKIE);
}

module.exports = {
  hashPassword: hashPassword,
  verifyPassword: verifyPassword,
  createSession: createSession,
  clearSession: clearSession,
  requireAdmin: requireAdmin,
  adminKeyStatus: adminKeyStatus,
  adminKeyMatches: adminKeyMatches,
  adminKeyFingerprint: adminKeyFingerprint,
  requireCustomer: requireCustomer,
  getOptionalCustomer: getOptionalCustomer,
  ADMIN_COOKIE: ADMIN_COOKIE,
  CUSTOMER_COOKIE: CUSTOMER_COOKIE
};
