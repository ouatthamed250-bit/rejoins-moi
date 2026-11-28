// alertes.js — Alertes de sécurité par WhatsApp (service gratuit CallMeBot).
//
// OBJECTIF : être prévenu sur son téléphone dès qu'une tentative d'intrusion est
// détectée (bourrage d'identifiants, jeton falsifié, tentative d'injection…), au
// lieu de le découvrir trois jours plus tard dans les journaux de l'hébergeur.
//
// POURQUOI CALLMEBOT : c'est le seul service d'envoi WhatsApp qui reste gratuit et
// sans compte marchand (pas de Business API à valider). Il s'appelle par une simple
// URL GET :
//   https://api.callmebot.com/whatsapp.php?phone=+225XXXXXXXXXX&text=<message>&apikey=<clé>
//
// MISE EN SERVICE (une fois, depuis le téléphone qui doit recevoir les alertes) :
//   1. enregistrer le numéro « +34 644 51 95 23 » dans les contacts WhatsApp ;
//   2. lui envoyer le message : « I allow callmebot to send me messages »
//      (en anglais, mot pour mot) ;
//   3. il répond avec une clé API personnelle, à recopier dans backend/.env :
//        WHATSAPP_ALERT_PHONE=+2250700000000
//        WHATSAPP_ALERT_APIKEY=123456
// Sans ces deux variables, le service est INACTIF : le serveur se comporte
// exactement comme avant, aucune alerte n'est envoyée, et un avertissement est
// écrit UNE SEULE FOIS dans les journaux au premier événement détecté.
//
// RÈGLES DE PRUDENCE (une alerte ne doit JAMAIS casser une requête) :
//   • `envoyerAlerte` ne lève jamais d'exception : elle renvoie `true` (partie),
//     `false` (désactivée, en échec, ou retenue par l'anti-flot) ;
//   • elle n'est jamais attendue dans le chemin d'une requête (fire-and-forget) :
//     un CallMeBot lent ne doit pas allonger une réponse HTTP ni bloquer un refus ;
//   • un même événement n'est pas réexpédié avant la fin du DÉLAI ANTI-FLOT : sans
//     lui, un attaquant qui martèle /login produirait une alerte par requête
//     refusée, saturerait le service et rendrait le téléphone illisible — donc
//     inutile. La clé de déduplication par défaut est le message lui-même : même
//     attaque depuis la même IP = une seule alerte par fenêtre.

/** Point d'entrée HTTP de CallMeBot (aucune bibliothèque : `fetch` natif de Node 20). */
const URL_CALLMEBOT = 'https://api.callmebot.com/whatsapp.php';

/** Destinataire et clé, lus une seule fois au démarrage (comme les clés VAPID). */
const TELEPHONE = String(process.env.WHATSAPP_ALERT_PHONE || '').trim();
const APIKEY = String(process.env.WHATSAPP_ALERT_APIKEY || '').trim();

/**
 * Délai anti-flot entre deux alertes identiques (2 minutes par défaut).
 * Surchargeable par WHATSAPP_ALERT_COOLDOWN_MS (0 = aucune limitation).
 */
const DELAI_ANTI_FLOT_MS = Number(process.env.WHATSAPP_ALERT_COOLDOWN_MS) || 120000;

/** Longueur maximale du texte : au-delà, CallMeBot tronque ou refuse le message. */
const LONGUEUR_MAX = 900;

/** Délai réseau maximal : une alerte perdue vaut mieux qu'une alerte qui bloque. */
const DELAI_RESEAU_MS = 8000;

/** Nombre maximal de clés mémorisées (mémoire bornée sur un serveur qui tourne des mois). */
const CLES_MAX = 500;

/** clé de déduplication -> horodatage (ms) du dernier envoi. */
const derniersEnvois = new Map();

/** L'avertissement « non configuré » ne s'écrit qu'une fois, pas à chaque tentative. */
let avertissementAffiche = false;

/**
 * Le service d'alerte est-il configuré ? (les deux variables sont indispensables)
 * @returns {boolean}
 */
export function alertesConfigurees() {
  return Boolean(TELEPHONE && APIKEY);
}

/**
 * État public du service, pour GET /api/health.
 * Aucun secret n'est exposé : ni la clé, ni le numéro complet.
 */
export function etatAlertes() {
  return {
    pret: alertesConfigurees(),
    destinataire: TELEPHONE ? masquerNumero(TELEPHONE) : null,
    delaiAntiFlotMs: DELAI_ANTI_FLOT_MS,
  };
}

/**
 * Masque un numéro (ou un identifiant) avant de l'écrire dans un message WhatsApp.
 *
 * Pourquoi : une alerte peut être lue par-dessus une épaule (démonstration,
 * cybercafé) ou transférée par erreur. Les quatre derniers chiffres suffisent à
 * reconnaître le compte visé ; le reste est masqué.
 *
 * @param {unknown} valeur
 * @returns {string}
 */
export function masquerNumero(valeur) {
  const brut = String(valeur ?? '').trim();
  if (!brut) return '—';
  if (brut.length <= 6) return brut;
  // On garde l'indicatif lisible (« +225 ») et les quatre derniers chiffres : le
  // destinataire reconnaît le compte, un lecteur occasionnel ne le reconstitue pas.
  const debut = brut.startsWith('+') ? brut.slice(0, 4) : brut.slice(0, 2);
  const fin = brut.slice(-4);
  const milieu = brut.slice(debut.length, brut.length - 4);
  if (!milieu) return brut;
  return `${debut}${milieu.replace(/[^\s@.]/g, '•')}${fin}`;
}

/**
 * IP de l'appelant, telle qu'un proxy de confiance la publie.
 *
 * Même règle que middleware/rateLimit.js : `cf-connecting-ip` (réécrit par
 * Cloudflare, non falsifiable par le client) d'abord, `req.ip` ensuite.
 *
 * @param {import('express').Request} req
 * @returns {string}
 */
export function ipAppelant(req) {
  const entete = req?.headers?.['cf-connecting-ip'];
  const brut = Array.isArray(entete) ? entete[0] : entete;
  const cf = String(brut || '').split(',')[0].trim();
  if (cf) return cf;
  return String(req?.ip || req?.socket?.remoteAddress || 'inconnue');
}

/** Retire les entrées trop anciennes pour que la table de déduplication reste petite. */
function elaguer(maintenant) {
  for (const [cle, horodatage] of derniersEnvois) {
    if (maintenant - horodatage > DELAI_ANTI_FLOT_MS * 4) derniersEnvois.delete(cle);
  }
  // Si l'élagage n'a pas suffi (rafale d'IP différentes), on vide les plus anciennes.
  while (derniersEnvois.size > CLES_MAX) {
    const plusAncienne = derniersEnvois.keys().next().value;
    derniersEnvois.delete(plusAncienne);
  }
}

/**
 * Envoie une alerte de sécurité sur WhatsApp. NE LÈVE JAMAIS D'EXCEPTION.
 *
 * Toujours appeler SANS `await` dans une route ou un middleware
 * (`void envoyerAlerte(...)`) : le but est d'informer, pas de ralentir la réponse.
 *
 * @param {string} message texte de l'alerte (route, IP, motif… jamais de mot de passe)
 * @param {{ cle?: string, delaiAntiFlotMs?: number }} [options]
 *   - `cle` : clé de déduplication (par défaut le message lui-même) ;
 *   - `delaiAntiFlotMs` : délai propre à cette alerte (0 = envoi systématique,
 *     réservé aux gestes volontaires de l'administrateur).
 * @returns {Promise<boolean>} true si CallMeBot a accepté le message
 */
export async function envoyerAlerte(message, { cle, delaiAntiFlotMs = DELAI_ANTI_FLOT_MS } = {}) {
  if (!alertesConfigurees()) {
    if (!avertissementAffiche) {
      avertissementAffiche = true;
      console.warn(
        '[alertes] WHATSAPP_ALERT_PHONE / WHATSAPP_ALERT_APIKEY absents : alertes de sécurité désactivées (voir backend/.env.example).'
      );
    }
    return false;
  }

  const texte = String(message ?? '').trim();
  if (!texte) return false;

  const maintenant = Date.now();
  const cleDedup = String(cle || texte);
  const precedent = derniersEnvois.get(cleDedup);
  if (precedent !== undefined && delaiAntiFlotMs > 0 && maintenant - precedent < delaiAntiFlotMs) {
    return false;
  }
  derniersEnvois.set(cleDedup, maintenant);
  if (derniersEnvois.size > CLES_MAX) elaguer(maintenant);

  const corps = [
    "🚨 Rejoins'Moi — alerte sécurité",
    `${new Date().toISOString().replace('T', ' ').slice(0, 19)} UTC`,
    texte,
  ]
    .join('\n')
    .slice(0, LONGUEUR_MAX);

  const url =
    `${URL_CALLMEBOT}?phone=${encodeURIComponent(TELEPHONE)}` +
    `&text=${encodeURIComponent(corps)}` +
    `&apikey=${encodeURIComponent(APIKEY)}`;

  const controleur = new AbortController();
  const minuteur = setTimeout(() => controleur.abort(), DELAI_RESEAU_MS);
  try {
    const reponse = await fetch(url, {
      method: 'GET',
      signal: controleur.signal,
      headers: { 'User-Agent': 'RejoinsMoi/0.1 (alertes de securite)' },
    });
    if (!reponse.ok) {
      console.warn(`[alertes] CallMeBot a répondu ${reponse.status} : alerte non envoyée.`);
      return false;
    }
    console.log('[alertes] alerte WhatsApp envoyée.');
    return true;
  } catch (err) {
    const cause = err?.name === 'AbortError' ? 'délai dépassé' : err?.message || String(err);
    // Jamais de throw : l'appelant est dans une route, l'alerte est un bonus.
    console.warn(`[alertes] envoi impossible (${cause}).`);
    return false;
  } finally {
    clearTimeout(minuteur);
  }
}

export default { envoyerAlerte, alertesConfigurees, etatAlertes, masquerNumero, ipAppelant };
