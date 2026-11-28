// alertes.js — Alertes de sécurité par Telegram (Bot API, gratuite).
//
// OBJECTIF : être prévenu sur son téléphone dès qu'une tentative d'intrusion est
// détectée (bourrage d'identifiants, jeton falsifié, tentative d'injection…), au
// lieu de le découvrir trois jours plus tard dans les journaux de l'hébergeur.
//
// POURQUOI TELEGRAM (migration du 29/11, en remplacement de CallMeBot) : l'API
// Bot de Telegram est gratuite, sans compte marchand, sans quota d'essai, et
// surtout elle RÉPOND (CallMeBot restait muet et bloquait la mise en service).
// L'appel tient en une requête HTTP et un identifiant de robot :
//   https://api.telegram.org/bot<TOKEN>/sendMessage?chat_id=<CHAT_ID>&text=<message>
//
// MISE EN SERVICE (une fois, depuis le téléphone qui doit recevoir les alertes) :
//   1. dans Telegram, ouvrir une conversation avec @BotFather ;
//   2. /newbot, choisir un nom puis un identifiant terminé par « bot »
//      -> BotFather répond un jeton du type 123456789:AAE... : c'est
//      TELEGRAM_BOT_TOKEN ;
//   3. ouvrir la conversation avec le nouveau robot et lui écrire « /start »
//      (sans ce geste, Telegram interdit au robot d'écrire le premier) ;
//   4. relever l'identifiant de la conversation, à recopier dans backend/.env :
//        TELEGRAM_CHAT_ID=123456789
//      (ouvrir https://api.telegram.org/bot<TOKEN>/getUpdates dans un navigateur :
//      la valeur de `message.chat.id` est celle du destinataire ; pour un GROUPE,
//      l'identifiant est négatif, ex. -1001234567890) ;
//   5. redémarrer le serveur. GET /api/health -> securite.alertes.pret = true.
// Sans ces deux variables, le service est INACTIF : le serveur se comporte
// exactement comme avant, aucune alerte n'est envoyée, et un avertissement est
// écrit UNE SEULE FOIS dans les journaux au premier événement détecté.
//
// RÈGLES DE PRUDENCE (une alerte ne doit JAMAIS casser une requête) :
//   • `envoyerAlerte` ne lève jamais d'exception : elle renvoie `true` (partie),
//     `false` (désactivée, en échec, ou retenue par l'anti-flot) ;
//   • elle n'est jamais attendue dans le chemin d'une requête (fire-and-forget) :
//     un Telegram lent ne doit pas allonger une réponse HTTP ni bloquer un refus ;
//   • un même événement n'est pas réexpédié avant la fin du DÉLAI ANTI-FLOT : sans
//     lui, un attaquant qui martèle /login produirait une alerte par requête
//     refusée, saturerait le service et rendrait le téléphone illisible — donc
//     inutile. La clé de déduplication par défaut est le message lui-même : même
//     attaque depuis la même IP = une seule alerte par fenêtre.

/** Point d'entrée de l'API Bot de Telegram (aucune bibliothèque : `fetch` natif). */
const URL_TELEGRAM = 'https://api.telegram.org/bot';

/** Jeton du robot et conversation destinataire, lus une seule fois au démarrage. */
const TOKEN = String(process.env.TELEGRAM_BOT_TOKEN || '').trim();
const CHAT_ID = String(process.env.TELEGRAM_CHAT_ID || '').trim();

/**
 * Délai anti-flot entre deux alertes identiques (2 minutes par défaut).
 * Surchargeable par TELEGRAM_ALERT_COOLDOWN_MS (0 = aucune limitation).
 */
const DELAI_ANTI_FLOT_MS = Number(process.env.TELEGRAM_ALERT_COOLDOWN_MS) || 120000;

/** Longueur maximale du texte : Telegram accepte 4 096 caractères, on reste bref. */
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
  return Boolean(TOKEN && CHAT_ID);
}

/**
 * État public du service, pour GET /api/health.
 * Aucun secret n'est exposé : ni le jeton du robot, ni la conversation complète.
 */
export function etatAlertes() {
  return {
    canal: 'telegram',
    pret: alertesConfigurees(),
    destinataire: CHAT_ID ? masquerNumero(CHAT_ID) : null,
    delaiAntiFlotMs: DELAI_ANTI_FLOT_MS,
  };
}

/**
 * Masque un numéro ou un identifiant (téléphone, chat_id) avant de l'écrire dans
 * une alerte.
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
 * Envoie une alerte de sécurité sur Telegram. NE LÈVE JAMAIS D'EXCEPTION.
 *
 * Toujours appeler SANS `await` dans une route ou un middleware
 * (`void envoyerAlerte(...)`) : le but est d'informer, pas de ralentir la réponse.
 *
 * @param {string} message texte de l'alerte (route, IP, motif… jamais de mot de passe)
 * @param {{ cle?: string, delaiAntiFlotMs?: number }} [options]
 *   - `cle` : clé de déduplication (par défaut le message lui-même) ;
 *   - `delaiAntiFlotMs` : délai propre à cette alerte (0 = envoi systématique,
 *     réservé aux gestes volontaires de l'administrateur).
 * @returns {Promise<boolean>} true si Telegram a accepté le message
 */
export async function envoyerAlerte(message, { cle, delaiAntiFlotMs = DELAI_ANTI_FLOT_MS } = {}) {
  if (!alertesConfigurees()) {
    if (!avertissementAffiche) {
      avertissementAffiche = true;
      console.warn(
        '[alertes] TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID absents : alertes de sécurité désactivées (voir backend/.env.example).'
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

  // Accents, emoji, retours à la ligne, « & » : encodeURIComponent protège tout,
  // Telegram décode côté serveur. Le jeton du robot est dans le chemin de l'URL
  // (c'est la forme imposée par l'API Bot : https://api.telegram.org/bot<TOKEN>/…).
  const url =
    `${URL_TELEGRAM}${TOKEN}/sendMessage` +
    `?chat_id=${encodeURIComponent(CHAT_ID)}` +
    `&text=${encodeURIComponent(corps)}` +
    `&disable_web_page_preview=true`;

  const controleur = new AbortController();
  const minuteur = setTimeout(() => controleur.abort(), DELAI_RESEAU_MS);
  try {
    // POST (paramètres en query, comme dans l'URL documentée) : c'est la méthode
    // que Telegram recommande pour envoyer un message.
    const reponse = await fetch(url, {
      method: 'POST',
      signal: controleur.signal,
      headers: { 'User-Agent': 'RejoinsMoi/0.1 (alertes de securite)' },
    });
    // Telegram répond TOUJOURS du JSON : { ok: true, result } ou
    // { ok: false, description }. Un simple `reponse.ok` ne suffit pas — un 401
    // (jeton faux) ou un 400 (chat_id inconnu, « /start » jamais envoyé au robot)
    // doivent laisser une trace lisible dans les journaux, sans révéler le jeton.
    const donnees = await reponse.json().catch(() => null);
    if (!reponse.ok || donnees?.ok !== true) {
      const detail = donnees?.description || `HTTP ${reponse.status}`;
      console.warn(`[alertes] Telegram a refusé l'alerte (${detail}).`);
      return false;
    }
    console.log('[alertes] alerte Telegram envoyée.');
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
