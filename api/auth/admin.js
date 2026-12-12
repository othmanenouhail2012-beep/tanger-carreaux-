// POST /api/auth/admin?action=key-login -- { key } -> session admin (cookie) si la clé
//                                          correspond à ADMIN_ACCESS_KEY (variable Vercel)
// POST /api/auth/admin?action=logout    -- efface la session admin
//
// Accès au back-office par LIEN SECRET (demande explicite du 12/12/2026) : plus d'email
// ni de mot de passe. Le gérant ouvre https://<site>/admin/#cle=<ADMIN_ACCESS_KEY> ;
// admin/admin.js lit la clé dans l'URL (après le "#", donc jamais envoyée au serveur ni
// écrite dans les logs Vercel), l'envoie ici une seule fois, puis la session tient par
// cookie signé comme avant. Changer ADMIN_ACCESS_KEY dans Vercel coupe immédiatement
// tous les accès ouverts avec l'ancienne clé (voir adminKeyFingerprint dans lib/auth.js).
//
// Un seul fichier pour login + logout : on reste sous la limite de 12 fonctions
// serverless du forfait Vercel Hobby.
const { createSession, clearSession, adminKeyStatus, adminKeyMatches, adminKeyFingerprint, ADMIN_COOKIE } = require("../../lib/auth");

module.exports = async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Méthode non autorisée." });
  }
  var action = (req.query && req.query.action) || "key-login";

  if (action === "logout") {
    clearSession(res, ADMIN_COOKIE);
    return res.status(200).json({ ok: true });
  }

  if (action !== "key-login") {
    return res.status(400).json({ error: "Action inconnue." });
  }

  var status = adminKeyStatus();
  if (status !== "ok") {
    // Refus explicite plutôt qu'un accès ouvert : sans clé valide configurée, personne
    // n'entre (pas même avec une clé vide).
    return res.status(503).json({
      error: status === "missing"
        ? "Lien d'accès pas encore configuré : ajoute ADMIN_ACCESS_KEY dans Vercel."
        : "ADMIN_ACCESS_KEY est trop courte : 32 caractères minimum.",
      code: "not_configured"
    });
  }

  var body = req.body || {};
  if (!adminKeyMatches(body.key)) {
    return res.status(401).json({ error: "Lien d'accès invalide." });
  }
  createSession(res, ADMIN_COOKIE, { role: "admin", kf: adminKeyFingerprint() });
  return res.status(200).json({ ok: true });
};
