// useGeolocation.js — Position de l'utilisateur, exposée aux écrans.
//
// RÉÉCRITURE DU BLOC B (correction de lancement) : le hook ne demande plus la
// position « au chargement, sans explication ». Il LIT d'abord l'autorisation
// (utils/position.js → decisionPosition) et en tire quatre comportements :
//
//   granted  → la demande part automatiquement : aucun message du navigateur ne
//              s'affichera, il n'y a donc rien à expliquer ;
//   prompt   → on NE demande PAS : l'écran affiche un bandeau qui dit à quoi sert la
//              localisation, avec un bouton. La demande part d'un geste, avec son
//              contexte — c'est ce qui manquait pour que les gens acceptent ;
//   denied   → on n'appelle plus du tout (l'appel échouait instantanément à chaque
//              visite) ; l'écran explique comment débloquer et propose de DÉSIGNER
//              sa position sur la carte ;
//   inconnue → navigateur sans Permissions API (Safari) : comportement d'hier
//              (appel direct), mais si le refus survient alors qu'aucun refus n'était
//              enregistré, on propose le geste au lieu de dire « refusé ».
//
// Et surtout : dès que l'utilisateur revient des réglages du navigateur avec
// « Autoriser », la position est obtenue SANS qu'il ait à retoucher l'écran
// (`surChangementPermission` + retour au premier plan).
//
// Décisions de terrain :
//  - `enableHighAccuracy: true` (correctif GPS) : la précision réseau donnait des
//    points à plusieurs centaines de mètres, voire au-delà du kilomètre, ce qui
//    n'a aucun sens pour « le commerce le plus proche ». On accepte donc l'accroche
//    plus lente du vrai GPS (10-30 s) — c'est le prix d'une distance utile.
//  - `watchPosition` (v49) : une PHOTO au démarrage (`getCurrentPosition`) restait
//    figée sur la mesure du moment, et le téléphone pouvait resservir une position
//    vieille de cinq minutes — d'où l'impression d'« ancienne position » et des
//    distances qui ne bougeaient plus. Un suivi continu corrige la distance quand
//    la personne marche.
//  - v57 — GPS HAUTE PRÉCISION : `maximumAge: 0` (aucune mesure resservie par le
//    téléphone, même vieille d'une seconde) et `timeout: 20000` (20 s laissées au
//    satellite pour s'accrocher). `enableHighAccuracy: true` reste indispensable :
//    sans lui, dix secondes d'écoute ne font que répéter la position réseau.
//  - v57 — REFUS DES POSITIONS APPROXIMATIVES : une mesure dont `coords.accuracy`
//    dépasse 100 m (`PRECISION_MAX_METRES`) n'est NI affichée NI enregistrée —
//    `enregistrerPosition` n'est jamais appelé pour elle. C'est une position
//    réseau, pas le point du commerce. L'écoute reste OUVERTE pour laisser le vrai
//    GPS s'affiner (la mesure suivante remplace la mauvaise), et l'utilisateur
//    reçoit un avertissement doux (`avertissementPrecision`) qui ne lui ment pas :
//    se déplacer à l'air libre, ou poser son repère sur la carte
//    (`avertissementPrecision` porte le message prêt à afficher).
//    Une mesure SANS `accuracy` chiffrée est acceptée : le téléphone n'annonce
//    alors aucune incertitude, et refuser bloquerait les navigateurs qui l'omettent.
//  - `timeout` atteint sans mesure (`code === 3`) : `gpsMuet` passe à vrai et
//    l'écran propose le bouton « Le GPS n'a pas répondu. Choisir sur la carte ».
//    Une seconde d'attente de plus ne produirait rien : le GPS a déjà eu 20 s.
//  - Suivi coupé en arrière-plan (`visibilitychange`) : pas de GPS allumé pour un
//    écran éteint ; il repart au retour dans l'app, et la position affichée est
//    alors rafraîchie même si une mesure mémorisée existait.
//  - `coords.accuracy` reste exposé (`precisionMetres`) ; `precisionFaible`
//    (> 500 m) ne peut plus concerner qu'une position MÉMORISÉE AVANT cette règle :
//    elle sert de garde-fou sur les écrans qui l'affichent (inscription).
//  - AUCUN point inventé : on ne fabrique jamais une position « au cas où » (des
//    distances fausses, ex. « 236 m » pour un lieu à 22 km, sont pires qu'aucune
//    distance).

import { useCallback, useEffect, useRef, useState } from 'react';

import {
  decisionPosition,
  enregistrerPosition,
  etatPermissionGeo,
  lirePositionMemorisee,
  oublierPosition,
  surChangementPermission,
  surPosition,
} from '../utils/position.js';

/** Délai laissé au téléphone pour rendre une mesure (`watchPosition`). */
const DELAI_MESURE_MS = 20000;
/** Au-delà, l'écran annonce que la recherche prend du temps (sans l'interrompre). */
const DELAI_RECHERCHE_LENTE_MS = 12000;
/**
 * Délai accordé au GPS APRÈS une mesure refusée pour imprécision, avant de couper
 * l'écoute quand aucune position valide n'est encore affichée.
 *
 * Pourquoi ce minuteur en plus du `timeout` du navigateur : une fois qu'il a rendu
 * une mesure, `watchPosition` n'est plus « en attente » — Chrome ne déclenche donc
 * plus `code === 3`, et l'écoute resterait ouverte, spinner compris, indéfiniment.
 * Huit secondes suffisent au vrai GPS pour accrocher. Au-delà, l'avertissement
 * (avec la carte) reste seul à l'écran : c'est une issue, pas un blocage.
 */
const DELAI_RETENTE_APRES_REFUS_MS = 8000;
/** Déplacement (m) à partir duquel une nouvelle mesure remplace la précédente. */
const DISTANCE_MAJ_METRES = 20;

/**
 * Précision maximale ACCEPTÉE pour une mesure, en mètres (`coords.accuracy`).
 *
 * C'est le seuil qui distingue « un point » d'« un quartier » : au-delà de 100 m,
 * le téléphone a répondu depuis le réseau (antenne, Wi-Fi), pas depuis les
 * satellites. Une telle mesure n'est jamais affichée ni enregistrée : elle
 * enverrait les clients au mauvais endroit, c'est-à-dire exactement le défaut que
 * cette règle corrige. L'utilisateur est prévenu et peut poser son repère lui-même.
 */
export const PRECISION_MAX_METRES = 100;

/**
 * Nombre de mesures imprécises consécutives avant de couper l'écoute.
 *
 * Trois suffisent : si le téléphone n'a rien de mieux à proposer après trois
 * tentatives, il ne proposera rien de mieux — et laisser un spinner tourner
 * indéfiniment est exactement ce que les utilisateurs décrivent comme « bloqué ».
 * L'avertissement, lui, reste affiché avec la carte comme issue.
 */
const MAX_MESURES_REFUSEES = 3;

/**
 * Message d'avertissement pour une mesure refusée, prêt à afficher.
 *
 * Il dit trois choses, dans cet ordre : ce qui se passe (signal faible + chiffre
 * mesuré), quoi faire à l'extérieur, et quelle porte de sortie reste ouverte
 * (le bouton « Choisir sur la carte »). Aucune position n'est promise.
 *
 * @param {number} metres précision annoncée par le téléphone (`coords.accuracy`)
 * @returns {string}
 */
export function messagePrecisionFaible(metres) {
  const arrondi = Math.max(1, Math.round(Number(metres) || 0));
  return (
    `Votre signal GPS est faible (précision de ${arrondi} mètres). ` +
    "Veuillez vous déplacer à l'extérieur ou utiliser le bouton 'Choisir sur la carte' " +
    'pour placer votre repère manuellement.'
  );
}

/**
 * Point d'appel UNIQUE au GPS du module (`watchPosition`).
 *
 * Même `watchPosition` sert au calibrage d'une fiche ET à la position de
 * l'utilisateur : un seul endroit à corriger si un constructeur se comporte mal,
 * et une seule ligne à auditer pour savoir QUAND le téléphone est sollicité.
 * `maximumAge` n'est jamais laissé au hasard : 0 partout (une mesure neuve est
 * exigée — v57), le suivi continu assurant la fraîcheur que `maximumAge` assurait
 * avant.
 */
function suivrePosition(succes, echec, options) {
  return navigator.geolocation.watchPosition(succes, echec, options);
}

/** Arrête un suivi rendu par `suivrePosition` (sans erreur si déjà arrêté). */
function arreterSuivi(veille) {
  if (veille != null && typeof navigator !== 'undefined' && navigator.geolocation) {
    navigator.geolocation.clearWatch(veille);
  }
}

/**
 * Distance approchée en mètres entre deux points (formule équirectangulaire :
 * l'écart avec la vraie distance est négligeable à l'échelle d'un quartier).
 * Sert uniquement à ignorer les micro-variations du GPS (bruit de quelques mètres)
 * pour ne pas réécrire la position mémorisée à chaque seconde.
 */
function distanceMetres(a, b) {
  const RAYON_TERRE = 6371000;
  const rad = (deg) => (deg * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const latMoy = rad((a.lat + b.lat) / 2);
  const x = dLng * Math.cos(latMoy);
  return Math.sqrt(dLat * dLat + x * x) * RAYON_TERRE;
}

/**
 * Calibrage GPS — la position EXACTE d'un commerce, pas celle de l'utilisateur.
 *
 * La PREMIÈRE mesure rendue par le téléphone est souvent la position réseau
 * (plusieurs centaines de mètres d'erreur), et c'est ce point-là qui se retrouve
 * dans une fiche. En écoutant
 * en continu (`watchPosition`) pendant dix secondes, le vrai GPS a le temps
 * d'accrocher les satellites et d'affiner — on ne garde que la mesure au plus petit
 * `coords.accuracy` (le rayon d'incertitude annoncé par le téléphone), et non la
 * dernière arrivée, qui peut être moins bonne que la précédente.
 *
 * Décisions :
 *  - `maximumAge: 0` : la mesure doit être NEUVE. Réutiliser une position mémorisée
 *    reviendrait à recopier l'ancien point — exactement ce que ce bouton corrige.
 *  - `enableHighAccuracy: true` : sans le vrai GPS, dix secondes de mesures réseau
 *    n'améliorent rien.
 *  - Refus d'autorisation (`code === 1`) : on rejette TOUT DE SUITE, attendre dix
 *    secondes de plus ne produirait aucune mesure.
 *  - Indisponibilité (`2`) et délai (`3`) : on continue d'écouter jusqu'au bout, une
 *    mesure peut arriver entre-temps ; on ne rejette qu'à la fin, faute de mesure.
 *  - Aucune coordonnée inventée : sans mesure, la promesse est rejetée et l'écran
 *    propose le choix manuel sur la carte.
 *
 * @param {number} [dureeMs=10000] durée d'écoute, en millisecondes
 * @returns {Promise<{ lat: number, lng: number, accuracy: number|null }>}
 */
export function calibrerPositionGps(dureeMs = 10000) {
  return new Promise((resolve, reject) => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      reject(new Error("La géolocalisation n'est pas disponible sur cet appareil."));
      return;
    }

    const duree = Math.max(1000, Number(dureeMs) || 10000);
    let meilleure = null;
    let termine = false;
    let veille = null;
    let minuteur = null;

    function arreter() {
      if (veille != null) arreterSuivi(veille);
      if (minuteur != null) clearTimeout(minuteur);
      veille = null;
      minuteur = null;
    }

    function echouer(message) {
      if (termine) return;
      termine = true;
      arreter();
      reject(new Error(message));
    }

    try {
      veille = suivrePosition(
        (pos) => {
          if (termine) return;
          const { latitude, longitude, accuracy } = pos.coords;
          const mesure = {
            lat: latitude,
            lng: longitude,
            accuracy: Number.isFinite(accuracy) ? accuracy : null,
          };
          // `?? Infinity` : une mesure sans `accuracy` ne doit jamais battre une
          // mesure chiffrée, même si elle arrive en premier.
          if (!meilleure || (mesure.accuracy ?? Infinity) < (meilleure.accuracy ?? Infinity)) {
            meilleure = mesure;
          }
        },
        (err) => {
          if (err?.code === 1) {
            echouer(
              'Localisation refusée. Autorisez la géolocalisation pour ce site, puis relancez le calibrage.'
            );
          }
        },
        { enableHighAccuracy: true, timeout: duree, maximumAge: 0 }
      );
    } catch (err) {
      echouer(err?.message || 'Impossible de démarrer le calibrage GPS.');
      return;
    }

    minuteur = setTimeout(() => {
      if (termine) return;
      termine = true;
      arreter();
      if (!meilleure) {
        reject(
          new Error(
            "Aucune position reçue pendant le calibrage. Sortez à l'air libre, vérifiez que la localisation du téléphone est activée, puis réessayez — ou choisissez la position sur la carte."
          )
        );
        return;
      }
      resolve(meilleure);
    }, duree);
  });
}

/**
 * @param {{ auto?: boolean }} [options] `auto: false` = ne rien demander au montage
 *   (l'écran pilote lui-même la demande).
 * @returns {{ lat: number|null, lng: number|null, position: {lat:number,lng:number}|null,
 *   loading: boolean, rechercheLongue: boolean, error: string|null, depuisCache: boolean,
 *   refuser: boolean,
 *   permission: 'granted'|'denied'|'prompt'|'inconnue', demandeRequise: boolean,
 *   gesteRequis: boolean, source: 'gps'|'manuel'|null, ageMinutes: number|null,
 *   precisionMetres: number|null, precisionFaible: boolean,
 *   precisionRefusee: boolean, precisionRefuseeMetres: number|null,
 *   avertissementPrecision: string|null, gpsMuet: boolean,
 *   relancer: () => void, choisirPosition: (lat: number, lng: number) => void,
 *   oublier: () => void }}
 */
export function useGeolocation({ auto = true } = {}) {
  const memoireInitiale = typeof window === 'undefined' ? null : lirePositionMemorisee();
  const [position, setPosition] = useState(
    memoireInitiale ? { lat: memoireInitiale.lat, lng: memoireInitiale.lng } : null
  );
  const [source, setSource] = useState(memoireInitiale?.source || null);
  const [ageMinutes, setAgeMinutes] = useState(memoireInitiale?.ageMinutes ?? null);
  // `precisionMetres` : rayon d'incertitude annoncé par le téléphone (`coords.accuracy`),
  // arrondi au mètre. Exposé à l'écran d'inscription, qui doit pouvoir dire noir sur
  // blanc « cette position peut être fausse de X mètres » : une mesure réseau reçue
  // dans un mauvais réseau dérive de plusieurs kilomètres, et c'est ce point-là qui
  // finit dans une fiche. Un point CHOISI sur la carte n'est pas une mesure : `null`,
  // jamais « 0 m » (qui laisserait croire à une exactitude parfaite).
  const [precisionMetres, setPrecisionMetres] = useState(() => {
    const brute = memoireInitiale?.accuracy;
    return brute != null && Number.isFinite(Number(brute)) ? Math.round(Number(brute)) : null;
  });
  // v57 — mesure REFUSÉE pour imprécision. `precisionRefusee` dit qu'une mesure a
  // été écartée (l'écoute, elle, continue), `precisionRefuseeMetres` garde son
  // chiffre pour que le message puisse citer « X mètres », et
  // `avertissementPrecision` porte le texte prêt à afficher aux écrans.
  const [precisionRefusee, setPrecisionRefusee] = useState(false);
  const [precisionRefuseeMetres, setPrecisionRefuseeMetres] = useState(null);
  const [avertissementPrecision, setAvertissementPrecision] = useState(null);
  // `gpsMuet` : les 20 s du délai sont écoulées sans la moindre mesure. L'écran
  // montre alors le bouton « Le GPS n'a pas répondu. Choisir sur la carte » — le
  // seul geste qui reste utile quand le ciel est masqué.
  const [gpsMuet, setGpsMuet] = useState(false);
  const [loading, setLoading] = useState(false);
  // `rechercheLongue` : l'écoute dure plus de douze secondes sans mesure. L'écran
  // peut alors dire pourquoi (ciel masqué, intérieur) au lieu de laisser tourner un
  // indicateur muet — l'écoute, elle, continue.
  const [rechercheLongue, setRechercheLongue] = useState(false);
  const [error, setError] = useState(null);
  const [depuisCache, setDepuisCache] = useState(Boolean(memoireInitiale));
  // `refuser` = refus ENREGISTRÉ par le navigateur : l'écran donne la marche à suivre.
  const [refuser, setRefuser] = useState(false);
  // `gesteRequis` = un appel a échoué faute de geste utilisateur (Safari) : on demande
  // simplement de toucher « Activer », sans parler de réglages.
  const [gesteRequis, setGesteRequis] = useState(false);
  const [permission, setPermission] = useState('inconnue');
  const [demandeRequise, setDemandeRequise] = useState(false);
  const monte = useRef(true);
  const positionRef = useRef(position);
  positionRef.current = position;
  // Origine de la position affichée : `'manuel'` interdit tout remplacement
  // automatique par une mesure GPS (l'utilisateur a choisi son point, souvent
  // parce que le GPS se trompait de quartier).
  const sourceRef = useRef(source);
  sourceRef.current = source;
  // Suivi GPS en cours (`watchPosition`) : une seule écoute à la fois, sinon deux
  // appels rapprochés (montage + retour d'autorisation) doubleraient les requêtes.
  const veilleRef = useRef(null);
  const minuteurLentRef = useRef(null);
  const precisionRef = useRef(precisionMetres);
  precisionRef.current = precisionMetres;
  // Miroir de `precisionRefusee` pour le gestionnaire d'erreurs : au moment où le
  // délai de 20 s expire, il doit savoir qu'une mesure a DÉJÀ été refusée pour
  // imprécision, afin de ne pas remplacer ce message-là par « GPS muet ».
  const precisionRefuseeRef = useRef(false);
  precisionRefuseeRef.current = precisionRefusee;
  // Nombre de mesures consécutives refusées pour imprécision. Un GPS à l'intérieur
  // peut n'annoncer que des mesures réseau, à l'infini : sans ce compteur, le
  // spinner tournerait sans fin. Après `MAX_MESURES_REFUSEES`, l'écoute est coupée
  // et l'avertissement (avec la carte) reste seul à l'écran.
  const refusRef = useRef(0);
  /** Minuteur « le GPS a eu sa chance » après une mesure refusée (voir la constante). */
  const minuteurRefusRef = useRef(null);

  /** Coupe le minuteur « la recherche prend du temps » et retombe sur l'état normal. */
  const arreterMinuteurLent = useCallback(() => {
    if (minuteurLentRef.current != null) {
      clearTimeout(minuteurLentRef.current);
      minuteurLentRef.current = null;
    }
    setRechercheLongue(false);
  }, []);

  /**
   * Arrête le suivi GPS : écran en arrière-plan, point choisi sur la carte,
   * position oubliée, ou relance. `loading` retombe — plus personne n'attend de
   * mesure, et le téléphone n'a aucune raison de garder le GPS allumé.
   */
  const arreterVeille = useCallback(() => {
    arreterSuivi(veilleRef.current);
    veilleRef.current = null;
    if (minuteurRefusRef.current != null) {
      clearTimeout(minuteurRefusRef.current);
      minuteurRefusRef.current = null;
    }
    arreterMinuteurLent();
    setLoading(false);
  }, [arreterMinuteurLent]);

  /**
   * Démarre l'écoute GPS (`watchPosition`). Avec `calibrerPositionGps`, c'est l'un
   * des deux seuls points d'appel du module — tous deux passent par `suivrePosition`.
   *
   * Pourquoi un suivi et non une photo : voir l'en-tête. L'écoute n'est ouverte
   * qu'après une décision explicite (autorisation déjà accordée) ou un geste de
   * l'utilisateur, et une seule à la fois.
   */
  const demander = useCallback(() => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setError("La géolocalisation n'est pas disponible sur cet appareil.");
      setDemandeRequise(false);
      setLoading(false);
      return;
    }
    if (veilleRef.current != null) return; // une écoute est déjà en cours

    setLoading(true);
    setError(null);
    setRechercheLongue(false);
    // Nouvelle tentative : les avertissements de la précédente ne valent plus.
    setGpsMuet(false);
    setAvertissementPrecision(null);
    setPrecisionRefusee(false);
    setPrecisionRefuseeMetres(null);
    refusRef.current = 0;
    if (minuteurRefusRef.current != null) {
      clearTimeout(minuteurRefusRef.current);
      minuteurRefusRef.current = null;
    }

    // Le GPS peut accrocher tard (10-30 s à l'extérieur). Au bout de douze
    // secondes, l'écran le DIT au lieu de laisser croire à un blocage ; l'écoute,
    // elle, continue : couper ici perdrait la mesure qui allait arriver.
    minuteurLentRef.current = setTimeout(() => {
      if (monte.current) setRechercheLongue(true);
    }, DELAI_RECHERCHE_LENTE_MS);

    try {
      veilleRef.current = suivrePosition(
        (pos) => {
          if (!monte.current) return;
          const { latitude, longitude, accuracy } = pos.coords;
          const precise = Number.isFinite(accuracy) ? Math.round(accuracy) : null;
          const precedente = positionRef.current;

          // ── v57 : contrôle de précision AVANT tout usage de la mesure ────────
          // Au-delà de 100 m, ce n'est pas un point mais un quartier : la mesure
          // est ÉCARTÉE. `enregistrerPosition` n'est pas appelé (rien n'est
          // mémorisé), la position affichée ne bouge pas, et l'écoute reste
          // OUVERTE — le vrai GPS peut encore s'accrocher et rendre, quelques
          // secondes plus tard, une mesure que l'on acceptera. On ne prive donc
          // personne de sa position : on refuse seulement de présenter celle-ci.
          if (precise != null && precise > PRECISION_MAX_METRES) {
            precisionRefuseeRef.current = true; // lu par le gestionnaire de délai
            refusRef.current += 1;
            setPrecisionRefusee(true);
            setPrecisionRefuseeMetres(precise);
            setAvertissementPrecision(messagePrecisionFaible(precise));
            setGpsMuet(false);
            // Une position VALIDE est déjà utilisable : la recherche ne bloque plus
            // l'écran, elle ne fait que s'affiner.
            if (precedente) {
              setLoading(false);
              arreterMinuteurLent();
              return;
            }
            // Aucune position, et le téléphone s'entête à répondre depuis le réseau :
            // on rend le GPS au système au bout de trois mesures, plutôt que de
            // laisser tourner un spinner qui ne mènera à rien. L'avertissement reste.
            if (refusRef.current >= MAX_MESURES_REFUSEES) {
              arreterVeille();
              return;
            }
            // Une ou deux mesures réseau, puis silence : le navigateur ne signalera
            // plus de délai (voir DELAI_RETENTE_APRES_REFUS_MS). Ce minuteur garantit
            // que le spinner s'arrête et que l'avertissement reste seul à l'écran.
            if (minuteurRefusRef.current == null) {
              minuteurRefusRef.current = setTimeout(() => {
                minuteurRefusRef.current = null;
                if (monte.current) arreterVeille();
              }, DELAI_RETENTE_APRES_REFUS_MS);
            }
            return;
          }

          // Mesure acceptée : l'avertissement de précision tombe, et le compteur
          // de refus repart de zéro.
          refusRef.current = 0;
          if (minuteurRefusRef.current != null) {
            clearTimeout(minuteurRefusRef.current);
            minuteurRefusRef.current = null;
          }
          setAvertissementPrecision(null);
          setPrecisionRefusee(false);
          setPrecisionRefuseeMetres(null);
          setGpsMuet(false);

          // Mise à jour UTILE seulement : première mesure, déplacement réel, ou
          // précision nettement meilleure (le GPS vient d'accrocher). Sans ce
          // filtre, le suivi réécrirait la position (et le stockage) à chaque
          // seconde pour des variations de quelques mètres.
          const deplacement = precedente
            ? distanceMetres(precedente, { lat: latitude, lng: longitude })
            : Infinity;
          const plusPrecis =
            precise != null &&
            (precisionRef.current == null || precise < precisionRef.current * 0.8);
          if (precedente && deplacement < DISTANCE_MAJ_METRES && !plusPrecis) {
            // Position toujours juste : l'écoute reste ouverte pour capter un
            // déplacement futur, mais on ne réécrit rien.
            setLoading(false);
            arreterMinuteurLent();
            return;
          }

          const memorisee = enregistrerPosition(latitude, longitude, 'gps', accuracy);
          setPosition({ lat: latitude, lng: longitude });
          setSource('gps');
          setAgeMinutes(memorisee?.ageMinutes ?? 0);
          setPrecisionMetres(precise);
          setDepuisCache(false);
          setRefuser(false);
          setGesteRequis(false);
          setPermission('granted');
          setDemandeRequise(false);
          setLoading(false);
          arreterMinuteurLent();
          // Plus de garde-fou « position approximative » à ce stade : une mesure
          // au-delà de 100 m est refusée AVANT ce point (voir plus haut). Ce qui
          // arrive ici est donc toujours une mesure utilisable, et une éventuelle
          // erreur antérieure (refus d'autorisation, GPS muet) est périmée.
          setError(null);
        },
        async (err) => {
          if (!monte.current) return;
          if (err?.code === 1) {
            // PERMISSION_DENIED. Deux causes très différentes, à ne pas confondre :
            // soit le refus est ENREGISTRÉ (il faut passer par les réglages du site),
            // soit le navigateur exige un geste (Safari) et l'appel automatique vient
            // d'échouer en silence — dire « refusé » serait alors un mensonge.
            arreterVeille();
            const etat = await etatPermissionGeo();
            if (!monte.current) return;
            setPermission(etat);
            if (etat === 'denied') {
              setRefuser(true);
              setGesteRequis(false);
              setError("Localisation refusée pour ce site. Aucune distance n'est affichée tant qu'elle n'est pas autorisée.");
            } else {
              setRefuser(false);
              setGesteRequis(true);
              setError("Touchez « Activer » : le navigateur doit vous demander l'autorisation avant de donner la position.");
            }
            setDemandeRequise(true);
            return;
          }
          // 2 = POSITION_UNAVAILABLE (GPS coupé), 3 = délai dépassé : rien d'inventé,
          // on le dit. L'écoute est arrêtée : la garder ouverte ne ferait qu'allumer
          // le GPS sans résultat, et l'utilisateur a deux issues à l'écran
          // (« Réessayer », « Choisir sur la carte »).
          arreterVeille();
          setGesteRequis(false);
          if (err?.code === 3) {
            // 20 s écoulées sans mesure utilisable : le GPS n'a pas répondu. L'écran
            // affiche le bouton « Le GPS n'a pas répondu. Choisir sur la carte ».
            setGpsMuet(true);
            setError(
              precisionRefuseeRef.current
                ? // Une mesure est bien arrivée, mais trop imprécise : le message
                  // utile est celui de la précision, qui cite le chiffre mesuré.
                  // `avertissementPrecision` reste donc seul affiché.
                  null
                : "Le GPS n'a pas répondu. Sortez à l'air libre, puis réessayez — ou choisissez votre position sur la carte."
            );
          } else {
            setError(
              'Localisation indisponible. Vérifiez que la localisation est activée sur le téléphone.'
            );
          }
          setDemandeRequise(true);
        },
        // v57 : haute précision (vrai GPS), 20 s pour accrocher, et `maximumAge: 0`
        // — une position mémorisée par le téléphone n'est JAMAIS resservie, même
        // vieille d'une seconde : elle ne décrit pas l'endroit où l'on est.
        { enableHighAccuracy: true, timeout: DELAI_MESURE_MS, maximumAge: 0 }
      );
    } catch (err) {
      arreterVeille();
      setError(err?.message || 'Impossible de démarrer la recherche de position.');
      setDemandeRequise(true);
    }
  }, [arreterMinuteurLent, arreterVeille]);

  /**
   * Relit l'autorisation et en tire la conduite à tenir. Appelée au montage, quand
   * le navigateur signale un changement, et au retour au premier plan (le seul moyen
   * de voir un changement sur les navigateurs sans `onchange`).
   */
  const rafraichirPermission = useCallback(async () => {
    const etat = await etatPermissionGeo();
    if (!monte.current) return etat;
    setPermission(etat);
    const decision = decisionPosition(etat);
    setDemandeRequise(decision.actionRequise);
    setRefuser(decision.refus);
    if (decision.demanderMaintenant && sourceRef.current !== 'manuel') {
      // Une position mémorisée peut être affichée tout de suite, mais elle ne doit
      // plus empêcher une mesure NEUVE (v49) : c'était cette « photo » d'il y a
      // jusqu'à cinq minutes qui donnait l'impression d'une ancienne position.
      // Exception : un point CHOISI sur la carte n'est jamais remplacé par le GPS.
      demander();
    } else if (!decision.actionRequise) {
      setGesteRequis(false);
    }
    return etat;
  }, [demander]);

  /** Point choisi par l'utilisateur sur la carte : un choix, pas une mesure. */
  const choisirPosition = useCallback((lat, lng) => {
    // Le GPS n'a plus rien à dire : l'utilisateur a désigné SON point (souvent
    // parce que la mesure tombait dans le mauvais quartier). On coupe le suivi.
    arreterVeille();
    const memorisee = enregistrerPosition(lat, lng, 'manuel');
    positionRef.current = { lat: Number(lat), lng: Number(lng) };
    sourceRef.current = 'manuel';
    setPosition({ lat: Number(lat), lng: Number(lng) });
    setSource('manuel');
    setAgeMinutes(0);
    setPrecisionMetres(null); // un choix n'est pas une mesure : aucune précision à annoncer
    // Un point CHOISI règle la question de la précision : l'avertissement et le
    // constat d'échec du GPS n'ont plus rien à dire.
    precisionRefuseeRef.current = false;
    setPrecisionRefusee(false);
    setPrecisionRefuseeMetres(null);
    setAvertissementPrecision(null);
    setGpsMuet(false);
    setDepuisCache(false);
    setGesteRequis(false);
    setDemandeRequise(false);
    setError(null);
    return memorisee;
  }, [arreterVeille]);

  /** L'utilisateur ne veut (ou ne peut) plus utiliser sa position : on l'oublie. */
  const oublier = useCallback(() => {
    arreterVeille();
    oublierPosition();
    positionRef.current = null;
    sourceRef.current = null;
    setPosition(null);
    setSource(null);
    setAgeMinutes(null);
    setPrecisionMetres(null);
    // Position oubliée : plus aucun avertissement à porter.
    precisionRefuseeRef.current = false;
    setPrecisionRefusee(false);
    setPrecisionRefuseeMetres(null);
    setAvertissementPrecision(null);
    setGpsMuet(false);
    setDepuisCache(false);
    setError(null);
  }, [arreterVeille]);

  /**
   * Force une NOUVELLE mesure GPS : vide le cache mémorisé, coupe le suivi en
   * cours puis en ouvre un neuf. Utilisé par le bouton « Actualiser ma position »
   * des écrans de liste, afin que la distance soit recalculée sur la position
   * actuelle de l'utilisateur et non sur une position datant jusqu'à 5 min.
   */
  const actualiser = useCallback(async () => {
    arreterVeille();
    oublierPosition();
    positionRef.current = null;
    sourceRef.current = null;
    setPosition(null);
    setSource(null);
    setAgeMinutes(null);
    setPrecisionMetres(null);
    precisionRefuseeRef.current = false;
    setPrecisionRefusee(false);
    setPrecisionRefuseeMetres(null);
    setAvertissementPrecision(null);
    setGpsMuet(false);
    setDepuisCache(false);
    setError(null);
    demander();
  }, [arreterVeille, demander]);

  useEffect(() => {
    monte.current = true;
    let desabonner = () => {};

    (async () => {
      // Décision du montage : autorisation connue → on agit ; demande à faire ou
      // refus enregistré → message + bouton, et AUCUN appel automatique.
      const decision = decisionPosition(await rafraichirPermission());
      if (decision.explication === 'etat_inconnu' && auto && !positionRef.current && sourceRef.current !== 'manuel') {
        // Cas `granted` : `rafraichirPermission` a déjà lancé la demande.
        // Cas `inconnue` (Safari) : on tente l'appel comme avant, sans bloquer l'écran.
        demander();
      }
      // Changement d'autorisation signalé par le navigateur (retour des réglages
      // avec « Autoriser ») : la position arrive sans autre geste de l'utilisateur.
      desabonner = await surChangementPermission((etat) => {
        if (!monte.current) return;
        setPermission(etat);
        const d = decisionPosition(etat);
        setDemandeRequise(d.actionRequise);
        setRefuser(d.refus);
        if (d.demanderMaintenant) demander();
      });
    })();

    // Retour au premier plan : dernier filet pour les navigateurs qui ne signalent
    // pas le changement d'autorisation (WebView Android, anciens Chrome) ; c'est
    // aussi là qu'on reprend une mesure FRAÎCHE. En arrière-plan, le suivi GPS est
    // coupé : un écran éteint n'a pas besoin de garder le GPS allumé.
    function surVisibilite() {
      if (document.visibilityState === 'visible') {
        rafraichirPermission();
      } else {
        arreterVeille();
      }
    }
    document.addEventListener('visibilitychange', surVisibilite);

    // Un autre écran a choisi une position (ou l'a oubliée) : on s'aligne SANS
    // rechargement, pour que distances et tri restent cohérents partout.
    const desabonnerPosition = surPosition((p) => {
      if (!monte.current) return;
      if (p) {
        // Un point CHOISI ailleurs (autre écran, carte) prime : on coupe le suivi
        // local pour qu'une mesure GPS ne vienne pas l'écraser.
        if (p.source === 'manuel') arreterVeille();
        setPosition({ lat: Number(p.lat), lng: Number(p.lng) });
        setSource(p.source);
        setAgeMinutes(p.ageMinutes ?? 0);
        setPrecisionMetres(
          p.accuracy != null && Number.isFinite(Number(p.accuracy))
            ? Math.round(Number(p.accuracy))
            : null
        );
        setDepuisCache(false);
        setError(null);
      } else {
        setPosition(null);
        setSource(null);
        setAgeMinutes(null);
        setDepuisCache(false);
      }
    });

    return () => {
      monte.current = false;
      desabonner();
      desabonnerPosition();
      document.removeEventListener('visibilitychange', surVisibilite);
      // Nettoyage SANS setState : le composant est démonté. On rend simplement le
      // GPS au téléphone (et on annule le minuteur d'indicateur).
      arreterSuivi(veilleRef.current);
      veilleRef.current = null;
      if (minuteurLentRef.current != null) clearTimeout(minuteurLentRef.current);
      minuteurLentRef.current = null;
      if (minuteurRefusRef.current != null) clearTimeout(minuteurRefusRef.current);
      minuteurRefusRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return {
    lat: position?.lat ?? null,
    lng: position?.lng ?? null,
    position,
    loading,
    rechercheLongue,
    error,
    depuisCache,
    refuser,
    permission,
    demandeRequise,
    gesteRequis,
    source,
    ageMinutes,
    precisionMetres,
    // v57 : une mesure a été REFUSÉE parce qu'elle dépassait `PRECISION_MAX_METRES`
    // (100 m). Rien n'a été enregistré. `avertissementPrecision` est le texte exact
    // à afficher (il cite le chiffre mesuré et propose « Choisir sur la carte »),
    // et `precisionRefuseeMetres` le chiffre seul, pour les écrans qui le veulent.
    precisionRefusee,
    precisionRefuseeMetres,
    avertissementPrecision,
    // v57 : le délai de 20 s est écoulé sans mesure. Les écrans affichent alors le
    // bouton « Le GPS n'a pas répondu. Choisir sur la carte ».
    gpsMuet,
    // Seuil de 500 m : au-delà, ce n'est plus « une position un peu floue », c'est
    // un point qui peut être dans un autre quartier. Depuis la v57, une mesure de ce
    // genre n'est plus enregistrée : ce garde-fou ne peut donc plus viser qu'une
    // position MÉMORISÉE avant cette règle. L'écran d'inscription s'en sert pour
    // afficher une alerte visible, avec la marche à suivre (« Placer sur la carte »).
    precisionFaible: precisionMetres != null && precisionMetres > 500,
    relancer: demander,
    actualiser,
    choisirPosition,
    oublier,
  };
}

export default useGeolocation;
