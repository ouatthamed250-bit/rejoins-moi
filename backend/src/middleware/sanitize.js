// sanitize.js — Nettoyage des textes libres AVANT enregistrement (sécurité, 27/11).
//
// POURQUOI : le pentest a montré que `PATCH /api/users/me` stockait tel quel
// `nom = "PENTEST<b>xss</b>"` et `bio = "<script>alert(1)</script>"`. Aujourd'hui
// React échappe ces valeurs à l'affichage (pas d'exécution), mais rien ne garantit
// qu'un futur export HTML/CSV, un e-mail ou un `innerHTML` ne les interprète pas :
// on ferme la porte à la SOURCE, côté serveur, plutôt que de dépendre du rendu.
//
// CHOIX D'IMPLÉMENTATION : pas de dépendance externe (le projet n'a ni
// `sanitize-html` ni `xss` dans package.json, et tient à rester léger). On retire
// donc les constructions dangereuses par expressions régulières :
//   1. les blocs à contenu (`<script>…</script>`, `<style>`, `<iframe>`, `<object>`,
//      `<embed>`, `<noscript>`) sont supprimés ENTIERS, contenu compris ;
//   2. toute balise restante (`<b>`, `<img src=x onerror=…>`, `<svg/onload=…>`) est
//      retirée : il ne reste que le texte ;
//   3. les gestionnaires d'événements orphelins (`onerror=`, `onclick=`…) et les
//      schémas actifs (`javascript:`, `data:text/html`) sont effacés ;
//   4. les caractères de contrôle (sauf saut de ligne et tabulation) sont retirés.
//
// LIMITE ASSUMÉE : ce n'est pas un analyseur HTML complet. Il est volontairement
// strict (on préfère perdre un `<` légitime dans une biographie plutôt que garder
// une balise), et il ne remplace pas l'échappement de sortie — qui reste la
// dernière ligne de défense.

// Alerte WhatsApp : une balise active ou un opérateur NoSQL dans un corps de
// requête n'est pas une faute de frappe, c'est une tentative. Prévenir vaut mieux
// que nettoyer en silence (fire-and-forget : voir services/alertes.js).
import { envoyerAlerte, ipAppelant } from '../services/alertes.js';

/** Balises dont on supprime AUSSI le contenu (une regex par paire ouvrante/fermante). */
const BLOCS_A_CONTENU = ['script', 'style', 'iframe', 'object', 'embed', 'noscript', 'template'];

/** Toute balise restante, y compris malformée (`< img`, `<svg/onload=`). */
const BALISE = /<\s*\/?\s*[a-zA-Z][^>]*>/g;

/** Gestionnaires d'événements HTML orphelins (`onerror=`, `onclick =`). */
const GESTIONNAIRE_EVENEMENT = /\bon[a-z]+\s*=/gi;

/** Schémas d'URL actifs à l'intérieur d'un texte libre. */
const SCHEMA_ACTIF = /(javascript|vbscript)\s*:|data\s*:\s*text\/html/gi;

/** Caractères de contrôle interdits (on garde \n, \r et \t). */
const CARACTERES_CONTROLE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

/**
 * Motifs révélateurs d'une TENTATIVE (pas d'une simple saisie maladroite) :
 * balise active, gestionnaire d'événement, schéma d'URL actif, ou opérateur NoSQL
 * (`$ne`, `$gt`, `$where`…). C'est cette liste qui déclenche l'alerte WhatsApp.
 */
const MOTIFS_DANGEREUX = [
  {
    libelle: 'balise active (<script>, <iframe>…)',
    regex: /<\s*(script|style|iframe|object|embed|noscript|template)\b/i,
  },
  { libelle: 'gestionnaire d’événement (onerror=, onclick=…)', regex: /\bon[a-z]{2,}\s*=/i },
  { libelle: 'schéma actif (javascript:, data:text/html)', regex: /(javascript|vbscript)\s*:|data\s*:\s*text\/html/i },
  {
    libelle: 'opérateur NoSQL ($ne, $gt, $where…)',
    regex: /\$(ne|gt|gte|lt|lte|regex|where|expr|nin|exists)\b/i,
  },
];

/**
 * Liste les motifs dangereux présents dans un texte (vide = rien à signaler).
 * @param {unknown} valeur
 * @returns {string[]} libellés lisibles, pour le message d'alerte
 */
export function motifsDangereux(valeur) {
  const texte = typeof valeur === 'string' ? valeur : '';
  if (!texte) return [];
  return MOTIFS_DANGEREUX.filter((motif) => motif.regex.test(texte)).map((motif) => motif.libelle);
}

/**
 * Nettoie un texte libre destiné à être stocké puis affiché.
 * @param {unknown} valeur
 * @returns {string}
 */
export function nettoyerTexte(valeur) {
  if (valeur === null || valeur === undefined) return '';
  let texte = String(valeur);

  for (const balise of BLOCS_A_CONTENU) {
    // `[\s\S]` plutôt que `.` : le contenu peut contenir des sauts de ligne.
    texte = texte.replace(new RegExp(`<\\s*${balise}\\b[^>]*>[\\s\\S]*?<\\s*\\/\\s*${balise}\\s*>`, 'gi'), ' ');
    // Balise auto-fermante ou ouvrante jamais fermée : on retire au moins la balise.
    texte = texte.replace(new RegExp(`<\\s*\\/?\\s*${balise}\\b[^>]*>`, 'gi'), ' ');
  }

  texte = texte
    .replace(BALISE, ' ')
    .replace(GESTIONNAIRE_EVENEMENT, '')
    .replace(SCHEMA_ACTIF, '')
    .replace(CARACTERES_CONTROLE, '');

  // Les remplacements laissent des espaces multiples : on normalise sans casser
  // les sauts de ligne d'une biographie ou d'une description.
  return texte
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\s+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Middleware : nettoie UNIQUEMENT les champs texte listés.
 *
 * Pourquoi une liste blanche de champs et non un parcours générique du corps ?
 * Parce que certains champs ne doivent jamais être touchés : `motDePasse` (un `<`
 * légitime dans un mot de passe casserait la connexion suivante), les photos
 * base64 (`data:image/…`, volumineuses et sensibles à toute réécriture) et les
 * tableaux déjà validés (`tags`, `photos`). Chaque route déclare donc ce qu'elle
 * accepte comme texte libre.
 *
 * @param {string[]} champs
 * @returns {import('express').RequestHandler}
 */
export function assainirChamps(champs = []) {
  return function assainir(req, _res, next) {
    const corps = req.body;
    if (corps && typeof corps === 'object' && !Array.isArray(corps)) {
      for (const champ of champs) {
        if (typeof corps[champ] !== 'string') continue;
        // On inspecte AVANT de nettoyer : après, la preuve a disparu.
        const motifs = motifsDangereux(corps[champ]);
        if (motifs.length) {
          void envoyerAlerte(
            [
              'Tentative d’injection dans un texte libre.',
              `Champ : ${champ}`,
              `Motif : ${motifs.join(', ')}`,
              `Route : ${req.method} ${String(req.originalUrl || '').split('?')[0]}`,
              `IP : ${ipAppelant(req)}`,
            ].join('\n'),
            { cle: `injection:${ipAppelant(req)}` }
          );
        }
        corps[champ] = nettoyerTexte(corps[champ]);
      }
    }
    return next();
  };
}

/**
 * Middleware GLOBAL : signale les tentatives d'injection présentes dans le corps
 * ou la chaîne de requête, quel que soit le champ.
 *
 * Pourquoi un second filet alors que `assainirChamps` existe ? Parce que
 * `assainirChamps` ne voit que les champs que chaque route a bien voulu déclarer.
 * Le pentest a montré qu'un `$ne` glissé dans un champ NON déclaré atteignait
 * encore Mongoose. Ici, TOUT le corps est inspecté (clés `$…` comme valeurs), sans
 * rien modifier : la protection reste la liste blanche de champs, et les
 * validations de type ; ce middleware ne sert qu'à PRÉVENIR.
 *
 * Il ne bloque pas la requête : refuser sur une simple détection casserait des
 * saisies légitimes (une biographie qui parle de « <script> »), alors que les
 * protections existantes suffisent à empêcher l'effet. L'alerte, elle, permet à
 * l'administrateur de décider (et de déclencher le mode urgence si besoin).
 *
 * Bornes : profondeur 6, 100 clés par objet, chaînes de plus de 100 000 caractères
 * ou en data-URI (photos base64) ignorées — une analyse ne doit pas coûter cher.
 *
 * @type {import('express').RequestHandler}
 */
export function detecterInjections(req, res, next) {
  const trouves = [];
  inspecter(req.body, 'corps', trouves);
  inspecter(req.query, 'query', trouves);
  if (trouves.length) {
    void envoyerAlerte(
      [
        'Tentative d’injection détectée.',
        ...trouves.slice(0, 5).map((ligne) => `- ${ligne}`),
        `Route : ${req.method} ${String(req.originalUrl || '').split('?')[0]}`,
        `IP : ${ipAppelant(req)}`,
      ].join('\n'),
      { cle: `injection:${ipAppelant(req)}` }
    );
  }
  return next();
}

/** Profondeur maximale d'inspection d'un corps JSON (un JSON légitime est plat). */
const PROFONDEUR_MAX = 6;

/** Nombre maximal de clés inspectées par objet (garde-fou sur un corps hostile). */
const CLES_MAX = 100;

/** Au-delà, on ne scanne pas : photos base64 et documents volumineux. */
const TAILLE_MAX_ANALYSE = 100000;

/**
 * Parcourt une valeur et empile les motifs dangereux trouvés.
 * @param {unknown} valeur
 * @param {string} chemin chemin lisible (`corps.telephone`, `query.$where`)
 * @param {string[]} trouves accumulateur (le même tableau pour tout le corps)
 * @param {number} [profondeur]
 */
function inspecter(valeur, chemin, trouves, profondeur = 0) {
  if (profondeur > PROFONDEUR_MAX || valeur === null || valeur === undefined) return;
  if (trouves.length >= 5) return;

  if (typeof valeur === 'string') {
    if (valeur.length > TAILLE_MAX_ANALYSE || valeur.startsWith('data:')) return;
    const motifs = motifsDangereux(valeur);
    if (motifs.length) trouves.push(`${chemin || 'corps'} : ${motifs.join(', ')}`);
    return;
  }

  if (Array.isArray(valeur)) {
    valeur.slice(0, CLES_MAX).forEach((element, index) => {
      inspecter(element, `${chemin}[${index}]`, trouves, profondeur + 1);
    });
    return;
  }

  if (typeof valeur === 'object') {
    for (const [cle, sousValeur] of Object.entries(valeur).slice(0, CLES_MAX)) {
      // Une clé `$ne` / `$where` n'a aucune raison d'exister dans un formulaire :
      // c'est la forme canonique de l'injection NoSQL.
      if (cle.startsWith('$')) {
        trouves.push(`${chemin || 'corps'}.${cle} : opérateur NoSQL en clé de champ`);
        if (trouves.length >= 5) return;
      }
      inspecter(sousValeur, chemin ? `${chemin}.${cle}` : cle, trouves, profondeur + 1);
    }
  }
}

export default { nettoyerTexte, assainirChamps, motifsDangereux, detecterInjections };
