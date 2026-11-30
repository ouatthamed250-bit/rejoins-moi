// ScreenAccueil.jsx — écran d'accueil immersif, montré à la TOUTE PREMIÈRE
// ouverture de l'application (voir App.jsx).
//
// Pourquoi un écran dédié plutôt qu'une bannière plus riche dans le fil ?
//  - Il ne raconte rien de l'annuaire : il dit QUI nous sommes et à quoi sert
//    l'application (« Découvrez · Rencontrez · Avancez »). Il doit donc pouvoir
//    s'afficher même quand le serveur se réveille lentement, et ne dépendre
//    d'aucun appel réseau — d'où un composant autonome, alimenté par le thème.
//  - C'est une superposition PLEIN ÉCRAN (`fixed inset-0`, z au-dessus de la
//    navigation) : un écran de démarrage, pas une bannière posée au milieu du
//    fil. Le fil est bien chargé dessous — il est simplement recouvert, et il
//    apparaît déjà prêt quand « Commencer » fait glisser l'accueil vers le haut.
//    Le défilement du corps est verrouillé pendant ce temps (voir plus bas).
//
// Le drapeau de première visite vit dans localStorage sous la clé
// `rejoinsmoi.accueilVu` — même famille que `rejoinsmoi.installationIgnoree`
// (utils/pwa.js), pour que « vider la mémoire du téléphone » se lise au même
// endroit. Un stockage indisponible (navigation privée stricte, quota plein) ne
// doit JAMAIS bloquer l'application : au pire l'écran revient à la prochaine
// ouverture, jamais il ne retient l'utilisateur.
//
// Accessibilité : tout le texte est du vrai texte HTML (le lecteur d'écran lit
// le message, pas une image) et l'illustration est `aria-hidden`. Avec
// `prefers-reduced-motion`, l'écran disparaît d'un coup au lieu de glisser : un
// mouvement de 520 ms est exactement ce que ce réglage demande d'éviter.

import { useEffect, useRef, useState } from 'react';

import { Icon } from './Icons.jsx';

/** Clé de mémoire locale : « l'écran d'accueil a déjà été vu sur ce téléphone ». */
export const CLE_ACCUEIL_VU = 'rejoinsmoi.accueilVu';

/** Durée du glissement de sortie. Au-delà, l'écran est démonté par App.jsx. */
const DUREE_SORTIE = 520;

/**
 * Dégradé chaleureux de la maquette : orange clair en haut, jaune pâle au
 * milieu, ivoire en bas. Écrit ici plutôt que dans theme.css parce qu'il
 * n'appartient qu'à cet écran : le reste de l'application garde la rampe
 * d'en-tête (`--gradient-header`), qu'il ne faut pas modifier.
 */
const DEGRADE_ACCUEIL =
  'linear-gradient(180deg, #FFB877 0%, #FFD3A2 20%, #FFE9C6 46%, #FFF6E6 72%, #FFFCF6 100%)';

/**
 * Fondu du haut de l'illustration : elle se dissout dans le dégradé au lieu de
 * poser une bande nette au milieu de l'écran (même intention que `.fondu-entete`
 * sous la barre du haut, mais ici en masque CSS, car l'illustration est un SVG
 * posé en bas).
 */
const MASQUE_ILLUSTRATION =
  'linear-gradient(to bottom, rgba(0,0,0,0) 0%, rgba(0,0,0,0.6) 10%, rgba(0,0,0,0.95) 26%, #000 40%)';

/** L'utilisateur a-t-il demandé à réduire les animations (réglage du téléphone) ? */
function mouvementReduit() {
  try {
    return (
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    );
  } catch {
    return false;
  }
}

/** Vrai si l'écran d'accueil a déjà été vu sur cet appareil. */
export function accueilDejaVu() {
  try {
    return window.localStorage.getItem(CLE_ACCUEIL_VU) === '1';
  } catch {
    // Stockage refusé : on préfère montrer l'écran une fois de trop plutôt que
    // de laisser croire à un bug de démarrage.
    return false;
  }
}

/** Retient que l'écran d'accueil a été vu (appelé au clic sur « Commencer »). */
export function marquerAccueilVu() {
  try {
    window.localStorage.setItem(CLE_ACCUEIL_VU, '1');
  } catch {
    /* Stockage plein ou refusé : l'écran se referme quand même pour cette visite. */
  }
}

/**
 * Base de déploiement compilée par Vite (« /rejoins-moi/ » sur GitHub Pages,
 * « / » ailleurs) : sans elle, le logo serait demandé à la racine du domaine.
 */
function baseApplication() {
  try {
    return import.meta.env?.BASE_URL || '/';
  } catch {
    return '/';
  }
}


/**
 * Illustration du bas : le pont d'Abidjan au coucher du soleil (dessin SVG).
 *
 * Pourquoi un SVG dessiné plutôt qu'une photo « libre de droits » ?
 *  - Aucun fichier à télécharger : sur le réseau d'Abidjan, une photo de 200 Ko
 *    pèserait plus lourd que tout le reste de cet écran, et il faudrait la
 *    précacher (nouveau fichier dans sw.js) pour qu'elle survive hors ligne.
 *  - Les couleurs viennent de la palette (orange, ivoire, encre chaude) : la
 *    scène se fond dans le dégradé au lieu de poser une vignette étrangère.
 * Le dessin est purement décoratif (`aria-hidden`) : aucune information ne vit
 * dedans, tout ce qui compte est écrit à côté.
 */
function PontAuCoucherDuSoleil() {
  return (
    <svg
      viewBox="0 0 390 260"
      preserveAspectRatio="xMidYMax slice"
      className="block h-full w-full"
      aria-hidden="true"
      focusable="false"
    >
      <defs>
        {/* Halo du soleil : chaud au centre, transparent sur les bords. */}
        <radialGradient id="haloAccueil" cx="0.5" cy="0.5" r="0.5">
          <stop offset="0%" stopColor="#FFF0C4" stopOpacity="0.95" />
          <stop offset="55%" stopColor="#FFC98B" stopOpacity="0.5" />
          <stop offset="100%" stopColor="#FFB877" stopOpacity="0" />
        </radialGradient>
        {/* Lagune : elle s'éclaircit vers le bas et se dissout dans l'ivoire. */}
        <linearGradient id="eauAccueil" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#FFB87C" stopOpacity="0.75" />
          <stop offset="55%" stopColor="#FFD8A8" stopOpacity="0.45" />
          <stop offset="100%" stopColor="#FFFCF6" stopOpacity="0" />
        </linearGradient>
      </defs>

      {/* Ciel : soleil bas et halo. */}
      <circle cx="292" cy="88" r="64" fill="url(#haloAccueil)" />
      <circle cx="292" cy="88" r="26" fill="#FFE2B4" />

      {/* Oiseaux, très légers : ils donnent l'échelle du ciel. */}
      <g fill="none" stroke="#8C4A22" strokeWidth="1.3" strokeLinecap="round" opacity="0.35">
        <path d="M150 62q5-5 10 0q5-5 10 0" />
        <path d="M176 52q4-4 8 0q4-4 8 0" />
      </g>

      {/* Plateau : silhouettes d'immeubles derrière le pont. */}
      <g fill="#A96E3F" opacity="0.4">
        <rect x="18" y="134" width="14" height="50" rx="2" />
        <rect x="36" y="150" width="10" height="34" rx="2" />
        <rect x="50" y="120" width="18" height="64" rx="2" />
        <rect x="72" y="152" width="9" height="32" rx="2" />
        <rect x="85" y="136" width="13" height="48" rx="2" />
        <rect x="330" y="138" width="14" height="46" rx="2" />
        <rect x="348" y="122" width="16" height="62" rx="2" />
        <rect x="368" y="146" width="12" height="38" rx="2" />
      </g>

      {/* Lagune et traînée de lumière sous le soleil. */}
      <rect x="0" y="176" width="390" height="84" fill="url(#eauAccueil)" />
      <ellipse cx="292" cy="186" rx="50" ry="5" fill="#FFF3D6" opacity="0.65" />
      <rect x="248" y="192" width="88" height="3" rx="1.5" fill="#FFF3D6" opacity="0.4" />

      {/* Le pont : tablier, piles, haubans — en silhouette chaude. */}
      <g fill="none" stroke="#8C4A22" strokeLinecap="round">
        <path d="M-6 178C96 171 292 182 396 170" strokeWidth="7" opacity="0.95" />
        <path d="M118 104v76" strokeWidth="8" />
        <path d="M258 104v76" strokeWidth="8" />
        <path d="M108 128h20" strokeWidth="4" />
        <path d="M248 128h20" strokeWidth="4" />
        <g strokeWidth="1.5" opacity="0.6">
          <path d="M118 110 40 176M118 110 66 176M118 110 92 175M118 110 144 174M118 110 170 173M118 110 196 172" />
          <path d="M258 110 206 172M258 110 232 172M258 110 284 171M258 110 310 171M258 110 336 170M258 110 362 170" />
        </g>
        {/* Reflets des piles, dans l'eau. */}
        <g strokeWidth="3" opacity="0.18">
          <path d="M118 184v16M258 184v16" />
        </g>
      </g>

      {/* Palmiers au premier plan : l'Abidjan des quartiers, pas une carte postale. */}
      <g fill="none" stroke="#7C441F" strokeWidth="2.6" strokeLinecap="round" opacity="0.55">
        <path d="M18 260c3-18 7-32 16-46" />
        <path d="M34 214c-10-7-21-7-30-1M34 214c10-9 22-10 31-4M34 214c-6-11-9-22-5-32M34 214c6-9 11-19 11-29" />
        <path d="M372 260c-3-17-6-30-14-44" />
        <path d="M358 216c-10-6-20-5-28 1M358 216c9-8 21-8 28-1M358 216c-5-10-6-20-2-29M358 216c5-8 8-17 8-26" />
      </g>
    </svg>
  );
}

/**
 * Écran d'accueil (première visite).
 *
 * @param {{ onTerminer?: () => void }} props
 *   onTerminer : appelé quand l'écran a fini de se replier (ou tout de suite si
 *   les animations sont réduites). C'est App.jsx qui écrit le drapeau et démonte.
 */
export default function ScreenAccueil({ onTerminer }) {
  // `sortie` déclenche le glissement vers le haut ; c'est App.jsx qui démonte
  // l'écran une fois l'animation finie (onTerminer).
  const [sortie, setSortie] = useState(false);
  const minuteur = useRef(null);

  // L'écran recouvre tout : la page dessous ne doit pas défiler sous le doigt
  // (ni laisser apparaître le fil entre deux images de l'animation). On rend la
  // main au démontage, en restaurant la valeur d'origine — d'autres écrans
  // peuvent avoir posé leur propre verrou.
  useEffect(() => {
    const ancien = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = ancien;
      clearTimeout(minuteur.current);
    };
  }, []);

  function commencer() {
    if (sortie) return;

    // Réglage « réduire les animations » du téléphone : l'écran s'efface d'un
    // coup. 520 ms de mouvement, c'est exactement ce que ce réglage demande
    // d'éviter.
    if (mouvementReduit()) {
      onTerminer?.();
      return;
    }

    setSortie(true);
    // +60 ms de marge : le navigateur a le temps de peindre la dernière image de
    // la transition avant que React ne retire l'écran.
    minuteur.current = setTimeout(() => onTerminer?.(), DUREE_SORTIE + 60);
  }

  const logo = `${baseApplication()}icons/icon-192.png`;

  return (
    <section
      data-ecran-accueil=""
      role="dialog"
      aria-modal="true"
      aria-labelledby="titre-accueil"
      className="fixed inset-0 z-[60] isolate overflow-hidden"
      style={{
        backgroundImage: DEGRADE_ACCUEIL,
        transform: sortie ? 'translateY(-100%)' : 'translateY(0)',
        transition: `transform ${DUREE_SORTIE}ms cubic-bezier(0.4, 0, 0.2, 1)`,
        willChange: 'transform',
      }}
    >
      {/* Illustration posée en bas, fondue dans le dégradé par un masque CSS :
          le pont surgit de l'ivoire au lieu de poser une bande nette. */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 bottom-0 z-0 h-[220px] select-none sm:h-[280px]"
        style={{ WebkitMaskImage: MASQUE_ILLUSTRATION, maskImage: MASQUE_ILLUSTRATION }}
      >
        <PontAuCoucherDuSoleil />
      </div>

      {/* Contenu : logo, nom, slogan, message, puis le bouton au-dessus de
          l'illustration. `paddingBottom` réserve la hauteur du pont (et la zone
          sûre des iPhone à encoche) pour que le bouton ne le recouvre jamais. */}
      <div
        className="ecran relative z-10 flex h-full flex-col overflow-y-auto pt-10 text-center"
        style={{ paddingBottom: 'calc(240px + env(safe-area-inset-bottom, 0px))' }}
      >
        <div className="animate-fade-up flex flex-col items-center">
          <span className="flex h-20 w-20 items-center justify-center rounded-[26px] bg-white/70 p-1.5 shadow-card ring-1 ring-white/80">
            <img
              src={logo}
              alt=""
              width="68"
              height="68"
              className="h-full w-full rounded-[20px] object-cover"
            />
          </span>
          {/* Le nom de l'application est le VRAI titre de l'écran : un lecteur
              d'écran annonce « Rejoins’Moi », pas « image ». */}
          <h1
            id="titre-accueil"
            className="mt-4 font-display text-[34px] font-bold leading-none tracking-tight text-ink"
          >
            Rejoins’Moi
          </h1>
          <p className="mt-2 text-[12px] font-bold uppercase tracking-[0.16em] text-primary-dark">
            Découvrez · Rencontrez · Avancez
          </p>
          <p className="mt-4 max-w-[290px] text-[13.5px] font-normal leading-relaxed text-ink-muted">
            Bienvenue dans le digital. Rejoins’Moi vous rassemble tous.
          </p>
        </div>

        {/* Pousse le bouton en bas du bloc utile, juste au-dessus du pont. */}
        <div aria-hidden="true" className="min-h-6 flex-1" />

        {/* `btn` porte les utilitaires flex : sans lui, `.btn-primary` seul
            n'aligne pas le chevron et le pose sous le texte. */}
        <button
          type="button"
          data-bouton-commencer=""
          onClick={commencer}
          className="btn btn-primary mx-auto w-full max-w-[320px] py-4 text-base"
        >
          Commencer
          <Icon name="chevronRight" size={18} />
        </button>
      </div>
    </section>
  );
}

