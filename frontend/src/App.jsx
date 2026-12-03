// App.jsx — Point d'entrée des routes
// /                      -> Feed
// /recherche             -> Search
// /etablissement/:id     -> EstablishmentProfile
// /artisan/:id           -> ArtisanProfile (profil public d'un artisan, 26/11)
// /pharmacies-cliniques  -> PharmaciesCliniques
// /inscription           -> RegisterEstablishment
// /jobs                  -> Jobs (offres de boulot + demandes de main-d'œuvre, ajout du 29/09)
// /main-doeuvre          -> JobBoard
// /messages              -> Messages
// /profil                -> Profile
// /connexion             -> Login
// /mentions-legales      -> MentionsLegales
// /admin                 -> Admin (back-office)
// /agent                 -> AgentApp (espace agent de terrain, plein écran)
//
// Organisation :
//  - <AuthProvider> enveloppe tout (profil + jeton accessibles partout via useAuth).
//  - <BrowserRouter> est ici (et non dans main.jsx) pour que les tests puissent
//    monter <App /> avec un <MemoryRouter> s'ils le souhaitent. Son `basename`
//    suit la base de déploiement (voir basenameApp) pour que l'app fonctionne
//    aussi dans un sous-dossier, comme GitHub Pages (/rejoins-moi/).
//  - <Structure /> gère la barre du haut / bas de page commune. Le profil
//    établissement est en plein écran (pas de bottom nav) : c'est une « fiche »
//    qu'on partage, elle doit ressembler à une page, pas à un onglet.
//  - <InstallAppButton /> (ajout PWA du 29/09) flotte au-dessus de la bottom nav
//    pour proposer l'installation de l'app sur l'écran d'accueil.
//  - <MiseAJourPWA /> (16/11, revu en v53) affiche le bandeau « Une nouvelle
//    version est disponible. » avec les boutons « Recharger » et une croix, dès
//    qu'un service worker plus récent prend la main (`controllerchange`). Sans
//    lui, un téléphone qui gardait l'app ouverte continuait d'afficher
//    l'ancienne version pendant des jours (localisation GPS et fiche nettoyée
//    invisibles), alors que le déploiement était bien en ligne : le worker
//    changeait, la page restait en mémoire. Il est monté ici, hors des routes,
//    pour couvrir aussi les écrans plein écran (fiche établissement, /admin).
//  - <AssistantBot /> (26/11) est la FAQ interactive : une bulle flottante qui
//    ouvre les réponses écrites de config/faq.js. Montée elle aussi hors des
//    routes (donc sur toutes les pages, sauf le back-office), elle ne fait aucun
//    appel réseau et se pose sur la hauteur mesurée du bloc du bas.
//  - <NavigationDepuisNotification /> (29/11) écoute le service worker : quand
//    l'utilisateur touche une notification push, le worker ramène l'app au premier
//    plan et envoie `{ type: 'NAVIGATE', url }`. Ce composant traduit ce message
//    en `navigate(url)` : on arrive sur /messages sans recharger la page (avant,
//    `client.navigate()` relançait toute l'app et l'écran restait figé).

import { BrowserRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { lazy, Suspense, useCallback, useEffect, useState } from 'react';
import { AuthProvider } from './context/AuthContext.jsx';

import BottomNav from './components/BottomNav.jsx';
import TopBar from './components/TopBar.jsx';
import InfoBanner from './components/InfoBanner.jsx';
import InstallAppButton from './components/InstallAppButton.jsx';
import MiseAJourPWA from './components/MiseAJourPWA.jsx';
import ErrorBoundary from './components/ErrorBoundary.jsx';
import AssistantBot from './components/AssistantBot.jsx';
// Écran d'accueil immersif (29/11, revu v59) : montré à CHAQUE DÉMARRAGE À FROID
// sur « / » — première visite, ou app rouverte après avoir été tuée dans les
// applications récentes — mais jamais sur un simple rechargement (dégradé
// chaleureux, logo, slogan, message de bienvenue, pont d'Abidjan au coucher du
// soleil, bouton « Commencer »). Composant autonome, sans appel réseau : il
// s'affiche même quand le fil attend encore l'API.
import ScreenAccueil, { accueilDejaVu, marquerAccueilVu } from './components/ScreenAccueil.jsx';
import { useAuth } from './hooks/useAuth.js';

import Feed from './pages/Feed.jsx';
import Search from './pages/Search.jsx';

const EstablishmentProfile = lazy(() => import('./pages/EstablishmentProfile.jsx'));
// Profil artisan (26/11) : la fiche derrière les cartes « Artisans mis en avant ».
// Chargée à la demande comme les autres fiches — la page d'accueil n'a pas à
// payer ce code tant que personne n'a cliqué sur une carte.
const ArtisanProfile = lazy(() => import('./pages/ArtisanProfile.jsx'));
const PharmaciesCliniques = lazy(() => import('./pages/PharmaciesCliniques.jsx'));
const RegisterEstablishment = lazy(() => import('./pages/RegisterEstablishment.jsx'));
const JobBoard = lazy(() => import('./pages/JobBoard.jsx'));
const Jobs = lazy(() => import('./pages/Jobs.jsx'));
const Messages = lazy(() => import('./pages/Messages.jsx'));
const Profile = lazy(() => import('./pages/Profile.jsx'));
const Login = lazy(() => import('./pages/Login.jsx'));
const Admin = lazy(() => import('./pages/Admin.jsx'));
// Espace agent de terrain : son propre jeton, sa propre feuille de route. Chargé à
// la demande — les clients n'ouvrent jamais cette page, inutile de la livrer.
const AgentApp = lazy(() => import('./pages/AgentApp.jsx'));
const MentionsLegales = lazy(() => import('./pages/MentionsLegales.jsx'));
const NotFound = lazy(() => import('./pages/NotFound.jsx'));

/** Routes affichées en plein écran : ni TopBar ni BottomNav. */
const ROUTES_PLEIN_ECRAN = [/^\/etablissement\//, /^\/admin\/?$/, /^\/agent\/?$/];

/**
 * Routes où l'assistant virtuel n'est pas monté : le BACK-OFFICE. C'est un outil
 * interne (tableaux, densité) qui a sa propre coquille et ses propres actions ;
 * une bulle d'aide y masquerait des boutons. Partout ailleurs — y compris la
 * fiche établissement, en plein écran, où la question « comment vous contacter »
 * se pose vraiment — l'assistant reste disponible. Sa position est calculée sur
 * la hauteur MESURÉE du bloc du bas (voir components/AssistantBot.jsx).
 */
const ROUTES_SANS_ASSISTANT = [/^\/admin\/?$/, /^\/agent\/?$/];

/**
 * Base de déploiement de l'app, telle que Vite l'a compilée :
 *  - « / » à la racine d'un domaine (Vercel, Netlify, serveur mutualisé) ;
 *  - « /rejoins-moi/ » si l'app est dans un sous-dossier (GitHub Pages).
 * L'option `base` de Vite ne réécrit que les URL des fichiers (JS, CSS,
 * manifeste, service worker) : React Router, lui, compare le chemin de la barre
 * d'adresse à ses routes et a donc besoin du même préfixe via `basename`. Sans
 * lui, « /rejoins-moi/profil » ne correspondrait à aucune route et la route de
 * secours renverrait tout le monde à la racine du domaine.
 * Hors build Vite (essai hors navigateur), on retombe sur « / ».
 */
function basenameApp() {
  let base = '/';
  try {
    base = import.meta.env?.BASE_URL || '/';
  } catch {
    base = '/';
  }
  // React Router attend « /rejoins-moi » (sans barre finale) ; « / » reste « / ».
  return base.replace(/\/+$/, '') || '/';
}

export default function App() {
  return (
    <AuthProvider>
      <BrowserRouter basename={basenameApp()}>
        <ErrorBoundary>
          <Structure />
        </ErrorBoundary>
      </BrowserRouter>
    </AuthProvider>
  );
}

function Structure() {
  const { pathname } = useLocation();
  const { modeDemo } = useAuth();
  const pleinEcran = ROUTES_PLEIN_ECRAN.some((rx) => rx.test(pathname));
  const sansAssistant = ROUTES_SANS_ASSISTANT.some((rx) => rx.test(pathname));

  /**
   * Écran d'accueil immersif : décidé UNE SEULE FOIS, au montage (v59).
   *
   *  - Il n'apparaît que si l'application s'ouvre sur « / » ET si CETTE SESSION ne
   *    l'a pas encore vu (`rejoinsmoi.accueilVu` dans sessionStorage, voir
   *    ScreenAccueil.jsx). Un lien profond (/etablissement/…, /messages) n'est
   *    donc jamais retardé par un écran de bienvenue qu'il n'a pas demandé.
   *  - Pourquoi une mémoire de SESSION et pas définitive : sessionStorage est
   *    effacé quand la fenêtre de l'app est détruite. L'écran revient donc à
   *    chaque démarrage à froid (app tuée dans les applications récentes, ou
   *    première visite), et reste absent sur un rechargement (F5), sur une
   *    navigation interne, et quand on revient depuis l'arrière-plan — l'app
   *    n'ayant pas été fermée, sa session est toujours là.
   *  - Le drapeau n'est PAS conditionné à la connexion : un visiteur non connecté
   *    ne doit pas voir l'écran deux fois dans la même session, et un habitué qui
   *    consulte l'annuaire sans compte garde le même comportement que les autres.
   */
  const [accueilVisible, setAccueilVisible] = useState(
    () => pathname === '/' && !accueilDejaVu()
  );

  /** Ferme l'écran pour de bon : drapeau écrit, puis démontage. */
  const fermerAccueil = useCallback(() => {
    marquerAccueilVu();
    setAccueilVisible(false);
  }, []);

  /**
   * L'utilisateur a quitté « / » sans appuyer sur « Commencer » (navigation du
   * bas, lien, retour). L'écran ne doit pas réapparaître au retour : c'est une
   * bienvenue, pas un péage. On retient donc qu'il l'a vu.
   */
  useEffect(() => {
    if (!accueilVisible || pathname === '/') return;
    fermerAccueil();
  }, [accueilVisible, pathname, fermerAccueil]);


  // Conteneur général : VOLONTAIREMENT sans fond opaque (v2 du 30/09). L'ivoire
  // vient du `body` et le motif « traits fins » des pages se place DERRIÈRE le
  // contenu (z-index négatif) : un fond blanc ici le masquerait.
  return (
    <div className="min-h-full">
      {/* Navigation demandée par une notification push : aucun rendu, seulement
          un écouteur du service worker (voir NavigationDepuisNotification). */}
      <NavigationDepuisNotification />

      {/* Bandeau « nouvelle version » : premier enfant, hors du flux visuel (fixed).
          Il doit pouvoir apparaître au-dessus de n'importe quel écran, y compris la
          fiche établissement qui n'a ni barre du haut ni navigation basse. */}
      <MiseAJourPWA />

      {/* Écran d'accueil immersif (29/11) : superposition plein écran (z-[60]),
          montée avant la barre du haut pour qu'elle recouvre l'en-tête dès la
          première image — aucune bande de fil ne dépasse pendant le chargement.
          Au clic sur « Commencer », il glisse vers le haut et se démonte : la
          barre du haut et le fil apparaissent déjà en place, sans rechargement. */}
      {accueilVisible && pathname === '/' && <ScreenAccueil onTerminer={fermerAccueil} />}

      {modeDemo && (
        <div className="ecran pt-2">
          <InfoBanner variante="demo" titre="Mode démonstration">
            Le serveur est injoignable : vous consultez des données d’exemple. Rien ne sera enregistré.
          </InfoBanner>
        </div>
      )}

      {!pleinEcran && <TopBar />}

      <main className="pb-4">
        {/* Invitation d'installation (PWA) : DANS LE FLUX, en tête du contenu.
            Elle était auparavant flottante au-dessus de la navigation basse, où
            elle recouvrait une carte de résultat sur /recherche (correctif du
            16/11). Ici elle pousse le contenu au lieu de le masquer, et reste
            visible dès le premier écran. */}
        {!pleinEcran && <InstallAppButton />}
        <Suspense fallback={<div className="ecran py-8 text-center text-ink-muted">Chargement…</div>}>
          <Routes>

            <Route path="/" element={<Feed />} />
            <Route path="/recherche" element={<Search />} />
            <Route path="/etablissement/:id" element={<EstablishmentProfile />} />
            {/* Profil public d'un artisan (26/11) : PAS en plein écran — c'est une
                fiche qu'on consulte au fil d'une liste, la barre du haut et la
                navigation basse restent donc en place. */}
            <Route path="/artisan/:id" element={<ArtisanProfile />} />
            <Route path="/pharmacies-cliniques" element={<PharmaciesCliniques />} />
            <Route path="/inscription" element={<RegisterEstablishment />} />
            <Route path="/jobs" element={<Jobs />} />
            <Route path="/main-doeuvre" element={<JobBoard />} />
            <Route path="/messages" element={<Messages />} />
            <Route path="/profil" element={<Profile />} />
            <Route path="/connexion" element={<Login />} />
            {/* Page « Mentions légales » (bloc G) : données collectées, ce qui est public,
                et suppression/correction par WhatsApp — accessible depuis le profil, la
                connexion et le menu principal. */}
            <Route path="/mentions-legales" element={<MentionsLegales />} />
            {/* Back-office : écran plein écran, jeton admin distinct du compte utilisateur. */}
            <Route path="/admin" element={<Admin />} />
            {/* Espace agent de terrain : plein écran, sans navigation publique ni
                assistant. Un agent en tournée doit voir son service et son bouton
                « Inscrire un commerce », rien d'autre. */}
            <Route path="/agent" element={<AgentApp />} />
            {/* Toute route inconnue affiche la page 404. */}
            <Route path="*" element={<NotFound />} />
          </Routes>
        </Suspense>
      </main>

      {!pleinEcran && <BottomNav />}

      {/* Assistant virtuel (26/11) : monté HORS des routes, en dernier, pour
          qu'il flotte au-dessus de tout le contenu de n'importe quelle page.
          Il lit config/faq.js en dur — aucun appel réseau — et se pose sur la
          hauteur mesurée du bloc du bas, jamais sur une valeur devinée. */}
      {!sansAssistant && <AssistantBot />}
    </div>
  );
}

/**
 * Traduit en navigation React le message envoyé par le service worker quand
 * l'utilisateur touche une notification push.
 *
 * Pourquoi ce détour : `client.navigate()` (utilisé jusqu'à la v48 dans sw.js)
 * rechargeait la page entière — l'app restait figée le temps du démarrage, puis
 * arrivait sur /messages. Ici, l'application est déjà en mémoire : un simple
 * `navigate` change d'écran en une frame. Le worker, lui, s'occupe du focus et de
 * l'URL (voir notificationclick) ; ce composant ne fait QUE router.
 */
function NavigationDepuisNotification() {
  const navigate = useNavigate();

  useEffect(() => {
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return undefined;

    function surMessage(event) {
      const donnees = event.data;
      if (!donnees || donnees.type !== 'NAVIGATE') return;
      const chemin = cheminDeNavigation(donnees.url);
      if (chemin) navigate(chemin);
    }

    navigator.serviceWorker.addEventListener('message', surMessage);
    return () => navigator.serviceWorker.removeEventListener('message', surMessage);
  }, [navigate]);

  return null;
}

/**
 * Chemin exploitable par React Router à partir de ce que le worker envoie.
 *
 * Le worker actuel envoie déjà « /messages » (relatif à la base de déploiement).
 * Par sécurité — ancien worker encore actif, URL absolue — on accepte aussi une
 * URL complète de la même origine, et on retire le préfixe « /rejoins-moi » :
 * `navigate('/rejoins-moi/messages')` ne correspondrait à aucune route, puisque
 * le routeur applique déjà son `basename`. Une URL d'un autre site est refusée.
 */
function cheminDeNavigation(cible) {
  const brut = String(cible || '').trim();
  if (!brut) return null;

  let chemin = brut;
  try {
    if (/^https?:\/\//i.test(brut)) {
      const url = new URL(brut);
      if (url.origin !== window.location.origin) return null;
      chemin = url.pathname;
    }
  } catch {
    return null;
  }

  const base = String(import.meta.env?.BASE_URL || '/').replace(/\/+$/, '');
  if (base && (chemin === base || chemin.startsWith(`${base}/`))) {
    chemin = chemin.slice(base.length) || '/';
  }
  if (!chemin.startsWith('/')) chemin = `/${chemin}`;
  return chemin;
}

/** Réexport pratique pour les tests. */
export { Structure, NavigationDepuisNotification, cheminDeNavigation };

