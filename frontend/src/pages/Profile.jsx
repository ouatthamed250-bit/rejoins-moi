// Profile.jsx — Profil de l'utilisateur connecté (écran complémentaire).
//
// Rôle : permettre à un ouvrier/artisan de compléter son profil (métier, segment,
// quartier), d'atteindre ses favoris et ses besoins publiés, et de se déconnecter.
//
// Décisions :
//  - Consultable sans compte, mais on invite alors à se connecter pour retrouver
//    ses favoris sur un autre appareil.
//  - Le segment « journalier » vs « spécialisé » est modifiable ici : c'est lui qui
//    conditionne la variante de gratuité du premier contact (§2).
//  - Les favoris sont affichés depuis l'état local (profil.favoris) : aucune requête
//    supplémentaire n'est nécessaire.
//  - « Mes visites » (ajout du 17/11) suit la même logique, mais le carnet ne
//    contient que des IDENTIFIANTS : nom et photo de chaque fiche sont relus auprès
//    de l'API (voir l'effet `chargerFichesVisites`). Ce carnet est PRIVÉ.

import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';

import EmptyState from '../components/EmptyState.jsx';
import InfoBanner from '../components/InfoBanner.jsx';
import PhotoUploadField from '../components/PhotoUploadField.jsx';
import { Icon } from '../components/Icons.jsx';
import { api } from '../utils/api/client.js';
import { useAuth } from '../hooks/useAuth.js';
import { formatFcfa, formatTelephone, initiales } from '../utils/format.js';
import { METIERS, ETABLISSEMENTS_DEMO } from '../data/demoData.js';
import { TEXTE_DONNEES, LIEN_DONNEES } from '../config/legal.js';
import { estSansPublicite } from '../config/categories.js';
import { forcerMiseAJourApplication, versionApplication } from '../utils/pwa.js';

const FORMULAIRE_VIDE = {
  // Photo de profil (ajout du 16/11) : elle était affichée depuis le début
  // (en-tête de /profil, barre du haut, annuaire des artisans) mais AUCUN écran
  // ne permettait de la choisir — l'avatar restait donc toujours aux initiales.
  photoProfil: '',
  prenom: '',
  nom: '',
  metier: '',
  segment: 'specialise',
  quartier: '',
  commune: '',
  // Capacités du compte unifié (ajout du 29/09) : ce sont elles qui décident si
  // l'utilisateur est trouvable comme artisan et s'il reçoit les annonces.
  estArtisan: false,
  chercheTravail: true,
  // Consentement de contact (prompt 7) : tant qu'il est faux, l'annuaire ne sert
  // jamais le numéro de l'artisan. C'est un choix explicite, révocable à tout moment.
  contactPublic: false,
};

/**
 * Carte compacte d'une fiche, partagée par « Mes favoris » et « Mes visites » :
 * une seule définition, donc un rendu identique dans les deux sections.
 * L'image préfère l'URL servie par l'API (`photoDevantureUrl`) et retombe sur la
 * photo des données de démonstration.
 */
function CarteFicheListe({ fiche }) {
  const lieu = [fiche.quartier, fiche.commune].filter(Boolean).join(', ');
  return (
    <Link to={`/etablissement/${fiche.id}`} className="carte flex items-center gap-3 p-2">
      <img
        src={fiche.photoDevantureUrl || fiche.photoDevanture}
        alt={fiche.nom}
        loading="lazy"
        decoding="async"
        className="h-12 w-12 rounded-md object-cover"
      />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-bold text-ink">{fiche.nom}</span>
        <span className="block text-[11px] text-ink-muted">{lieu || 'Adresse non précisée'}</span>
      </span>
      <Icon name="chevronRight" size={18} className="text-ink-muted" />
    </Link>
  );
}

/**
 * Pourquoi ce bouton ici : c'est le profil qu'un utilisateur ouvre quand « l'app
 * fait n'importe quoi » (photos anciennes, boutons absents). Le geste habituel —
 * désinstaller puis réinstaller — efface l'installation, l'invitation et les
 * réglages du navigateur pour la même application. Un clic suffit.
 *
 * v54 : la recette n'est plus recopiée dans ce fichier. Elle vit dans
 * utils/pwa.js (`forcerMiseAJourApplication`, la même que le bandeau et le menu),
 * avec en plus le paramètre `?maj=<horodatage>` qui empêche le cache HTTP de
 * GitHub Pages de resservir l'ancien `index.html` après le rechargement. Ici, on
 * ajoute la seule chose qui manquait : une confirmation AVANT de recharger.
 */

/** Message de confirmation : dit ce qui part, ce qui reste, et ce qui se perd. */
const CONFIRMATION_MAJ =
  'Forcer la mise à jour ?\n\n' +
  'L’application va effacer ses fichiers en cache et se recharger : c’est ce qui ' +
  'règle un écran figé sur une ancienne version.\n\n' +
  'Vos données (compte, favoris, visites, annonces publiées) restent sur le ' +
  'serveur et ne bougent pas. Seul un formulaire en cours de saisie serait perdu.';

export default function Profile() {
  const navigate = useNavigate();
  const { profil, connecte, estDemo, deconnexion, mettreAJourProfil, supprimerMonCompte, favoris, visites } = useAuth();
  const [edition, setEdition] = useState(false);
  const [formulaire, setFormulaire] = useState(FORMULAIRE_VIDE);
  const [message, setMessage] = useState('');
  /** « Forcer la mise à jour » en cours : le libellé se verrouille le temps du rechargement. */
  const [majEnCours, setMajEnCours] = useState(false);
  /** Version réellement installée sur CE téléphone (« v54 »), telle que le service
   *  worker ACTIF la déclare (il répond `VERSION`, voir utils/pwa.js et sw.js).
   *  C'est la seule preuve de ce que l'appareil exécute, et c'est ce qu'un
   *  utilisateur doit pouvoir lire au support. `null` = pas encore lue (worker
   *  inactif, navigation privée, ou réinstallation en cours juste après un
   *  rechargement forcé). */
  const [versionApp, setVersionApp] = useState(null);
  const [mesBesoins, setMesBesoins] = useState([]);
  // ── « Mes visites » (privé, ajout du 17/11) ──
  // Le compte ne stocke que des IDENTIFIANTS : nom et photo sont relus fiche par
  // fiche. Un carnet réel contient quelques fiches, pas des centaines ; les fiches
  // de démonstration sont résolues localement, sans appel réseau.
  const [fichesVisites, setFichesVisites] = useState([]);
  const [chargementVisites, setChargementVisites] = useState(false);
  // ── Droit à l'effacement (20/11) ──
  // La fenêtre de confirmation est LOCALE à cet écran : rien n'est envoyé tant que
  // le mot de passe n'a pas été saisi, et un échec (mot de passe faux) laisse la
  // session intacte. `suppressionEnCours` verrouille le bouton pour éviter un
  // double envoi sur réseau lent.
  const [suppressionOuverte, setSuppressionOuverte] = useState(false);
  const [motDePasseSuppression, setMotDePasseSuppression] = useState('');
  const [erreurSuppression, setErreurSuppression] = useState('');
  const [suppressionEnCours, setSuppressionEnCours] = useState(false);
  // ── Mode 100 % gratuit (20/11) ──
  // « Cette semaine » : deux compteurs LUS sur la fiche du propriétaire (aucun
  // calcul local, aucune estimation). Et la liste d'attente « Je veux être mis en
  // avant », qui enregistre la demande côté serveur (POST /users/mise-en-avant).
  const [statsFiche, setStatsFiche] = useState(null);
  const [miseEnAvant, setMiseEnAvant] = useState({
    chargement: false,
    message: '',
    erreur: '',
    deja: false,
  });

  /**
   * Version installée, lue quand le profil s'ouvre — et réessayée tant que le
   * worker n'a pas repris la main.
   *
   * Pourquoi insister : après « Forcer la mise à jour » (worker désinscrit, caches
   * vidés), la page revient SANS worker et sans cache — la première lecture
   * répondrait « inconnue » alors que la réinstallation est déjà en cours. Six
   * essais espacés de 1,5 s couvrent un réseau lent, sans jamais bloquer l'écran :
   * la carte s'affiche tout de suite, la version se remplit après.
   * `controllerchange` couvre le cas normal (worker déjà en train de prendre la main).
   */
  useEffect(() => {
    let vivant = true;
    let attente = null;
    let essais = 0;

    const lire = async () => {
      const version = await versionApplication();
      if (!vivant) return;
      if (version) {
        setVersionApp(version);
        return;
      }
      essais += 1;
      if (essais < 6) attente = setTimeout(lire, 1500);
    };

    const surChangementDeWorker = () => {
      if (vivant) lire();
    };
    const serviceWorker = navigator?.serviceWorker;
    lire();
    serviceWorker?.addEventListener?.('controllerchange', surChangementDeWorker);

    return () => {
      vivant = false;
      if (attente) clearTimeout(attente);
      serviceWorker?.removeEventListener?.('controllerchange', surChangementDeWorker);
    };
  }, []);

  useEffect(() => {
    if (!profil) return;
    setFormulaire({
      photoProfil: profil.photoProfil || '',
      prenom: profil.prenom || '',
      nom: profil.nom || '',
      metier: profil.metier || '',
      segment: profil.segment || 'specialise',
      quartier: profil.quartier || '',
      commune: profil.commune || '',
      estArtisan: Boolean(profil.estArtisan),
      chercheTravail: profil.chercheTravail !== false,
      contactPublic: Boolean(profil.contactPublic),
    });
  }, [profil]);

  // Besoins publiés par l'utilisateur connecté (encart non critique).
  useEffect(() => {
    let annule = false;
    async function chargerMesBesoins() {
      if (!connecte || estDemo || !profil?.id) return;
      try {
        const reponse = await api.get('/jobs?limit=50');
        if (annule) return;
        setMesBesoins(
          (reponse.items || []).filter((j) => String(j.posteParUserId || '') === String(profil.id))
        );
      } catch {
        /* silencieux */
      }
    }
    chargerMesBesoins();
    return () => {
      annule = true;
    };
  }, [connecte, estDemo, profil?.id]);

  // Résolution des fiches visitées : le carnet ne contient que des identifiants.
  // Les plus récentes d'abord (on ajoute en fin de tableau côté serveur).
  useEffect(() => {
    let annule = false;
    async function chargerFichesVisites() {
      const ids = visites.slice(-30).reverse();
      if (ids.length === 0) {
        setFichesVisites([]);
        return;
      }
      setChargementVisites(true);
      const fiches = await Promise.all(
        ids.map(async (unId) => {
          const demonstration = ETABLISSEMENTS_DEMO.find((e) => String(e.id) === String(unId));
          if (demonstration) return demonstration;
          try {
            const reponse = await api.get(`/establishments/${unId}`);
            return reponse.etablissement || null;
          } catch {
            // Fiche retirée, ou API endormie : on n'affiche pas de trou dans la liste.
            return null;
          }
        })
      );
      if (annule) return;
      setFichesVisites(fiches.filter(Boolean));
      setChargementVisites(false);
    }
    chargerFichesVisites();
    return () => {
      annule = true;
    };
  }, [visites]);

  // Compteurs de MA fiche (« Cette semaine ») : relus auprès de l'API, jamais
  // devinés. Une fiche retirée (ou une API endormie) laisse simplement la carte
  // masquée — on n'affiche pas de chiffres faux.
  useEffect(() => {
    if (!profil?.etablissementId) {
      setStatsFiche(null);
      return undefined;
    }
    let annule = false;
    api
      .get(`/establishments/${profil.etablissementId}`)
      .then((reponse) => {
        if (!annule) setStatsFiche(reponse.etablissement || null);
      })
      .catch(() => {
        if (!annule) setStatsFiche(null);
      });
    return () => {
      annule = true;
    };
  }, [profil?.etablissementId]);

  /** Enregistre « Je veux être mis en avant » (gratuit : aucun paiement). */
  async function demanderMiseEnAvant() {
    if (miseEnAvant.chargement) return;
    setMiseEnAvant((prec) => ({ ...prec, chargement: true, erreur: '', message: '' }));
    try {
      const reponse = await api.post('/users/mise-en-avant', {
        etablissementId: profil?.etablissementId || undefined,
      });
      setMiseEnAvant({
        chargement: false,
        message: reponse?.message || 'Votre demande a bien été enregistrée.',
        erreur: '',
        deja: Boolean(reponse?.dejaDemande),
      });
    } catch (err) {
      setMiseEnAvant({
        chargement: false,
        message: '',
        erreur: err?.message || 'Demande impossible pour le moment. Réessayez.',
        deja: false,
      });
    }
  }

  async function enregistrer(evt) {
    evt.preventDefault();
    setMessage('');
    try {
      // `photoProfil` part avec le reste du formulaire : PATCH /users/me le contrôle
      // (data-URI JPEG ≤ 300 Ko ou URL http(s)) et renvoie le profil à jour, que
      // AuthContext mémorise — l'avatar change donc sans rechargement.
      await mettreAJourProfil({ ...formulaire, photoProfil: formulaire.photoProfil || '' });
      setEdition(false);
      setMessage('Profil mis à jour.');
    } catch (err) {
      setMessage(err?.message || 'Mise à jour impossible pour le moment.');
    }
  }

  /**
   * Bouton de secours « Forcer la mise à jour » (v54).
   *
   * Confirmation AVANT d'agir : le rechargement est irréversible pour la page en
   * cours (une saisie non enregistrée serait perdue). Le texte annonce aussi ce
   * qui NE bouge pas — les données du compte — pour que le geste ne fasse pas
   * peur : c'est exactement ce que redoutent les utilisateurs (« je vais perdre
   * mes annonces ? »), et c'est faux.
   */
  function lancerMiseAJour() {
    if (typeof window === 'undefined') return;
    if (!window.confirm(CONFIRMATION_MAJ)) return;
    setMajEnCours(true);
    forcerMiseAJourApplication();
  }

  /** Ouvre la confirmation d'effacement (champs remis à zéro à chaque ouverture). */
  function ouvrirSuppression() {
    setMotDePasseSuppression('');
    setErreurSuppression('');
    setSuppressionOuverte(true);
  }

  /** Ferme la fenêtre — interdit pendant l'envoi (on ne masque pas une requête en cours). */
  function fermerSuppression() {
    if (suppressionEnCours) return;
    setSuppressionOuverte(false);
    setMotDePasseSuppression('');
    setErreurSuppression('');
  }

  /**
   * Confirme l'effacement : le MOT DE PASSE est la preuve que c'est bien le
   * titulaire (un téléphone prêté ne suffit pas à effacer un compte).
   *
   * En cas de succès, AuthContext nous a déconnectés : on repart vers l'accueil
   * avec un message de confirmation. En cas d'échec, la fenêtre reste ouverte avec
   * l'erreur du serveur : rien n'a été supprimé, la session continue.
   */
  async function confirmerSuppression(evt) {
    evt.preventDefault();
    if (!motDePasseSuppression || suppressionEnCours) return;
    setSuppressionEnCours(true);
    setErreurSuppression('');
    try {
      await supprimerMonCompte(motDePasseSuppression);
      setSuppressionOuverte(false);
      // Message court : le détail (ce qui est conservé) est déjà annoncé dans la zone
      // DANGER du profil, et un bandeau d'accueil de 5 lignes ne se lit pas.
      navigate('/', {
        replace: true,
        state: {
          message:
            'Votre compte a été supprimé. Vos avis restent en ligne sous le nom « Utilisateur supprimé ».',
        },
      });
    } catch (err) {
      setErreurSuppression(err?.message || 'Suppression impossible pour le moment. Réessayez.');
      setSuppressionEnCours(false);
    }
  }

  if (!connecte) {
    return (
      <div className="ecran py-6">
        <EmptyState
          icone="user"
          titre="Votre profil Rejoins’Moi"
          description="Connectez-vous avec votre numéro de téléphone pour enregistrer vos favoris, publier un besoin ou inscrire votre établissement."
          action={{ libelle: 'Se connecter', onClick: () => navigate('/connexion', { state: { depuis: '/profil' } }) }}
          // Le profil, c'est « chez soi » : la maison en filigrane, pas un cadenas.
          illustration="maison"
        />
        <div className="mt-4 flex flex-col gap-2">
          <button type="button" className="btn-ghost w-full text-sm" onClick={() => navigate('/main-doeuvre')}>
            <Icon name="briefcase" size={18} />
            Voir les besoins de main-d’œuvre
          </button>
          <button type="button" className="btn-ghost w-full text-sm" onClick={() => navigate('/pharmacies-cliniques')}>
            <Icon name="pharmacy" size={18} />
            Pharmacies & Cliniques
          </button>
        </div>

        {/* Secours « mise à jour » (17/11). Aussi pour les comptes déconnectés : un
            téléphone bloqué sur une vieille version l'est avant même de se connecter,
            et c'est l'écran qu'on ouvre quand « l'app ne ressemble plus à rien ». */}
        <div className="mt-5 text-center">
          <button
            type="button"
            disabled={majEnCours}
            onClick={lancerMiseAJour}
            className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-ink-muted underline transition active:scale-95 disabled:opacity-60"
          >
            <Icon name="refresh" size={14} className="text-primary" />
            {majEnCours ? 'Mise à jour en cours…' : 'Problème d’affichage ? Forcer la mise à jour'}
          </button>
        </div>
      </div>
    );
  }

  const etablissementsFavoris = ETABLISSEMENTS_DEMO.filter((e) => favoris.includes(String(e.id)));
  // Lieu public / culte (prompt 6) : jamais de mise en avant, gratuite ou non.
  // On lit la fiche chargée pour « Cette semaine » (`statsFiche`), qui porte la
  // catégorie ET la sous-catégorie ; tant qu'elle n'est pas là, la carte reste
  // affichée et le serveur tranche (il refuse, avec un message clair).
  const sansPublicite = Boolean(
    statsFiche &&
      estSansPublicite({
        categorie: statsFiche.categorie,
        sousCategorie: statsFiche.sousCategorie,
        sousCategorieSlug: statsFiche.sousCategorieSlug,
      })
  );
  // Compte unifié : le libellé se déduit des CAPACITÉS, pas d'un type de compte.
  const libelleType = [
    profil.estArtisan ? `Artisan · ${profil.metier || 'métier à préciser'}` : null,
    profil.chercheTravail ? 'Cherche du travail' : null,
    'Peut employer (publier une offre ou un besoin)',
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <div className="ecran py-3">
      {/* En-tête du profil */}
      <section className="carte flex items-center gap-3 p-4">
        <span className="flex h-16 w-16 shrink-0 items-center justify-center overflow-hidden rounded-full bg-primary/10 text-lg font-bold text-primary">
          {profil.photoProfil ? (
            <img src={profil.photoProfil} alt={profil.nomComplet} className="h-full w-full object-cover" />
          ) : (
            initiales(profil.nomComplet || 'Utilisateur')
          )}
        </span>
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-lg font-bold text-ink">{profil.nomComplet || 'Mon profil'}</h1>
          <p className="text-xs font-semibold text-ink-muted">{formatTelephone(profil.telephone)}</p>
          <p className="mt-0.5 text-[11px] text-ink-muted">
            {libelleType}
            {profil.segment === 'journalier' ? ' · journalier' : ''}
          </p>
        </div>
        <button type="button" className="btn-ghost px-3 py-2 text-xs" onClick={() => setEdition((v) => !v)}>
          {edition ? 'Annuler' : 'Modifier'}
        </button>
      </section>

      {/* Mon établissement (16/11) : le gérant n'avait AUCUN chemin vers sa propre
          fiche depuis son profil — il devait retrouver sa boutique dans le fil.
          La carte n'apparaît que si le compte est rattaché à une fiche
          (`profil.etablissementId`), et mène directement à l'écran de gestion. */}
      {profil.etablissementId && (
        <section className="carte mt-3 flex items-center gap-3 border-l-4 border-l-primary p-3">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary">
            <Icon name="store" size={20} />
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-sm font-bold text-ink">Mon établissement</p>
            <p className="text-[11px] leading-snug text-ink-muted">
              Modifier le nom, la description, les horaires, les photos — ou fermer temporairement.
            </p>
          </div>
          <Link
            to={`/etablissement/${profil.etablissementId}`}
            className="bouton-principal shrink-0 px-3 py-2 text-xs"
          >
            Gérer
          </Link>
        </section>
      )}

      {/* MODE 100 % GRATUIT (20/11) : l'abonnement payant n'est plus proposé — ni ici,
          ni sur la page Jobs. À la place, deux cartes utiles :
            • « Cette semaine » pour le propriétaire d'une fiche (compteurs réels) ;
            • la liste d'attente « Je veux être mis en avant », qui enregistre l'intérêt
              pour les futures options de visibilité (aucun paiement, aucun débit). */}
      {profil.etablissementId && (
        <section className="carte mt-3 p-3">
          <p className="flex items-center gap-2 text-sm font-bold text-ink">
            <Icon name="chart" size={16} className="text-primary" />
            Cette semaine
          </p>
          <div className="mt-2 grid grid-cols-2 gap-2">
            <div className="rounded-md border border-line bg-soft px-3 py-2">
              <p className="text-lg font-bold text-ink">
                {statsFiche ? Number(statsFiche.compteurVisites) || 0 : '—'}
              </p>
              <p className="text-[11px] font-semibold text-ink-muted">Visites de la fiche</p>
            </div>
            <div className="rounded-md border border-line bg-soft px-3 py-2">
              <p className="text-lg font-bold text-ink">
                {statsFiche ? Number(statsFiche.compteurUtilisateurs) || 0 : '—'}
              </p>
              <p className="text-[11px] font-semibold text-ink-muted">Clics vers votre contact</p>
            </div>
          </div>
          <p className="mt-1 text-[10px] leading-snug text-ink-muted">
            Compteurs de votre fiche, mis à jour à chaque visite ou clic. Privé : vous seul les voyez.
          </p>
        </section>
      )}

      {sansPublicite ? (
        <section className="carte mt-3 p-3">
          <p className="flex items-center gap-2 text-sm font-bold text-ink">
            <Icon name="shield" size={16} className="text-primary" />
            Pas de mise en avant
          </p>
          <p className="mt-1 text-[11px] leading-snug text-ink-muted">
            Votre fiche est un lieu public ou un lieu de culte : elle reste visible dans les
            résultats, mais n’est jamais mise en avant — aucune mise en avant ne vous sera
            proposée.
          </p>
        </section>
      ) : (
        <section className="carte mt-3 p-3">
          <p className="flex items-center gap-2 text-sm font-bold text-ink">
            <Icon name="star" size={16} className="text-primary" />
            Être mis en avant
          </p>
          <p className="mt-1 text-[11px] leading-snug text-ink-muted">
            Laissez votre demande : elle est enregistrée dès maintenant. Vous serez informé dès
            qu’une mise en avant sera disponible.
          </p>
        <button
          type="button"
          className="btn-ghost mt-2 w-full text-xs"
          onClick={demanderMiseEnAvant}
          disabled={miseEnAvant.chargement || miseEnAvant.deja}
        >
          <Icon name="star" size={15} />
          {miseEnAvant.chargement
            ? 'Enregistrement…'
            : miseEnAvant.deja
              ? 'Demande déjà enregistrée'
              : 'Je veux être mis en avant'}
        </button>
        {miseEnAvant.message && (
          <p className="mt-2 rounded-md border border-health/40 bg-health-light px-2 py-1.5 text-[11px] font-semibold text-health-dark">
            {miseEnAvant.message}
          </p>
        )}
        {miseEnAvant.erreur && (
          <p className="mt-2 rounded-md border border-danger/40 bg-danger/10 px-2 py-1.5 text-[11px] font-semibold text-danger">
            {miseEnAvant.erreur}
          </p>
        )}
        </section>
      )}

      {message && !edition && (
        <InfoBanner variante="succes" className="mt-3" action={{ libelle: 'OK', onClick: () => setMessage('') }}>
          {message}
        </InfoBanner>
      )}

      {estDemo && (
        <InfoBanner variante="demo" titre="Compte de démonstration" className="mt-3">
          Ce profil n’existe pas côté serveur : les modifications ne sont pas conservées.
        </InfoBanner>
      )}
      {message && (
        <InfoBanner variante="succes" className="mt-3" action={{ libelle: 'OK', onClick: () => setMessage('') }}>
          {message}
        </InfoBanner>
      )}

      {/* Portefeuille : solde interne utilisé pour les mises en relation (§2) */}
      <section className="carte mt-3 flex items-center gap-3 p-3">
        <span className="flex h-10 w-10 items-center justify-center rounded-full bg-primary/10 text-primary">
          <Icon name="wallet" size={20} />
        </span>
        <div className="flex-1">
          <p className="text-xs font-semibold text-ink-muted">Solde de mise en relation</p>
          <p className="text-base font-bold text-ink">{formatFcfa(profil.solde || 0)}</p>
        </div>
        <button type="button" className="bouton-principal px-3 py-2 text-xs" onClick={() => navigate('/main-doeuvre')}>
          Débloquer un contact
        </button>
      </section>

      {edition && (
        <form onSubmit={enregistrer} className="carte mt-3 flex flex-col gap-3 p-4">
          {/* Photo de profil : AVANT l'identité, parce que c'est la première chose
              que voient les clients (avis, annuaire, barre du haut). Facultative et
              compressée sous 300 Ko par PhotoUploadField (plafond serveur identique). */}
          <PhotoUploadField
            label="Ma photo de profil"
            indication="Elle apparaît sur vos avis et dans l’annuaire. Facultative."
            value={formulaire.photoProfil || ''}
            onChange={(dataUri) => setFormulaire((prec) => ({ ...prec, photoProfil: dataUri }))}
            requis={false}
            libellePlusTard="Ajouter plus tard"
          />

          <div className="grid grid-cols-2 gap-2">
            <label className="block">
              <span className="mb-1 block text-xs font-bold text-ink">Prénom</span>
              <input
                value={formulaire.prenom}
                onChange={(e) => setFormulaire({ ...formulaire, prenom: e.target.value })}
                className="w-full rounded-md border border-line px-3 py-2 text-sm outline-none focus:border-primary"
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-xs font-bold text-ink">Nom</span>
              <input
                value={formulaire.nom}
                onChange={(e) => setFormulaire({ ...formulaire, nom: e.target.value })}
                className="w-full rounded-md border border-line px-3 py-2 text-sm outline-none focus:border-primary"
              />
            </label>
          </div>

          <label className="block">
            <span className="mb-1 block text-xs font-bold text-ink">Métier (artisan / ouvrier)</span>
            <select
              value={formulaire.metier}
              onChange={(e) => setFormulaire({ ...formulaire, metier: e.target.value })}
              className="w-full rounded-md border border-line bg-white px-3 py-2 text-sm font-semibold outline-none focus:border-primary"
            >
              <option value="">Non renseigné</option>
              {METIERS.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
          </label>

          <fieldset>
            <legend className="mb-1 text-xs font-bold text-ink">Type de travail recherché</legend>
            <div className="flex gap-2">
              {[
                { cle: 'specialise', libelle: 'Missions spécialisées' },
                { cle: 'journalier', libelle: 'Journalier' },
              ].map((s) => (
                <button
                  key={s.cle}
                  type="button"
                  onClick={() => setFormulaire({ ...formulaire, segment: s.cle })}
                  className={`flex-1 rounded-md border px-3 py-2 text-xs font-bold transition ${
                    formulaire.segment === s.cle ? 'border-primary bg-primary/10 text-primary-dark' : 'border-line'
                  }`}
                >
                  {s.libelle}
                </button>
              ))}
            </div>
            <p className="mt-1 text-[11px] text-ink-muted">
              En tant que journalier, votre premier contact sur une mission d’une journée s’affiche
              en un clic.
            </p>
          </fieldset>

          <div className="grid grid-cols-2 gap-2">
            <label className="block">
              <span className="mb-1 block text-xs font-bold text-ink">Quartier</span>
              <input
                value={formulaire.quartier}
                onChange={(e) => setFormulaire({ ...formulaire, quartier: e.target.value })}
                className="w-full rounded-md border border-line px-3 py-2 text-sm outline-none focus:border-primary"
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-xs font-bold text-ink">Commune</span>
              <input
                value={formulaire.commune}
                onChange={(e) => setFormulaire({ ...formulaire, commune: e.target.value })}
                className="w-full rounded-md border border-line px-3 py-2 text-sm outline-none focus:border-primary"
              />
            </label>
          </div>

          <fieldset className="rounded-md border border-line p-2.5">
            <legend className="px-1 text-[10px] font-bold uppercase tracking-wide text-ink-muted">
              Ce que je fais avec ce compte
            </legend>
            <label className="flex items-start gap-2 py-1 text-xs font-semibold text-ink">
              <input
                type="checkbox"
                checked={formulaire.estArtisan}
                onChange={(e) => setFormulaire((prec) => ({ ...prec, estArtisan: e.target.checked }))}
                className="mt-0.5 h-4 w-4 accent-primary"
              />
              <span>
                Je propose mes services (artisan / prestataire)
                <span className="block text-[10px] font-normal text-ink-muted">
                  Mon profil apparaît dans l’annuaire des artisans et dans le feed.
                </span>
              </span>
            </label>
            <label className="flex items-start gap-2 py-1 text-xs font-semibold text-ink">
              <input
                type="checkbox"
                checked={formulaire.chercheTravail}
                onChange={(e) =>
                  setFormulaire((prec) => ({ ...prec, chercheTravail: e.target.checked }))
                }
                className="mt-0.5 h-4 w-4 accent-primary"
              />
              <span>
                Je cherche du travail
                <span className="block text-[10px] font-normal text-ink-muted">
                  Je parcours les offres de boulot et les demandes de mon quartier.
                </span>
              </span>
            </label>
            <label className="flex items-start gap-2 py-1 text-xs font-semibold text-ink">
              <input
                type="checkbox"
                checked={formulaire.contactPublic}
                onChange={(e) =>
                  setFormulaire((prec) => ({ ...prec, contactPublic: e.target.checked }))
                }
                className="mt-0.5 h-4 w-4 accent-primary"
              />
              <span>
                J’accepte que mon numéro de téléphone soit visible par tous les utilisateurs de Rejoins’Moi
                <span className="block text-[10px] font-normal text-ink-muted">
                  Coché : les boutons Appeler et WhatsApp apparaissent sur ma carte artisan. Décoché : mon
                  numéro reste masqué et passe par la demande de contact.
                </span>
              </span>
            </label>
            <p className="pt-1 text-[10px] font-normal normal-case text-ink-muted">
              Un seul compte suffit : publier une offre ou un besoin est ouvert à tout le monde.
            </p>
          </fieldset>

          <button type="submit" className="bouton-principal w-full">
            Enregistrer
          </button>
        </form>
      )}

      {/* Favoris */}
      <section className="mt-4">
        <h2 className="mb-2 text-sm font-bold text-ink">Mes favoris ({favoris.length})</h2>
        {etablissementsFavoris.length === 0 ? (
          <p className="text-xs text-ink-muted">
            Touchez le bouton d’action d’une fiche pour ajouter un établissement à vos favoris.
          </p>
        ) : (
          <ul className="flex flex-col gap-2">
            {etablissementsFavoris.map((e) => (
              <li key={e.id}>
                <CarteFicheListe fiche={e} />
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* Mes visites (privé) — juste après les favoris : deux carnets personnels
          voisins. Le libellé et la phrase d'aide rappellent que ces fiches ne sont
          visibles que par l'utilisateur, pour ne pas le laisser croire qu'il
          « note » publiquement un établissement. */}
      <section className="mt-4">
        <h2 className="mb-1 text-sm font-bold text-ink">Mes visites ({visites.length})</h2>
        <p className="mb-2 text-[11px] text-ink-muted">
          Carnet privé : ces fiches ne sont visibles que par vous.
        </p>
        {chargementVisites ? (
          <p className="text-xs text-ink-muted">Chargement de vos fiches…</p>
        ) : visites.length === 0 ? (
          <p className="text-xs text-ink-muted">
            Vous n’avez pas encore marqué d’établissement comme visité.
          </p>
        ) : fichesVisites.length === 0 ? (
          <p className="text-xs text-ink-muted">
            Vos fiches visitées sont momentanément indisponibles (réseau lent). Elles
            réapparaîtront au prochain chargement.
          </p>
        ) : (
          <ul className="flex flex-col gap-2">
            {fichesVisites.map((e) => (
              <li key={e.id}>
                <CarteFicheListe fiche={e} />
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* Mes besoins publiés */}
      <section className="mt-4">
        <h2 className="mb-2 text-sm font-bold text-ink">Mes besoins publiés ({mesBesoins.length})</h2>
        {mesBesoins.length === 0 ? (
          <button
            type="button"
            className="btn-ghost w-full text-sm"
            onClick={() => navigate('/main-doeuvre?mode=poster')}
          >
            <Icon name="plus" size={18} />
            Poster un besoin
          </button>
        ) : (
          <ul className="flex flex-col gap-2">
            {mesBesoins.map((j) => (
              <li key={j.id} className="carte p-3">
                <p className="text-sm font-bold text-ink">{j.metier}</p>
                <p className="text-[11px] text-ink-muted">{j.description}</p>
                <p className="mt-1 text-[11px] font-semibold text-primary">
                  {j.nombreDeblocages} déblocage{j.nombreDeblocages > 1 ? 's' : ''} · statut {j.statut}
                </p>
              </li>
            ))}
          </ul>
        )}
      </section>

      <div className="mt-5 flex flex-col gap-2">
        <button type="button" className="btn-ghost w-full text-sm" onClick={() => navigate('/inscription')}>
          <Icon name="store" size={18} />
          Inscrire un établissement
        </button>
        <button
          type="button"
          className="btn w-full bg-red-50 text-sm text-danger"
          onClick={() => {
            deconnexion();
            navigate('/');
          }}
        >
          <Icon name="close" size={18} />
          Se déconnecter
        </button>
      </div>

      {/* Droit à l'effacement (20/11) — zone DANGER, volontairement séparée de la
          déconnexion : la déconnexion est réversible, l'effacement ne l'est pas.
          On annonce d'abord CE QUI PART et CE QUI RESTE (dépôts/abonnements payés
          conservés pour la comptabilité, sans donnée personnelle) : la personne doit
          comprendre avant de cliquer, pas découvrir après.
          Masquée en mode démonstration : ce profil n'existe que sur ce téléphone.
          `estDemo` est déjà déduit de `profil.demo` par AuthContext. */}
      {!estDemo && (
        <section className="mt-4 rounded-md border border-red-200 bg-red-50/60 p-3">
          <h2 className="text-sm font-bold text-danger">Supprimer mon compte</h2>
          <p className="mt-1 text-[11px] leading-snug text-ink-muted">
            Efface votre nom, votre numéro, votre photo, vos favoris, vos visites et
            votre mot de passe. Vos avis restent en ligne, signés «&nbsp;Utilisateur
            supprimé&nbsp;» (ils informent encore les autres). Les fiches d'établissement
            que vous avez créées sont supprimées ; celles que vous avez seulement
            revendiquées restent en ligne, sans votre nom. Vos dépôts et abonnements
            déjà payés sont conservés pour la comptabilité, sans votre nom.
          </p>
          <button
            type="button"
            className="btn mt-2 w-full bg-white text-sm text-danger"
            onClick={ouvrirSuppression}
          >
            <Icon name="close" size={18} />
            Supprimer définitivement mon compte
          </button>
        </section>
      )}

      {/* Confirmation par MOT DE PASSE. Une feuille en bas d'écran (même motif que
          components/ChoisirPosition.jsx) : elle se ferme d'un clic à côté, mais
          jamais pendant l'envoi. */}
      {suppressionOuverte && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 animate-pop-in"
          role="presentation"
          onClick={fermerSuppression}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="titre-suppression"
            className="w-full max-w-[480px] rounded-t-xl bg-white p-4 pb-[calc(1rem+env(safe-area-inset-bottom))] shadow-lg"
            onClick={(evt) => evt.stopPropagation()}
          >
            <h2 id="titre-suppression" className="text-base font-bold text-ink">
              Confirmer la suppression
            </h2>
            <p className="mt-1 text-xs leading-snug text-ink-muted">
              Saisissez votre mot de passe pour prouver que c'est bien vous. Votre compte
              sera effacé immédiatement et vous serez déconnecté.
            </p>
            <form onSubmit={confirmerSuppression} className="mt-3 flex flex-col gap-2">
              <label className="block text-[11px] font-semibold text-ink" htmlFor="mot-de-passe-suppression">
                Mot de passe
                <input
                  id="mot-de-passe-suppression"
                  type="password"
                  autoComplete="current-password"
                  value={motDePasseSuppression}
                  onChange={(evt) => setMotDePasseSuppression(evt.target.value)}
                  className="mt-1 w-full rounded-md border border-line px-3 py-2 text-sm outline-none focus:border-primary"
                  autoFocus
                  disabled={suppressionEnCours}
                />
              </label>
              {erreurSuppression && (
                <p role="alert" className="text-[11px] font-semibold text-danger">
                  {erreurSuppression}
                </p>
              )}
              <div className="mt-1 flex gap-2">
                <button
                  type="button"
                  className="btn-ghost flex-1 text-sm"
                  onClick={fermerSuppression}
                  disabled={suppressionEnCours}
                >
                  Annuler
                </button>
                <button
                  type="submit"
                  className="btn flex-1 bg-danger text-sm text-white"
                  disabled={suppressionEnCours || !motDePasseSuppression}
                >
                  {suppressionEnCours ? 'Suppression…' : 'Supprimer'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Suppression / correction des données (bloc G) : un VRAI moyen de contact, et
          non plus « depuis l'onglet Messages » (cet écran ne permet rien de tel).
          Le numéro et le lien viennent de config/legal.js : une seule source. */}
      <p className="mt-4 text-center text-[11px] leading-snug text-ink-muted">
        <a
          className="font-semibold text-primary underline"
          href={LIEN_DONNEES}
          target="_blank"
          rel="noopener noreferrer"
        >
          {TEXTE_DONNEES}
        </a>
        .{' '}
        <Link to="/mentions-legales" className="font-semibold text-primary underline">
          Mentions légales
        </Link>
      </p>

      {/* APPLICATION (v54) : ligne « Version de l'application » + bouton « Forcer la
          mise à jour ». Tout en bas, après les mentions légales : ce n'est pas une
          fonction du quotidien, c'est la porte de sortie quand un téléphone s'entête
          sur une vieille version (app installée avant le bandeau, Safari iOS qui ne
          signale pas le nouveau worker). Remplace le lien souligné du 17/11, désormais
          accompagné de la version RÉELLE de l'appareil : sans elle, le support ne peut
          pas distinguer « la mise à jour n'est pas publiée » de « ce téléphone ne l'a
          jamais reçue ». La version vient du nom du cache du service worker, pas du
          bundle : c'est la seule preuve de ce que le téléphone sert vraiment. */}
      <section className="carte mt-4 p-3" data-section-application="">
        <h2 className="flex items-center gap-2 text-sm font-bold text-ink">
          <Icon name="refresh" size={16} className="text-primary" />
          Application
        </h2>
        <p className="mt-1 flex items-baseline justify-between gap-2 text-[11px] text-ink-muted">
          <span>Version de l’application</span>
          <span className="font-bold text-ink" data-version-application="">
            {versionApp || 'inconnue'}
          </span>
        </p>
        <p className="mt-1 text-[11px] leading-snug text-ink-muted">
          Si un écran reste figé sur une ancienne version (photos anciennes, bouton
          absent, bandeau « nouvelle version » jamais vu), forcez la mise à jour :
          l’application efface ses fichiers en cache et se recharge. Vos données de
          compte, elles, restent sur le serveur.
        </p>
        <button
          type="button"
          className="btn-ghost mt-2 w-full text-sm"
          disabled={majEnCours}
          onClick={lancerMiseAJour}
        >
          <Icon name="refresh" size={18} />
          {majEnCours ? 'Mise à jour en cours…' : 'Forcer la mise à jour'}
        </button>
      </section>
    </div>
  );
}
