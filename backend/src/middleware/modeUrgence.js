// modeUrgence.js — Coupe-circuit global du site (blocage temporaire).
//
// Branché dans index.js AVANT les routes : quand le « mode urgence » est actif,
// toute requête reçoit 503 « L'application est en maintenance. », sauf :
//   • /api/admin…   : sans quoi plus personne ne pourrait lever le blocage ;
//   • /api/health   : la supervision de l'hébergeur doit continuer à répondre
//                     (sinon Render croit le service mort et le redémarre) ;
//   • /api          : page d'accueil de l'API, sans données ;
//   • OPTIONS       : les pré-vols CORS doivent aboutir, sinon le navigateur
//                     masque le 503 derrière une erreur CORS illisible.
//
// Ce middleware ne fait que LIRE un booléen en mémoire (voir services/urgence.js) :
// il ne touche ni la base, ni le disque, donc il répond même si MongoDB est tombé.
// C'est volontaire : on n'active pas un coupe-circuit avec un mécanisme qui peut
// tomber en panne en même temps que ce qu'il protège.

import { modeUrgenceActif, etatUrgence } from '../services/urgence.js';

/** Préfixes toujours accessibles, même site coupé. */
const PREFIXES_EXEMPTS = ['/api/admin', '/api/health'];

/** Chemin seul, sans la chaîne de requête (`/api/jobs?ville=…` -> `/api/jobs`). */
function chemin(req) {
  return String(req.originalUrl || req.url || '').split('?')[0];
}

/**
 * Middleware Express : 503 tant que le mode urgence est actif.
 * @type {import('express').RequestHandler}
 */
export function bloquerSiUrgence(req, res, next) {
  if (!modeUrgenceActif()) return next();
  if (req.method === 'OPTIONS') return next();

  const demande = chemin(req);
  if (demande === '/api') return next();
  if (PREFIXES_EXEMPTS.some((prefixe) => demande === prefixe || demande.startsWith(`${prefixe}/`))) {
    return next();
  }

  const etat = etatUrgence();
  // `Retry-After` : dit au client (et aux robots) de revenir plus tard au lieu de
  // marteler le serveur pendant le blocage.
  res.set('Retry-After', '300');
  res.set('Cache-Control', 'no-store');
  return res.status(503).json({
    error: "L'application est en maintenance.",
    details: {
      code: 'MODE_URGENCE',
      // Le motif est facultatif et ne contient jamais de donnée personnelle : il est
      // saisi par l'administrateur pour expliquer l'interruption à l'équipe.
      motif: etat.motif || undefined,
      depuis: etat.declencheLe || undefined,
    },
  });
}

export default { bloquerSiUrgence };
