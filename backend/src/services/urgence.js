// urgence.js — État du « mode urgence » : blocage temporaire de l'application.
//
// POURQUOI UN FICHIER ET PAS LA BASE : le mode urgence doit répondre même quand
// MongoDB est indisponible — c'est justement le moment où l'on veut couper. Un
// fichier JSON local et une variable en mémoire suffisent : le blocage est
// instantané, ne consomme aucune requête base et ne peut pas échouer sur un
// `findOne` lent.
//
// OÙ EST ÉCRIT L'ÉTAT : backend/data/urgence.json (dossier ignoré par git, voir
// .gitignore). Le chemin est surchargeable par URGENCE_ETAT_FICHIER.
//
// CONSÉQUENCE ASSUMÉE sur l'hébergeur (plan gratuit à disque éphémère) : après un
// redéploiement, le drapeau repart à « inactif ». C'est le sens de la sécurité —
// le site ne peut pas rester bloqué à cause d'un fichier oublié — et l'admin le
// réactive en deux clics s'il le faut. L'alerte Telegram, elle, garde la trace de
// chaque activation.
//
// L'état est lu UNE FOIS au chargement du module, puis tenu en mémoire et réécrit
// à chaque changement : un fichier de quelques dizaines d'octets, lu de façon
// synchrone au démarrage (aucune course au premier appel).

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** backend/src/services -> backend */
const RACINE_BACKEND = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/** Fichier d'état (jamais versionné : il décrit un incident, pas le code). */
const FICHIER = process.env.URGENCE_ETAT_FICHIER
  ? path.resolve(process.env.URGENCE_ETAT_FICHIER)
  : path.join(RACINE_BACKEND, 'data', 'urgence.json');

/** État neutre : site ouvert, aucune décision enregistrée. */
const ETAT_INACTIF = {
  actif: false,
  motif: '',
  declenchePar: '',
  declencheLe: null,
  levePar: '',
  leveLe: null,
};

/**
 * Ramène une valeur lue sur disque à la forme attendue.
 * Un fichier corrompu ou édité à la main ne doit jamais faire planter le serveur :
 * tout ce qui n'est pas explicitement `true` vaut « inactif ».
 */
function normaliser(donnees = {}) {
  const dateIso = (valeur) => {
    if (!valeur) return null;
    const d = new Date(valeur);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  };
  return {
    actif: donnees?.actif === true,
    motif: String(donnees?.motif || '').slice(0, 300),
    declenchePar: String(donnees?.declenchePar || '').slice(0, 120),
    declencheLe: dateIso(donnees?.declencheLe),
    levePar: String(donnees?.levePar || '').slice(0, 120),
    leveLe: dateIso(donnees?.leveLe),
  };
}

/** État courant, tenu en mémoire (source de vérité du middleware). */
let etat = (() => {
  try {
    return normaliser(JSON.parse(readFileSync(FICHIER, 'utf8')));
  } catch {
    // Fichier absent au premier démarrage : c'est le cas normal, pas une erreur.
    return { ...ETAT_INACTIF };
  }
})();

/** Écrit l'état sur disque (l'échec d'écriture ne doit pas annuler la décision). */
function enregistrer() {
  try {
    mkdirSync(path.dirname(FICHIER), { recursive: true });
    writeFileSync(FICHIER, `${JSON.stringify(etat, null, 2)}\n`, 'utf8');
    return true;
  } catch (err) {
    console.warn(`[urgence] état non écrit sur disque (${err?.message || err}) : il reste actif en mémoire.`);
    return false;
  }
}

/** Copie de l'état courant (jamais la référence : l'appelant ne doit pas le muter). */
export function etatUrgence() {
  return { ...etat };
}

/** Le site est-il coupé ? Appelé à CHAQUE requête : doit rester synchrone et trivial. */
export function modeUrgenceActif() {
  return etat.actif === true;
}

/**
 * Active le mode urgence (idempotent : réactiver met simplement à jour le motif).
 * @param {{ motif?: string, par?: string }} [options]
 * @returns {ReturnType<typeof etatUrgence>}
 */
export function activerUrgence({ motif = '', par = 'administrateur' } = {}) {
  etat = normaliser({
    actif: true,
    motif,
    declenchePar: par,
    declencheLe: new Date().toISOString(),
    // On conserve la trace de la dernière levée : elle situe l'incident précédent.
    levePar: etat.levePar,
    leveLe: etat.leveLe,
  });
  enregistrer();
  return etatUrgence();
}

/**
 * Lève le blocage. Idempotent : appeler « désactiver » sur un site déjà ouvert ne
 * fait que rafraîchir la date de levée.
 * @param {{ par?: string }} [options]
 * @returns {ReturnType<typeof etatUrgence>}
 */
export function desactiverUrgence({ par = 'administrateur' } = {}) {
  etat = normaliser({
    ...etat,
    actif: false,
    levePar: par,
    leveLe: new Date().toISOString(),
  });
  enregistrer();
  return etatUrgence();
}

/** Chemin du fichier d'état (affiché dans les journaux de démarrage, utile au dépannage). */
export function fichierEtatUrgence() {
  return FICHIER;
}

export default {
  etatUrgence,
  modeUrgenceActif,
  activerUrgence,
  desactiverUrgence,
  fichierEtatUrgence,
};
