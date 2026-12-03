// ScreenAccueil.jsx — écran d'accueil immersif, montré à CHAQUE DÉMARRAGE À
// FROID de l'application : première ouverture, et toute réouverture après que
// l'app a été tuée dans les applications récentes (voir App.jsx).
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
// v55 — l'entrée est devenue une petite histoire (les détails d'animation sont
// dans la section « ÉCRAN D'ACCUEIL ANIMÉ » de src/styles/theme.css) :
//   1. un point GPS apparaît au centre de l'écran et tourne sur lui-même 1 s ;
//   2. il monte se fixer au centre du logo « R » ;
//   3. le logo jaillit à l'instant du contact ;
//   4. le nom et le slogan arrivent en fondu, le drapeau glisse sous le logo.
// Le point part du centre de l'ÉCRAN et doit atterrir sur le centre du LOGO :
// cet écart dépend de la taille de l'écran (téléphone court, tablette, desktop),
// d'où une mesure unique au montage (`getBoundingClientRect`) qui alimente deux
// variables CSS (`--accueil-dx` / `--accueil-dy`). Aucune valeur n'est écrite en
// dur, et il n'y a aucun calcul par image : le trajet est une simple animation
// CSS, que le navigateur peut jouer sur le compositeur.
//
// La photo de fond (public/fond-accueil.jpg, le pont d'Abidjan au coucher du
// soleil) pèse 105 Ko après compression (1,6 Mo à la source) : elle est servie
// par la règle « cache d'abord » du service worker dès la première ouverture,
// donc elle n'est PAS dans le précache — inutile de retarder l'installation de
// l'app pour une image qui ne sert qu'une fois. Si elle tarde ou manque, le
// dégradé chaleureux de la section reste visible dessous : jamais d'écran blanc.
//
// Le drapeau de démarrage vit dans sessionStorage sous la clé
// `rejoinsmoi.accueilVu`. Pourquoi sessionStorage et non localStorage (v59) ?
//  - sessionStorage est attaché à l'ONGLET (à la fenêtre de l'app installée), pas
//    au téléphone : il survit à un simple rechargement (F5), à une navigation
//    interne et à un passage en arrière-plan, mais il est effacé dès que la
//    fenêtre est détruite. L'écran suit donc exactement la règle voulue : un
//    démarrage à froid le montre, un rafraîchissement ou un retour depuis les
//    applications récentes ne le remontre pas.
//  - Avec localStorage, l'écran ne revenait PLUS JAMAIS après la toute première
//    visite, même des mois plus tard : ce n'était pas un écran de démarrage mais
//    un écran d'installation.
// Même famille de nommage que `rejoinsmoi.installationIgnoree` (utils/pwa.js),
// pour que « vider la mémoire du téléphone » se lise au même endroit. Un stockage
// indisponible (navigation privée stricte, quota plein) ne doit JAMAIS bloquer
// l'application : au pire l'écran revient à l'ouverture suivante, jamais il ne
// retient l'utilisateur.
//
// Accessibilité : tout le texte est du vrai texte HTML (le lecteur d'écran lit
// le message, pas une image) ; la photo, le point GPS et le drapeau sont
// `aria-hidden` (décoratifs). Avec `prefers-reduced-motion`, l'entrée animée est
// supprimée par le CSS (tout est visible tout de suite, sans point GPS) et
// l'écran disparaît d'un coup au lieu de glisser : un mouvement de 520 ms est
// exactement ce que ce réglage demande d'éviter.

import { useEffect, useLayoutEffect, useRef, useState } from 'react';

import { Icon } from './Icons.jsx';

/**
 * Clé de mémoire de session : « l'écran d'accueil a déjà été vu dans cette
 * fenêtre de l'application ». Effacée par le navigateur à la fermeture de
 * l'onglet / de l'app installée (voir le commentaire en tête de fichier).
 */
export const CLE_ACCUEIL_VU = 'rejoinsmoi.accueilVu';

/** Durée du glissement de sortie. Au-delà, l'écran est démonté par App.jsx. */
const DUREE_SORTIE = 520;

/**
 * Dégradé chaleureux de la maquette : orange clair en haut, jaune pâle au
 * milieu, ivoire en bas. Il ne se voit plus qu'en REPLIS, sous la photo (le
 * temps qu'elle arrive, ou si elle manque) — mais c'est lui qui garantit qu'un
 * premier lancement hors ligne ne montre jamais un écran blanc. Écrit ici plutôt
 * que dans theme.css parce qu'il n'appartient qu'à cet écran : le reste de
 * l'application garde la rampe d'en-tête (`--gradient-header`), qu'il ne faut
 * pas modifier.
 */
const DEGRADE_ACCUEIL =
  'linear-gradient(180deg, #FFB877 0%, #FFD3A2 20%, #FFE9C6 46%, #FFF6E6 72%, #FFFCF6 100%)';

/**
 * Photo de fond : le pont d'Abidjan au coucher du soleil.
 *
 * Elle vit dans `public/` (servie telle quelle, sans hachage) et se référence
 * donc à la main avec la base de déploiement : sur GitHub Pages l'application
 * est dans `/rejoins-moi/`, et un chemin en dur `/fond-accueil.jpg` renverrait
 * une 404.
 */
const PHOTO_ACCUEIL = 'fond-accueil.jpg';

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

/**
 * Vrai si l'écran d'accueil a déjà été vu DANS CETTE SESSION (cet onglet, cette
 * fenêtre d'app installée).
 *
 * `sessionStorage` et non `localStorage` : c'est ce qui distingue un rechargement
 * (F5, la session survit → pas d'animation) d'un démarrage à froid (l'app a été
 * tuée, la session est neuve → animation).
 */
export function accueilDejaVu() {
  try {
    return window.sessionStorage.getItem(CLE_ACCUEIL_VU) === '1';
  } catch {
    // Stockage refusé : on préfère montrer l'écran une fois de trop plutôt que
    // de laisser croire à un bug de démarrage.
    return false;
  }
}

/**
 * Retient que l'écran d'accueil a été vu pour cette session (appelé au clic sur
 * « Commencer », ou dès que l'utilisateur quitte « / » sans cliquer).
 */
export function marquerAccueilVu() {
  try {
    window.sessionStorage.setItem(CLE_ACCUEIL_VU, '1');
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
 * Drapeau de la Côte d'Ivoire : trois bandes verticales — orange, blanc, vert.
 *
 * Pourquoi un SVG inline plutôt qu'un emoji 🇨🇮 ou une image ?
 *  - l'emoji drapeau n'est pas rendu sur toutes les versions d'Android (il
 *    retombe sur un rectangle contenant « CI ») : un drapeau qui dépend du
 *    clavier du téléphone n'est pas un drapeau ;
 *  - une image de plus, c'est une requête de plus sur le premier écran.
 * Trois rectangles, quelques centaines d'octets de balisage, couleurs
 * officielles (orange #FF8200, vert #009E60). Purement décoratif : le pays n'a
 * pas besoin d'être annoncé par un lecteur d'écran, le slogan porte le message.
 */
function DrapeauCoteDIvoire() {
  return (
    <span className="accueil-drapeau inline-flex h-[20px] w-[30px] overflow-hidden rounded-[3px] shadow-[0_3px_10px_rgba(60,20,0,0.35)] ring-1 ring-white/70">
      <svg viewBox="0 0 30 20" className="h-full w-full" aria-hidden="true" focusable="false">
        <rect width="10" height="20" fill="#FF8200" />
        <rect x="10" width="10" height="20" fill="#FFFFFF" />
        <rect x="20" width="10" height="20" fill="#009E60" />
      </svg>
    </span>
  );
}

/**
 * Écran d'accueil (démarrage à froid).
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

  // Écart entre le centre de l'écran (d'où part le point GPS) et le centre du
  // logo (où il doit se fixer), en pixels. Valeur de repli volontairement
  // générique (`-220px`, le haut d'un téléphone courant) : si la mesure échoue,
  // le point vise encore à peu près juste au lieu de traverser l'écran de biais.
  const [trajet, setTrajet] = useState({ dx: 0, dy: -220 });
  const blocLogo = useRef(null);

  // La photo n'est révélée qu'une fois réellement téléchargée (voir plus bas) :
  // sur un premier lancement à Abidjan, elle peut arriver plusieurs secondes
  // après le texte. Tant qu'elle n'est pas là, l'écran garde son dégradé crème,
  // et les voiles restent éteints — un voile brun sur du crème donnerait un fond
  // terne, exactement ce qu'on veut éviter.
  const [photoPrete, setPhotoPrete] = useState(false);
  const imageFond = useRef(null);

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

  // Mesure du trajet du point GPS — une seule fois, avant la première peinture
  // (`useLayoutEffect`), pour que le point démarre déjà avec la bonne cible.
  // On mesure la BOÎTE du logo (`.accueil-bloc-logo`), pas l'image : l'image est
  // animée en `scale`, et un rectangle mesuré pendant le rebond serait faux.
  // Le `resize` ne rejoue pas l'animation (elle est déjà partie), il corrige la
  // cible si la fenêtre change de taille pendant les deux secondes d'entrée.
  useLayoutEffect(() => {
    if (mouvementReduit()) return undefined;

    function mesurer() {
      const boite = blocLogo.current?.getBoundingClientRect();
      if (!boite || !boite.width) return;
      setTrajet({
        dx: Math.round(boite.left + boite.width / 2 - window.innerWidth / 2),
        dy: Math.round(boite.top + boite.height / 2 - window.innerHeight / 2),
      });
    }

    mesurer();
    window.addEventListener('resize', mesurer);
    return () => window.removeEventListener('resize', mesurer);
  }, []);

  // Photo déjà en cache (deuxième visite, ou service worker) : le navigateur a
  // pu la charger avant que `onLoad` ne soit branché. Un contrôle au montage
  // évite de rester sur l'écran crème alors que la scène est prête.
  useEffect(() => {
    if (imageFond.current?.complete && imageFond.current.naturalWidth > 0) {
      setPhotoPrete(true);
    }
  }, []);

  /** Replie l'écran vers le haut (ou tout de suite si les animations sont réduites). */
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
  const adressePhoto = `${baseApplication()}${PHOTO_ACCUEIL}`;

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
        // Le point GPS part du centre de l'écran : ces deux variables portent
        // l'écart mesuré jusqu'à son centre logo (voir l'effet plus haut).
        '--accueil-dx': `${trajet.dx}px`,
        '--accueil-dy': `${trajet.dy}px`,
      }}
    >
      {/* 1. La photo, plein cadre. C'est une vraie `<img>` et non un
          `background-image` : elle porte un `onLoad`, donc elle n'apparaît
          qu'une fois téléchargée, en fondu. Le dégradé de la section reste
          dessous : si l'image manque, l'écran est crème, jamais blanc. */}
      <img
        ref={imageFond}
        src={adressePhoto}
        alt=""
        decoding="async"
        onLoad={() => setPhotoPrete(true)}
        className={`accueil-photo absolute inset-0 z-0 h-full w-full object-cover object-[center_62%] sm:object-[center_58%] ${
          photoPrete ? 'accueil-photo--prete' : ''
        }`}
      />

      {/* 2. Les voiles de lisibilité : crème en haut (titre foncé), brun sombre
          en bas (le bouton orange se détache de l'eau orange). Ils suivent la
          photo : éteints tant qu'elle n'est pas là. */}
      <div
        aria-hidden="true"
        className={`accueil-voiles absolute inset-0 z-0 ${photoPrete ? 'accueil-voiles--prets' : ''}`}
      />

      {/* 3. Le point GPS. Il vit dans son propre calque plein écran, au-dessus du
          contenu (z-30) : il traverse ainsi le nom et le slogan sans être rogné
          par un parent, et sans jamais gêner un clic (`pointer-events-none`). */}
      <div aria-hidden="true" className="pointer-events-none absolute inset-0 z-30">
        <span className="accueil-point">
          <Icon name="mapPin" size={17} strokeWidth={2.4} />
        </span>
      </div>

      {/* 4. Le contenu. `overflow-y-auto` : sur un très petit écran (ou avec un
          zoom de police), le bloc défile au lieu d'écraser le bouton. */}
      <div className="relative z-10 flex h-full flex-col overflow-y-auto text-center">
        <div className="mx-auto flex w-full max-w-[420px] flex-1 flex-col items-center px-6 pt-[calc(30px+env(safe-area-inset-top,0px))] sm:justify-center sm:pb-10">
          {/* La boîte mesurée par le point GPS : elle ne bouge pas, c'est
              l'image qu'elle contient qui rebondit. */}
          <div ref={blocLogo} className="accueil-bloc-logo">
            <span className="accueil-logo flex h-24 w-24 items-center justify-center rounded-[30px] bg-white/85 p-2 shadow-[0_18px_45px_rgba(120,50,0,0.3)] ring-1 ring-white/90">
              {/* `bg-primary-light` : le temps que l'icône arrive (premier
                  lancement, réseau froid), on voit sa couleur, pas un carré
                  blanc vide. */}
              <img
                src={logo}
                alt=""
                width="80"
                height="80"
                className="h-full w-full rounded-[22px] bg-primary-light object-cover"
              />
            </span>
            {/* Le drapeau est posé en ABSOLU sous le logo : s'il participait au
                flux, la boîte mesurée grandirait de sa hauteur et le point GPS
                viserait 15 px trop bas. Le centrage est porté par ce parent,
                l'animation par le drapeau lui-même (deux `transform` distincts). */}
            <span className="pointer-events-none absolute -bottom-[34px] left-1/2 -translate-x-1/2">
              <DrapeauCoteDIvoire />
            </span>
          </div>

          {/* Le nom de l'application est le VRAI titre de l'écran : un lecteur
              d'écran annonce « Rejoins’Moi », pas « image ». */}
          <h1
            id="titre-accueil"
            className="accueil-titre mt-12 font-display text-[34px] font-bold leading-none tracking-tight text-ink"
          >
            Rejoins’Moi
          </h1>
          <p className="accueil-slogan mt-2 text-[13px] font-bold uppercase tracking-[0.16em] text-primary-dark [text-shadow:0_1px_0_rgba(255,255,255,0.6)]">
            Découvrez · Rencontrez · Avancez
          </p>
          <p className="accueil-message mt-4 max-w-[290px] text-[13.5px] font-normal leading-relaxed text-ink-muted">
            Bienvenue dans le digital. Rejoins’Moi vous rassemble tous.
          </p>
        </div>

        {/* `btn` porte les utilitaires flex : sans lui, `.btn-primary` seul
            n'aligne pas le chevron et le pose sous le texte. */}
        <div className="mx-auto w-full max-w-[420px] shrink-0 px-6 pb-[calc(28px+env(safe-area-inset-bottom,0px))]">
          <button
            type="button"
            data-bouton-commencer=""
            onClick={commencer}
            className="accueil-cta btn btn-primary w-full py-4 text-base"
          >
            Commencer
            <Icon name="chevronRight" size={18} />
          </button>
        </div>
      </div>
    </section>
  );
}
