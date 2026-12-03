// RegisterEstablishment.jsx — Créer un profil (voir maquette "5. Inscription établissement")
//
// PARCOURS (revu le 29/09) : l'écran s'ouvre sur UNE question, pas sur la photo.
//  1. « Avez-vous un établissement ? » — Oui / Non.
//     • OUI  → 3 étapes, avec barre de progression :
//          Étape 1 : photos de la devanture + du vendeur/gérant (RECOMMANDÉES,
//                    plus obligatoires : bouton « Ajouter plus tard » ; la fiche
//                    peut être publiée sans photo et complétée ensuite, §5)
//          Étape 2 : catégorie + tags produits/services façon TikTok
//                    - bulles cliquables, sélection multiple, MINIMUM 3 tags (§5)
//                    - la liste s'adapte à la catégorie (TAGS_PAR_CATEGORIE)
//          Étape 3 : nom, description, localisation (géoloc ou saisie), horaires
//                    (grille sept jours, 16/11), texte du bouton d'action
//                    personnalisé, téléphone/WhatsApp
//     • NON  → profil simple (chercheur d'emploi / employeur) : une seule étape,
//              sans jamais montrer les photos d'établissement. C'est le compte
//              unifié du §10 : les capacités (chercheTravail / estArtisan) sont
//              enregistrées tout de suite et restent modifiables depuis /profil.
//
// Décisions :
//  - La question d'entrée évite d'imposer un parcours « commerce » à quelqu'un
//    qui vient chercher du travail : c'était la première cause d'abandon.
//  - On ne bloquait qu'un seul cas : deux photos identiques. L'API refuse la
//    même chose (validateEstablishmentPhotos), mieux vaut le dire avant l'envoi.
//  - Le texte du bouton d'action est pré-rempli avec « Aller chez <nom> » mais
//    reste modifiable (§5).
//  - La position GPS est reprise du hook useGeolocation. Un refus (ou un téléphone
//    sans GPS) ne doit PAS empêcher d'inscrire un établissement : l'étape 3 exige une
//    position, elle propose donc AUSSI de désigner soi-même son point sur la carte
//    (« Placer ma position sur la carte », bloc B2). Quartier et commune restent des
//    informations d'ADRESSAGE : ils ne remplacent jamais le point.
//  - Envoi établissement : POST /api/establishments (authentifié). Sans compte, on
//    redirige vers /connexion en mémorisant la destination.
//  - Profil simple sans compte : on crée le compte ici même (POST /users/register,
//    qui accepte déjà chercheTravail / estArtisan) puis on ouvre /profil. Un champ
//    de moins à une étape de plus : le compte se crée là où on en a besoin.

import { Suspense, lazy, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';

import PhotoUploadField from '../components/PhotoUploadField.jsx';
import GaleriePhotos from '../components/GaleriePhotos.jsx';
import EditeurHoraires from '../components/EditeurHoraires.jsx';
import InfoBanner from '../components/InfoBanner.jsx';
import BarreActionFixe from '../components/BarreActionFixe.jsx';
import { Icon, IconLoader } from '../components/Icons.jsx';
import TagBadge from '../components/TagBadge.jsx';
import { api } from '../utils/api/client.js';
import { horairesParDefaut, resumerHoraires } from '../utils/statutHoraire.js';
import { CATEGORIES, METIERS, TAGS_PAR_CATEGORIE } from '../data/demoData.js';
import { sousCategoriesDe } from '../config/categories.js';
import { useAuth } from '../hooks/useAuth.js';
import { useGeolocation } from '../hooks/useGeolocation.js';

// Chargement À LA DEMANDE : Leaflet ne descend sur le téléphone que si l'inscripteur
// ouvre la carte (même règle que PromptLocalisation.jsx). Le formulaire reste léger.
const ChoisirPosition = lazy(() => import('../components/ChoisirPosition.jsx'));

const ETAPES_ETABLISSEMENT = ['Photos', 'Produits', 'Infos'];
const CATEGORIES_INSCRIPTION = CATEGORIES.filter((c) => c.slug !== 'tous' && c.slug !== 'sante');

/**
 * Pastilles de secours pour les familles qui ne déclarent AUCUN produit/service
 * (celles de l'import OpenStreetMap : Administration, Banque, Transport…).
 * Sans elles, l'étape 2 restait infranchissable : la validation exige trois
 * pastilles et l'écran n'en affichait aucune.
 */
const PRODUITS_GENERIQUES = ['Service', 'Vente', 'Conseil', 'Renseignements', 'Réparation', 'Livraison'];

/**
 * Les deux profils « sans établissement » de la première question. Une seule
 * différence technique entre les deux : `chercheTravail` (capacité du compte
 * unifié). Un « employeur » peut tout de même publier une offre ou un besoin :
 * c'est un droit implicite de tout compte (models/User.js).
 */
const ROLES_SIMPLE = [
  {
    valeur: 'chercheur',
    icone: 'briefcase',
    titre: 'Je cherche du travail',
    detail: 'Missions, petits boulots et offres de mon quartier.',
    chercheTravail: true,
  },
  {
    valeur: 'employeur',
    icone: 'store',
    titre: 'J’embauche (employeur)',
    detail: 'Je recrute ou je propose un emploi : publiez votre offre depuis votre profil.',
    chercheTravail: false,
  },
];

export default function RegisterEstablishment() {
  const navigate = useNavigate();
  const { connecte, estDemo, profil, inscription, mettreAJourProfil, rafraichirProfil } = useAuth();
  const position = useGeolocation();

  // null = la question d'entrée n'a pas encore de réponse : c'est le PREMIER
  // écran affiché. true = parcours « établissement » (3 étapes, photo,
  // produits, infos) ; false = profil simple (chercheur d'emploi / employeur).
  const [aEtablissement, setAEtablissement] = useState(null);
  const [etape, setEtape] = useState(0);
  const [photoDevanture, setPhotoDevanture] = useState('');
  const [photoVendeur, setPhotoVendeur] = useState('');
  // Galerie multi-photos (16/11) : URL https Cloudinary, 8 maximum, dans l'ordre
  // d'ajout. Vide au départ : la galerie reste facultative.
  const [photos, setPhotos] = useState([]);
  const [nom, setNom] = useState('');
  // Catégorie proposée par défaut : la PREMIÈRE famille visible du fil
  // (« Restauration et boissons », cf. FAMILLES dans config/categories.js) —
  // l'onglet que le gérant voit en tête du fil. L'ancienne valeur par défaut,
  // `alimentation`, est une famille MASQUÉE : un gérant qui ne touchait à rien
  // publiait une fiche qui n'apparaissait dans aucun onglet de famille, et
  // seulement dans « Tous ».
  const [categorie, setCategorie] = useState('restauration');
  // Précision locale (prompt 6) : « Garbadrom », « Clé minute », « WC public »… Le
  // libellé est envoyé au serveur (il en déduit le slug) ; vide = pas de précision.
  const [sousCategorie, setSousCategorie] = useState('');
  // « Autre (précisez) » : champ libre. La proposition part en modération (collection
  // DemandeCategorie) au lieu de polluer les filtres avec des libellés sauvages.
  const [precisionLibre, setPrecisionLibre] = useState(false);
  const [texteLibre, setTexteLibre] = useState('');
  // Sous-catégories VALIDÉES par le back-office et proposées par d'autres gérants :
  // elles viennent de l'API (personnalisees), pas du fichier de config, sinon valider
  // une proposition ne changerait rien pour l'inscripteur suivant.
  const [categoriesProposees, setCategoriesProposees] = useState([]);
  // Renseigné quand la fiche a été créée avec un libellé inconnu : l'écran de
  // confirmation remplace le formulaire, avec le lien vers la fiche.
  const [proposition, setProposition] = useState(null);
  const [tags, setTags] = useState([]);
  const [description, setDescription] = useState('');
  const [quartier, setQuartier] = useState('');
  const [commune, setCommune] = useState('');
  const [coords, setCoords] = useState(null);
  // Carte de désignation du point (bloc B2) : ouverte à la demande seulement, donc
  // Leaflet ne se charge que si l'inscripteur la touche.
  const [carteOuverte, setCarteOuverte] = useState(false);
  // Fiche importée reconnue par le gérant (bloc D) : proposée dès que le nom et la
  // position sont connus, pour ne PAS créer une seconde fiche pour le même commerce.
  const [candidats, setCandidats] = useState([]);
  const [reclamationEnvoi, setReclamationEnvoi] = useState('');
  const [reclamationInfo, setReclamationInfo] = useState('');
  const [telephone, setTelephone] = useState('');
  const [whatsapp, setWhatsapp] = useState('');
  // Horaires (16/11) : la grille de sept jours est la source de vérité de la
  // saisie. Le champ texte historique `horaires` est DÉRIVÉ d'elle : il reste ce
  // qu'affichent la fiche, l'annuaire et les 6 700 fiches importées, donc on
  // continue de l'envoyer — mais plus personne ne le tape à la main.
  const [horairesStructures, setHorairesStructures] = useState(() => horairesParDefaut());
  const horaires = useMemo(() => resumerHoraires(horairesStructures), [horairesStructures]);
  const [texteBoutonAction, setTexteBoutonAction] = useState('');
  // ── Parcours « Non » : profil simple, jamais de photo d'établissement ──
  const [roleSimple, setRoleSimple] = useState('chercheur');
  const [metierSimple, setMetierSimple] = useState('');
  const [prenom, setPrenom] = useState('');
  const [nomPersonne, setNomPersonne] = useState('');
  const [telephoneCompte, setTelephoneCompte] = useState('');
  const [motDePasse, setMotDePasse] = useState('');
  // ── Prompt 9 : code agent et consentement de publication ──────────────────
  // `codeAgent` est FACULTATIF : il ne concerne que les inscriptions accompagnées
  // par un agent de terrain, et sert uniquement à rattacher la fiche à son code
  // (paie de l'agent). Il reste dans cet écran, jamais dans le stockage local.
  const [codeAgent, setCodeAgent] = useState('');
  // `consentement` est OBLIGATOIRE avant publication : la fiche, les photos et le
  // numéro deviennent visibles dans l'application. Un booléen coché par défaut ne
  // serait pas un consentement — il est donc à false au départ.
  const [consentement, setConsentement] = useState(false);
  // Photo de profil du compte créé (facultative, ajout du 16/11) : elle est
  // envoyée avec l'inscription, donc AUCUN écran ne la demandait jusqu'ici alors
  // qu'elle s'affiche sur les avis et dans l'annuaire des artisans.
  const [photoProfil, setPhotoProfil] = useState('');
  const [erreur, setErreur] = useState('');
  const [enCours, setEnCours] = useState(false);

  // Reprend automatiquement la position détectée si l'utilisateur n'en a pas saisi.
  useEffect(() => {
    if (position.position && !coords) {
      setCoords({ lat: position.position.lat, lng: position.position.lng });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [position.position]);

  // ── Bloc D : « C'est votre établissement ? » ────────────────────────────────
  // Dès que le nom ET la position sont connus, on regarde si une fiche PUBLIQUE IMPORTÉE
  // non réclamée porte ce commerce à moins de 150 m. L'application ne décide rien : elle
  // PROPOSE (le serveur tranche), et seulement dans le parcours « j'ai un établissement »,
  // à l'étape 3, avec un compte ouvert. Sans candidat, aucun message n'apparaît.
  useEffect(() => {
    if (!connecte || aEtablissement !== true || etape !== 2 || nom.trim().length < 3 || !coords) {
      setCandidats([]);
      return undefined;
    }
    let vivant = true;
    const minuteur = setTimeout(async () => {
      try {
        const reponse = await api.get(
          `/establishments/rapprochement?nom=${encodeURIComponent(nom.trim())}&lat=${coords.lat}&lng=${coords.lng}`
        );
        if (vivant) setCandidats(reponse?.candidats || []);
      } catch {
        // Une recherche qui échoue ne doit JAMAIS bloquer une inscription : on continue.
        if (vivant) setCandidats([]);
      }
    }, 500);
    return () => {
      vivant = false;
      clearTimeout(minuteur);
    };
  }, [connecte, aEtablissement, etape, nom, coords]);

  /**
   * « Oui, c'est le mien » : on REPREND la fiche existante au lieu d'en créer une seconde.
   *
   * ⚠️ Depuis le correctif du 27/11, la reprise n'est JAMAIS automatique : le serveur
   * enregistre une demande « en attente » et l'équipe tranche à la main (les
   * coordonnées envoyées par le client ne prouvent rien — elles sont publiques).
   */
  async function reprendreFiche(candidat) {
    setReclamationEnvoi(candidat.id);
    setErreur('');
    try {
      const reponse = await api.post(`/establishments/${candidat.id}/reclamer`, {
        nomDeclare: nom.trim(),
        lat: coords?.lat,
        lng: coords?.lng,
      });
      if (reponse?.statut === 'acceptee') {
        // Compatibilité : une ancienne version du serveur pouvait accepter tout de
        // suite. Dans ce cas elle a rattaché la fiche au compte (`etablissementId`) :
        // on relit le profil pour que la fiche propose immédiatement l'édition des
        // photos, sans recharger l'application.
        await rafraichirProfil().catch(() => {});
        navigate(`/etablissement/${candidat.id}`, { replace: true });
        return;
      }
      setReclamationInfo(
        reponse?.message ||
          'Votre demande a été envoyée. Elle sera examinée par notre équipe sous 24h.'
      );
      setCandidats([]);
    } catch (err) {
      setErreur(err?.message || 'Reprise impossible pour le moment. Réessayez dans un instant.');
    } finally {
      setReclamationEnvoi('');
    }
  }

  // Le libellé du bouton suit le nom saisi tant que l'utilisateur ne l'a pas personnalisé.
  useEffect(() => {
    if (!texteBoutonAction.startsWith('Aller chez ') || !nom) return;
    setTexteBoutonAction(`Aller chez ${nom}`);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nom]);

  // Pastilles de produits/services de la famille choisie.
  //
  // GARDE-FOU (30/11) : l'étape 2 exige TROIS pastilles. Une famille sans liste
  // (`TAGS_PAR_CATEGORIE[famille]` absent — c'était le cas de « Restauration et
  // boissons », « Commerces », « Services de proximité » et de toutes les familles
  // de l'import OSM) n'en affichait aucune : le bouton « Suivant » répondait
  // « Sélectionnez au moins 3 produits » sans qu'aucune pastille soit touchable,
  // et l'inscription s'arrêtait là. On retombe donc sur les SOUS-CATÉGORIES de la
  // famille (vocabulaire local déjà validé : « Maquis », « Garbadrom », « Clé
  // minute »…), puis sur des mots génériques pour qu'il en existe toujours trois.
  const tagsDisponibles = useMemo(() => {
    const propres = (TAGS_PAR_CATEGORIE[categorie] || []).filter(Boolean);
    if (propres.length) return propres;
    const secours = sousCategoriesDe(categorie).map((s) => s.label);
    const complet = secours.length >= 3 ? secours : [...secours, ...PRODUITS_GENERIQUES];
    return [...new Set(complet)].slice(0, 8);
  }, [categorie]);

  // Sous-catégories proposées à l'inscripteur : celles du fichier de config (figées)
  // + celles déjà validées par le back-office pour CETTE famille. `chipLibre` est
  // toujours présent : même une famille sans sous-catégorie figée doit permettre de
  // proposer un métier local (« Poissonnerie », « Cordonnier »…).
  const { sousCategoriesFigees, chipLibre } = useMemo(() => {
    const locales = sousCategoriesDe(categorie);
    const figeesLocales = locales.filter((s) => !s.libre);
    const dejaVues = new Set(figeesLocales.map((s) => s.slug));
    const validees = categoriesProposees
      .filter((p) => (p.famille || 'autre') === categorie && !dejaVues.has(p.slug))
      .map((p) => ({ slug: p.slug, label: p.label, validee: true }));
    return {
      sousCategoriesFigees: [...figeesLocales, ...validees],
      chipLibre: locales.find((s) => s.libre) || {
        slug: 'a-precision',
        label: 'Autre (précisez)',
        libre: true,
      },
    };
  }, [categorie, categoriesProposees]);

  // Une seule requête au montage : pas de dépendance à la famille (la config locale
  // couvre déjà les cas courants, l'API n'ajoute que les propositions validées).
  useEffect(() => {
    let annule = false;
    api
      .get('/establishments/categories', { auth: false })
      .then((reponse) => {
        if (!annule) setCategoriesProposees(reponse?.personnalisees || []);
      })
      .catch(() => {
        // Hors ligne ou API indisponible : les sous-catégories figées suffisent.
      });
    return () => {
      annule = true;
    };
  }, []);

  // Étapes du parcours « établissement » (le parcours « Non » n'en a qu'une).
  const etapes = ETAPES_ETABLISSEMENT;
  const roleChoisi = ROLES_SIMPLE.find((r) => r.valeur === roleSimple) || ROLES_SIMPLE[0];

  function basculerTag(tag) {
    setTags((prec) => (prec.includes(tag) ? prec.filter((t) => t !== tag) : [...prec, tag]));
  }

  /** Réponse à la première question : on ouvre le parcours correspondant. */
  function choisirParcours(avecEtablissement) {
    setErreur('');
    setAEtablissement(avecEtablissement);
    setEtape(0);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  /** Retour à la question d'entrée, depuis n'importe quelle étape. */
  function revenirQuestion() {
    setErreur('');
    setAEtablissement(null);
    setEtape(0);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  /** Validation d'une étape avant de passer à la suivante (§5). */
  function validerEtape(index) {
    if (aEtablissement && index === 0) {
      // Les photos sont RECOMMANDÉES mais jamais bloquantes (29/09) : pendant la
      // tournée terrain, mieux vaut une fiche sans photo qu'un compte perdu.
      // Seul cas refusé : deux fois la même image, que l'API refuse aussi.
      if (photoDevanture && photoVendeur && photoDevanture === photoVendeur) {
        return 'Les deux photos doivent être différentes (devanture et vendeur/gérant).';
      }
    }
    if (aEtablissement && index === 1) {
      if (!categorie) return 'Choisissez la catégorie de votre établissement.';
      if (tags.length < 3) return 'Sélectionnez au moins 3 produits ou services.';
      // « Autre (précisez) » : un champ vide ou un simple « a » ne dit rien à personne.
      if (precisionLibre && texteLibre.trim().length < 3)
        return 'Précisez votre activité en quelques lettres (3 caractères minimum).';
    }
    if (aEtablissement && index === 2) {
      if (!nom.trim()) return 'Indiquez le nom de votre établissement.';
      if (!coords)
        return 'Position obligatoire : touchez « Utiliser ma position actuelle », ou « Placer sur la carte ».';
      if (!telephone.trim() && !whatsapp.trim()) return 'Indiquez un numéro de téléphone ou WhatsApp.';
      // Le compte se crée à la fin de CE parcours : on demande les deux informations ici,
      // une seule fois, plutôt que de renvoyer l'utilisateur vers un autre écran.
      if (!connecte) {
        if (!telephoneCompte.trim()) return 'Indiquez votre numéro de téléphone pour créer votre compte.';
        if (String(motDePasse).length < 8) return 'Choisissez un mot de passe de 8 caractères minimum.';
      }
      // Consentement de publication (prompt 9) : la case est vérifiée ICI, au
      // moment de valider la dernière étape, et pas seulement à l'affichage — un
      // retour arrière suivi d'un nouvel appui ne doit pas contourner la case.
      if (!consentement) {
        return 'Cochez « J’accepte que ma fiche, mes photos et mon numéro soient visibles dans Rejoins’Moi » avant de publier.';
      }
    }
    return '';
  }

  function suivant() {
    const probleme = validerEtape(etape);
    if (probleme) {
      setErreur(probleme);
      return;
    }
    setErreur('');
    if (etape < ETAPES_ETABLISSEMENT.length - 1) {
      setEtape(etape + 1);
      window.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }
    envoyer();
  }

  /**
   * Parcours « Non » : enregistre un profil simple (chercheur d'emploi ou
   * employeur). Sans compte, le compte est créé ici même : `POST /users/register`
   * accepte déjà `chercheTravail` / `estArtisan`, donc les capacités sont posées
   * en une seule requête (aucun risque de jeton pas encore enregistré).
   */
  async function enregistrerProfilSimple() {
    if (!connecte) {
      if (!prenom.trim() && !nomPersonne.trim()) {
        setErreur('Indiquez au moins votre prénom : les gens doivent pouvoir vous reconnaître.');
        return;
      }
      if (!telephoneCompte.trim()) {
        setErreur('Indiquez votre numéro de téléphone (ex. 07 07 12 34 56).');
        return;
      }
      if (String(motDePasse).length < 8) {
        setErreur('Le mot de passe doit contenir au moins 8 caractères.');
        return;
      }
    }
    setErreur('');
    setEnCours(true);
    try {
      if (!connecte) {
        await inscription({
          telephone: telephoneCompte.trim(),
          motDePasse,
          prenom: prenom.trim(),
          nom: nomPersonne.trim(),
          metier: metierSimple,
          chercheTravail: roleChoisi.chercheTravail,
          photoProfil: photoProfil || '',
        });
        // Le compte existe : le mot de passe n'a plus aucune raison de rester en
        // mémoire. On vide le state immédiatement (il n'a jamais été persisté).
        setMotDePasse('');
      } else {
        // Compte déjà ouvert : on ne touche qu'aux capacités concernées.
        const patch = { chercheTravail: roleChoisi.chercheTravail };
        if (metierSimple) patch.metier = metierSimple;
        await mettreAJourProfil(patch);
      }
      navigate('/profil', { replace: true });
    } catch (err) {
      setErreur(err?.message || 'Enregistrement impossible pour le moment. Réessayez dans un instant.');
    } finally {
      setEnCours(false);
    }
  }

  async function envoyer() {
    setEnCours(true);
    setErreur('');
    try {
      // Pas encore de compte ? Il se crée MAINTENANT, dans le même parcours : la fiche en
      // cours de saisie (photos, tags, position) ne doit jamais être perdue. Avant, on
      // renvoyait vers /connexion et il fallait tout recommencer — c'était le principal
      // abandon du parcours « nouveau venu » (QR code ou lien TikTok).
      if (!connecte) {
        await inscription({
          telephone: telephoneCompte.trim(),
          motDePasse,
          prenom: prenom.trim(),
          nom: nomPersonne.trim(),
          photoProfil: photoProfil || '',
        });
        // Le compte vient d'être créé : le mot de passe est effacé du state tout
        // de suite. Il n'a jamais été écrit dans localStorage, un journal, ni une
        // URL — le garder plus longtemps ne servirait qu'à l'exposer.
        setMotDePasse('');
      }
      const reponse = await api.post('/establishments', {
        nom: nom.trim(),
        categorie,
        // Précision locale : le LIBELLÉ (pas le slug) part au serveur, qui le résout
        // dans la taxonomie. Un libellé inconnu est conservé sur la fiche ET proposé
        // en modération (`propositionCategorie` dans la réponse).
        sousCategorie: precisionLibre
          ? texteLibre.trim()
          : sousCategoriesFigees.find((s) => s.slug === sousCategorie)?.label || '',
        description: description.trim(),
        photoDevanture,
        photoVendeur,
        // Galerie : URL https Cloudinary déjà téléversées depuis le téléphone.
        photos,
        tags,
        // Code agent (prompt 9) : facultatif, envoyé tel quel. Le serveur le
        // normalise (majuscules) et marque la fiche `aVerifier` si le code ne
        // correspond à aucun agent — on ne perd jamais ce qui a été saisi.
        codeAgent: codeAgent.trim(),
        localisation: coords,
        quartier,
        commune,
        telephone: telephone.trim() || whatsapp.trim(),
        whatsapp: whatsapp.trim() || telephone.trim(),
        // Les deux ensemble : la grille pour le badge « Ouvert / Fermé », le texte
        // pour l'affichage historique (et pour les fiches qui n'ont que lui).
        horaires,
        horairesStructures,
        texteBoutonAction: texteBoutonAction.trim() || `Aller chez ${nom.trim()}`,
      });
      const id = reponse?.etablissement?.id;
      // Créer une fiche renseigne `user.etablissementId` CÔTÉ SERVEUR : on relit le
      // profil, sinon la fiche s'ouvrirait sans le bouton « Modifier les photos »
      // jusqu'au prochain chargement de l'application.
      await rafraichirProfil().catch(() => {});
      // Proposition de catégorie : on l'annonce AVANT de quitter l'écran. Naviguer
      // directement ferait perdre l'information — le gérant croirait que son métier
      // (« Poissonnerie ») n'a pas été pris en compte.
      if (reponse?.propositionCategorie?.nom) {
        setProposition({
          id,
          libelle: reponse.propositionCategorie.nom,
          statut: reponse.propositionCategorie.statut,
        });
        return;
      }
      navigate(id ? `/etablissement/${id}` : '/', { replace: true });
    } catch (err) {
      setErreur(err?.message || 'Inscription impossible pour le moment. Réessayez dans quelques instants.');
    } finally {
      setEnCours(false);
    }
  }

  // ── Étape 1 : photos ──
  const etapePhotos = (
    <div className="flex flex-col gap-4">
      <p className="text-xs leading-snug text-ink-muted">
        Recommandées, jamais obligatoires : elles rassurent vos clients et permettent de vous retrouver facilement
        dans le quartier. Pas de photo sous la main ? Touchez « Ajouter plus tard », la fiche se publiera quand même et
        vous pourrez les ajouter depuis votre fiche.
      </p>
      <PhotoUploadField
        label="Photo de la devanture"
        indication="Le local vu de la rue, bien éclairé, sans personne devant."
        value={photoDevanture}
        onChange={setPhotoDevanture}
        requis={false}
        libellePlusTard="Ajouter plus tard"
      />
      <PhotoUploadField
        label="Photo du vendeur / gérant"
        indication="La personne qui tient le commerce. Photo différente de la devanture."
        value={photoVendeur}
        onChange={setPhotoVendeur}
        requis={false}
        libellePlusTard="Ajouter plus tard"
        erreur={photoDevanture && photoVendeur && photoDevanture === photoVendeur ? 'Les deux photos doivent être différentes.' : ''}
      />

      {/* Galerie multi-photos (16/11) : EN PLUS de la devanture et du vendeur.
          Les photos partent directement chez Cloudinary ; la fiche ne garde que
          les URL. L'ordre d'ajout est l'ordre d'affichage, 8 maximum. */}
      <div className="rounded-md border border-line p-3">
        <p className="text-sm font-bold text-ink">Photos de l’intérieur &amp; des produits (facultatif)</p>
        <p className="mb-2 text-[11px] leading-snug text-ink-muted">
          Jusqu’à 8 photos : la vitrine vue de près, les produits, l’atelier… Elles s’affichent dans l’ordre où
          vous les ajoutez et peuvent être retirées à tout moment depuis votre fiche.
        </p>
        <GaleriePhotos photos={photos} onChange={setPhotos} max={8} />
      </div>
    </div>
  );

  // ── Étape 2 : catégorie + tags produits/services (§5, « façon TikTok ») ──
  const etapeTags = (
    <div className="flex flex-col gap-4">
      <div>
        <p className="mb-2 text-sm font-bold text-ink">Catégorie de l’établissement</p>
        <div className="flex flex-wrap gap-1.5">
          {CATEGORIES_INSCRIPTION.map((c) => {
            const actif = c.slug === categorie;
            return (
              <button
                key={c.slug}
                type="button"
                onClick={() => {
                  setCategorie(c.slug);
                  setTags([]);
                  // La liste de précisions dépend de la famille : on repart de zéro,
                  // sinon on enregistrerait « Garbadrom » sur un salon de coiffure.
                  setSousCategorie('');
                  setPrecisionLibre(false);
                  setTexteLibre('');
                }}
                className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-2 text-xs font-bold transition ${
                  actif ? 'border-primary bg-primary text-white' : 'border-line bg-white text-ink-muted'
                }`}
              >
                <Icon name={c.icone} size={14} />
                {c.label}
              </button>
            );
          })}
        </div>

        {/* Précision locale (prompt 6) : « Maquis », « Garbadrom », « Clé minute »…
            Le gérant qui ne trouve pas son métier écrit le sien : le libellé part en
            modération et n'apparaît pour les suivants qu'une fois validé. */}
        <p className="mb-2 mt-4 text-sm font-bold text-ink">
          Précisez votre activité <span className="font-normal text-ink-muted">(facultatif)</span>
        </p>
        <div className="flex flex-wrap gap-1.5">
          {sousCategoriesFigees.map((s) => {
            const actif = !precisionLibre && s.slug === sousCategorie;
            return (
              <button
                key={s.slug}
                type="button"
                onClick={() => {
                  setPrecisionLibre(false);
                  setSousCategorie(actif ? '' : s.slug);
                }}
                className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-semibold transition ${
                  actif ? 'border-primary bg-primary/10 text-primary' : 'border-line bg-white text-ink-muted'
                }`}
              >
                {s.label}
                {s.validee && <span className="text-[10px] font-bold uppercase text-ink-muted">proposée</span>}
              </button>
            );
          })}
          <button
            type="button"
            onClick={() => {
              setPrecisionLibre(true);
              setSousCategorie('');
            }}
            className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-semibold transition ${
              precisionLibre ? 'border-primary bg-primary/10 text-primary' : 'border-line bg-white text-ink-muted'
            }`}
          >
            <Icon name="plus" size={13} />
            {chipLibre.label}
          </button>
        </div>

        {precisionLibre && (
          <div className="mt-2">
            <input
              type="text"
              value={texteLibre}
              onChange={(e) => setTexteLibre(e.target.value.slice(0, 60))}
              maxLength={60}
              placeholder="Ex. Poissonnerie, Cordonnerie, Vente de garba…"
              aria-label="Précisez votre activité"
              className="w-full rounded-md border border-line bg-white px-3 py-2.5 text-sm font-semibold text-ink outline-none transition focus:border-primary focus:ring-2 focus:ring-primary/20"
            />
            <p className="mt-1 text-[11px] leading-snug text-ink-muted">
              Votre proposition est vérifiée par l’équipe avant d’être proposée aux autres commerçants.
              Votre fiche l’affiche dès maintenant.
            </p>
          </div>
        )}
      </div>

      <div>
        <div className="mb-1 flex items-baseline justify-between">
          <p className="text-sm font-bold text-ink">Vos produits / services</p>
          <span className={`text-xs font-bold ${tags.length >= 3 ? 'text-health-dark' : 'text-danger'}`}>
            {tags.length}/3 minimum
          </span>
        </div>
        <p className="mb-2 text-[11px] text-ink-muted">
          Touchez ce que vous vendez. Ce sont ces pastilles que les clients verront et rechercheront.
        </p>
        <div className="flex flex-wrap gap-1.5">
          {tagsDisponibles.map((tag) => (
            <TagBadge key={tag} label={tag} selected={tags.includes(tag)} onClick={() => basculerTag(tag)} />
          ))}
        </div>

        {tags.length > 0 && (
          <p className="mt-3 text-[11px] text-ink-muted">
            Sélection : <span className="font-semibold text-ink">{tags.join(' · ')}</span>
          </p>
        )}
      </div>
    </div>
  );

  // ── Étape 3 : informations pratiques ──
  const etapeInfos = (
    <div className="flex flex-col gap-3">
      <label className="block">
        <span className="mb-1 block text-sm font-bold text-ink">
          Nom de l’établissement <span className="text-danger">*</span>
        </span>
        <input
          value={nom}
          onChange={(e) => setNom(e.target.value)}
          placeholder="Ex. Chez Fatou"
          className="w-full rounded-md border border-line px-3 py-3 text-sm font-semibold outline-none focus:border-primary"
        />
      </label>

      <label className="block">
        <span className="mb-1 block text-sm font-bold text-ink">Description courte</span>
        <textarea
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          rows={3}
          maxLength={500}
          placeholder="Ce que vous proposez, en une phrase."
          className="w-full rounded-md border border-line px-3 py-3 text-sm outline-none focus:border-primary"
        />
      </label>

      {/* Localisation : GPS, ou point désigné par l'utilisateur sur la carte (bloc B2).
          Le repli par la carte est indispensable ICI : l'étape 3 exige une position,
          et quelqu'un qui a refusé la géolocalisation doit pouvoir s'inscrire quand
          même — sinon l'inscription est impossible, sans aucune issue. */}
      <div className="rounded-md border border-line p-3">
        <p className="mb-1 text-sm font-bold text-ink">Localisation</p>
        {coords ? (
          <p className="mb-2 flex items-center gap-1 text-[11px] font-semibold text-health-dark">
            <Icon name="mapPin" size={13} />
            Position enregistrée ({coords.lat.toFixed(4)}, {coords.lng.toFixed(4)})
            {position.source === 'manuel' ? ' — point que vous avez choisi' : ''}
            {position.depuisCache ? ' — dernière position enregistrée' : ''}
          </p>
        ) : position.loading ? (
          // v57 : 20 s de délai pour le vrai GPS. Sans ce message, l'écran
          // ressemble à un formulaire bloqué — et l'inscripteur croit qu'il doit
          // toucher encore une fois « Utiliser ma position actuelle ».
          <p
            role="status"
            className="mb-2 flex items-start gap-1.5 text-[11px] font-semibold text-ink-muted"
          >
            <IconLoader size={13} className="mt-px shrink-0" />
            <span>
              Recherche de votre position par satellite…
              {position.rechercheLongue
                ? ' Le GPS satellite peut mettre 20 secondes à accrocher : sortez à l’air libre, ou placez votre position sur la carte.'
                : ''}
            </span>
          </p>
        ) : (
          <p className="mb-2 text-[11px] text-danger">
            {position.refuser
              ? 'Localisation bloquée pour ce site : débloquez-la depuis le cadenas du navigateur, ou placez votre position vous-même sur la carte.'
              : 'Position non détectée : touchez « Utiliser ma position actuelle », ou « Placer sur la carte ».'}
          </p>
        )}
        {/* v57 — MESURE REFUSÉE POUR IMPRÉCISION. Une fiche créée sur une position
            réseau (plus de 100 m d'incertitude) envoie les clients au mauvais
            endroit : c'est ainsi qu'une boulangerie s'est retrouvée 2 km plus loin.
            Le hook n'enregistre plus ce point-là ; ce bandeau est donc le SEUL
            endroit où l'inscripteur apprend pourquoi il n'a pas de position, et ce
            qu'il peut faire. Le texte vient du hook, chiffre mesuré compris. */}
        {position.avertissementPrecision && (
          <p
            role="alert"
            className="mb-2 flex items-start gap-1.5 rounded-md border border-amber-300 bg-amber-50 px-2 py-1.5 text-[11px] font-semibold leading-snug text-amber-900"
          >
            <Icon name="alert" size={13} className="mt-px shrink-0" />
            <span>{position.avertissementPrecision}</span>
          </p>
        )}
        {/* v57 — GPS muet : les 20 s du délai sont écoulées sans mesure. Le bouton
            demandé est en pleine largeur, sous le message, pour qu'il ne passe pas
            pour une simple mention à côté du texte. */}
        {position.gpsMuet && (
          <button
            type="button"
            onClick={() => setCarteOuverte(true)}
            className="mb-2 flex w-full items-center justify-center gap-1.5 rounded-md border border-amber-300 bg-amber-50 px-2 py-2 text-[11px] font-bold text-amber-900"
          >
            <Icon name="mapPin" size={14} />
            Le GPS n'a pas répondu. Choisir sur la carte
          </button>
        )}
        {/* Garde-fou de précision (26/11, resserré en v57) : depuis que les mesures
            de plus de 100 m sont refusées, `precisionFaible` (500 m) ne peut plus
            viser qu'une position MÉMORISÉE avant cette règle. Elle reste affichée :
            l'inscripteur doit savoir que le point qu'il voit peut être faux. */}
        {coords && position.precisionFaible && (
          <p
            role="alert"
            className="mb-2 rounded-md border border-danger/40 bg-danger/10 px-2 py-1.5 text-[11px] font-semibold leading-snug text-danger"
          >
            ⚠️ Votre position est imprécise (±{position.precisionMetres} m) : le téléphone a
            probablement répondu depuis le réseau. Utilisez le bouton « Placer sur la carte » pour
            être plus précis — sinon vos clients seront envoyés au mauvais endroit.
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            className="btn-ghost flex-1 py-2 text-xs"
            onClick={position.relancer}
            disabled={position.loading}
          >
            {position.loading ? (
              <IconLoader size={15} />
            ) : (
              <Icon name="mapPin" size={15} />
            )}
            {position.loading
              ? 'Recherche…'
              : position.source === 'gps'
                ? 'Actualiser ma position'
                : 'Utiliser ma position actuelle'}
          </button>
          <button
            type="button"
            className="btn-ghost flex-1 py-2 text-xs"
            onClick={() => setCarteOuverte(true)}
          >
            <Icon name="mapPin" size={15} />
            Placer sur la carte
          </button>
        </div>
        <div className="mt-2 grid grid-cols-2 gap-2">
          <input
            value={quartier}
            onChange={(e) => setQuartier(e.target.value)}
            placeholder="Quartier"
            className="w-full rounded-md border border-line px-3 py-2 text-sm outline-none focus:border-primary"
          />
          <input
            value={commune}
            onChange={(e) => setCommune(e.target.value)}
            placeholder="Commune"
            className="w-full rounded-md border border-line px-3 py-2 text-sm outline-none focus:border-primary"
          />
        </div>
      </div>

      {/* Carte de désignation du point (bloc B2). Leaflet n'arrive qu'ici, et seulement
          si l'inscripteur ouvre la carte. Valider y inscrit le point CHOISI : il est
          mémorisé comme tel (`source: 'manuel'`), donc annoncé comme un choix, jamais
          comme une mesure GPS. */}
      {carteOuverte && (
        <Suspense fallback={null}>
          <ChoisirPosition
            ouvert={carteOuverte}
            onFermer={() => setCarteOuverte(false)}
            centre={coords || position.position}
            onValider={(lat, lng) => {
              position.choisirPosition?.(lat, lng);
              setCoords({ lat, lng });
              setErreur('');
              setCarteOuverte(false);
            }}
            onGps={position.relancer}
          />
        </Suspense>
      )}

      <div className="grid grid-cols-2 gap-2">
        <label className="block">
          <span className="mb-1 block text-sm font-bold text-ink">Téléphone</span>
          <input
            type="tel"
            value={telephone}
            onChange={(e) => setTelephone(e.target.value)}
            placeholder="07 07 12 34 56"
            className="w-full rounded-md border border-line px-3 py-3 text-sm font-semibold outline-none focus:border-primary"
          />
        </label>
        <label className="block">
          <span className="mb-1 block text-sm font-bold text-ink">WhatsApp</span>
          <input
            type="tel"
            value={whatsapp}
            onChange={(e) => setWhatsapp(e.target.value)}
            placeholder="Si différent"
            className="w-full rounded-md border border-line px-3 py-3 text-sm font-semibold outline-none focus:border-primary"
          />
        </label>
      </div>

      {/* Code agent (prompt 9) : FACULTATIF. Sur le terrain, c'est l'agent qui
          accompagne le commerçant qui recopie son code ici ; sans ce code, la
          fiche ne peut pas lui être attribuée (donc pas payée). La saisie est
          filtrée sur A-Z et 0-9 pour éviter les fautes de frappe évidentes. */}
      <label className="block">
        <span className="mb-1 block text-sm font-bold text-ink">
          Code Agent <span className="font-normal text-ink-muted">(si vous êtes accompagné)</span>
        </span>
        <input
          value={codeAgent}
          onChange={(e) =>
            setCodeAgent(
              e.target.value
                .toUpperCase()
                .replace(/[^A-Z0-9]/g, '')
                .slice(0, 6)
            )
          }
          placeholder="Ex. AG42X1"
          maxLength={6}
          autoComplete="off"
          autoCapitalize="characters"
          spellCheck={false}
          className="w-full rounded-md border border-line px-3 py-3 text-sm font-semibold uppercase tracking-widest outline-none focus:border-primary"
        />
        <span className="mt-1 block text-[11px] leading-snug text-ink-muted">
          Le code à 6 caractères remis par l’agent de terrain qui vous accompagne. Laissez vide si vous vous
          inscrivez seul.
        </span>
      </label>

      {/* Éditeur d'horaires (16/11) : sept jours, bascule Ouvert / Fermé, deux
          heures par jour ouvert. Le texte « Lun - Sam … » n'est plus saisi : il est
          déduit de cette grille (voir `horaires` plus haut) et reste ce qu'affiche
          la fiche. */}
      <EditeurHoraires valeur={horairesStructures} onChange={setHorairesStructures} />

      <label className="block">
        <span className="mb-1 block text-sm font-bold text-ink">Texte du bouton d’action</span>
        <input
          value={texteBoutonAction}
          onChange={(e) => setTexteBoutonAction(e.target.value)}
          placeholder={`Aller chez ${nom || 'mon établissement'}`}
          className="w-full rounded-md border border-line px-3 py-3 text-sm outline-none focus:border-primary"
        />
        <span className="mt-1 block text-[11px] text-ink-muted">
          C’est le bouton que les clients toucheront sur votre fiche (§5).
        </span>
      </label>

      {/* Consentement OBLIGATOIRE (prompt 9) : la fiche, les photos et le numéro
          sont PUBLIÉS. La case n'est pas pré-cochée et `validerEtape(2)` refuse la
          publication tant qu'elle est vide : un simple `disabled` sur le bouton
          serait contourné en revenant d'une étape précédente. */}
      <label
        className={`flex items-start gap-2 rounded-md border-2 p-3 ${
          consentement ? 'border-primary bg-primary/5' : 'border-line bg-soft'
        }`}
      >
        <input
          type="checkbox"
          checked={consentement}
          onChange={(e) => setConsentement(e.target.checked)}
          required
          className="mt-0.5 h-4 w-4 shrink-0 accent-primary"
        />
        <span className="text-[11px] leading-snug text-ink">
          <span className="text-danger">*</span> J’accepte que ma fiche, mes photos et mon numéro soient visibles
          dans Rejoins’Moi.
        </span>
      </label>
    </div>
  );

  // ── Écran d'entrée : LA question, avant toute photo ──────────────────────
  // C'est la toute première chose demandée. Quelqu'un qui vient chercher du
  // travail ne doit jamais voir une étape « photo de devanture » : c'était la
  // première cause d'abandon sur le terrain.
  const ecranQuestion = (
    <div className="flex flex-col gap-3">
      <button
        type="button"
        onClick={() => choisirParcours(true)}
        className="flex items-start gap-3 rounded-md border-2 border-primary/40 bg-primary/5 p-4 text-left transition hover:border-primary active:scale-[0.99]"
      >
        <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-primary text-white">
          <Icon name="store" size={22} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-bold text-ink">Oui, j’ai un établissement</span>
          <span className="mt-0.5 block text-xs leading-snug text-ink-muted">
            Kiosque, boutique, atelier, salon, église… Je veux une fiche que les clients trouvent dans le quartier.
          </span>
        </span>
        <Icon name="chevronRight" size={18} className="mt-1 shrink-0 text-primary" />
      </button>

      <button
        type="button"
        onClick={() => choisirParcours(false)}
        className="flex items-start gap-3 rounded-md border-2 border-line bg-white p-4 text-left transition hover:border-primary/60 active:scale-[0.99]"
      >
        <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-soft text-primary">
          <Icon name="user" size={22} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-bold text-ink">Non, pas d’établissement</span>
          <span className="mt-0.5 block text-xs leading-snug text-ink-muted">
            Je cherche du travail ou j’embauche. Aucune photo de local ne me sera demandée.
          </span>
        </span>
        <Icon name="chevronRight" size={18} className="mt-1 shrink-0 text-ink-muted" />
      </button>

      <p className="mt-1 text-[11px] leading-snug text-ink-muted">
        Modifiable plus tard dans les deux cas : vous pourrez ouvrir la fiche d’un établissement depuis
        votre profil, même si vous répondez « Non » aujourd’hui.
      </p>
    </div>
  );

  // ── Parcours « Non » : profil simple (chercheur d'emploi / employeur), ────
  // sans jamais montrer une photo d'établissement.
  const etapeProfilSimple = (
    <div className="flex flex-col gap-4">
      <div>
        <p className="mb-2 text-sm font-bold text-ink">Je suis…</p>
        <div className="flex flex-col gap-2">
          {ROLES_SIMPLE.map((role) => {
            const actif = role.valeur === roleSimple;
            return (
              <button
                key={role.valeur}
                type="button"
                onClick={() => setRoleSimple(role.valeur)}
                aria-pressed={actif}
                className={`flex items-start gap-3 rounded-md border-2 p-3 text-left transition ${
                  actif ? 'border-primary bg-primary/5' : 'border-line bg-white'
                }`}
              >
                <span
                  className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full ${
                    actif ? 'bg-primary text-white' : 'bg-soft text-primary'
                  }`}
                >
                  <Icon name={role.icone} size={20} />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-bold text-ink">{role.titre}</span>
                  <span className="mt-0.5 block text-[11px] leading-snug text-ink-muted">{role.detail}</span>
                </span>
                {actif && <Icon name="check" size={17} className="mt-1 shrink-0 text-primary" />}
              </button>
            );
          })}
        </div>
      </div>

      <label className="block">
        <span className="mb-1 block text-sm font-bold text-ink">
          Mon métier <span className="font-normal text-ink-muted">(facultatif)</span>
        </span>
        <select
          value={metierSimple}
          onChange={(e) => setMetierSimple(e.target.value)}
          className="w-full rounded-md border border-line bg-white px-3 py-3 text-sm font-semibold outline-none focus:border-primary"
        >
          <option value="">Choisir…</option>
          {METIERS.map((m) => (
            <option key={m} value={m}>
              {m}
            </option>
          ))}
        </select>
        <span className="mt-1 block text-[10px] leading-snug text-ink-muted">
          Renseignez-le si vous proposez vos services : votre profil devient visible dans l’annuaire.
        </span>
      </label>

      {connecte ? (
        <InfoBanner variante="info" titre="Votre compte est déjà ouvert">
          Le profil de {profil?.nomComplet || 'votre compte'} sera complété avec ces choix. Aucune photo de local ne
          vous est demandée.
        </InfoBanner>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-2">
            <label className="block">
              <span className="mb-1 block text-sm font-bold text-ink">Prénom</span>
              <input
                value={prenom}
                onChange={(e) => setPrenom(e.target.value)}
                placeholder="Awa"
                className="w-full rounded-md border border-line px-3 py-3 text-sm outline-none focus:border-primary"
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-sm font-bold text-ink">Nom</span>
              <input
                value={nomPersonne}
                onChange={(e) => setNomPersonne(e.target.value)}
                placeholder="Traoré"
                className="w-full rounded-md border border-line px-3 py-3 text-sm outline-none focus:border-primary"
              />
            </label>
          </div>

          <label className="block">
            <span className="mb-1 block text-sm font-bold text-ink">
              Téléphone <span className="text-danger">*</span>
            </span>
            <input
              type="tel"
              value={telephoneCompte}
              onChange={(e) => setTelephoneCompte(e.target.value)}
              placeholder="07 07 12 34 56"
              className="w-full rounded-md border border-line px-3 py-3 text-sm font-semibold outline-none focus:border-primary"
            />
          </label>

          <label className="block">
            <span className="mb-1 block text-sm font-bold text-ink">
              Mot de passe <span className="text-danger">*</span>
            </span>
            <input
              type="password"
              value={motDePasse}
              onChange={(e) => setMotDePasse(e.target.value)}
              placeholder="8 caractères minimum"
              className="w-full rounded-md border border-line px-3 py-3 text-sm outline-none focus:border-primary"
            />
          </label>

          {/* Photo de profil : facultative. Elle part AVEC l'inscription (une seule
              requête), donc elle n'exige pas de reconnecter le compte ensuite. */}
          <PhotoUploadField
            label="Ma photo de profil (facultatif)"
            indication="Elle apparaît sur vos avis et dans l’annuaire. Vous pourrez la changer depuis votre profil."
            value={photoProfil}
            onChange={setPhotoProfil}
            requis={false}
            libellePlusTard="Ajouter plus tard"
          />

          <p className="text-[11px] leading-snug text-ink-muted">
            Un seul compte pour tout : chercher du travail, publier une offre, proposer vos services. Votre numéro sert
            d’identifiant et n’est jamais publié sans votre accord.
          </p>
        </>
      )}
    </div>
  );

  // La question d'entrée n'a pas encore de réponse : on n'affiche ni formulaire
  // d'établissement, ni barre d'action (le choix se fait dans la carte).
  const question = aEtablissement === null;

  // Fiche publiée avec un libellé de catégorie encore inconnu : on l'annonce AVANT de
  // quitter l'écran, sinon le gérant ne saurait jamais que sa proposition est partie
  // en modération (et il risque de la ressaisir sur une seconde fiche).
  if (proposition) {
    return (
      <div className="ecran py-3">
        <h1 className="text-xl font-bold text-ink">Votre établissement est en ligne</h1>
        <p className="mb-3 text-sm text-ink-muted">
          Merci ! Votre fiche est déjà visible par les habitants de votre quartier.
        </p>

        <div className="mb-4 rounded-md border border-primary/30 bg-primary/5 p-3">
          <p className="text-sm font-bold text-ink">Votre activité « {proposition.libelle} »</p>
          <p className="mt-1 text-[11px] leading-snug text-ink-muted">
            {proposition.statut === 'validee'
              ? 'Cette activité est déjà validée : les prochains commerçants la retrouvent dans leur liste.'
              : 'Cette activité n’existait pas encore dans l’annuaire. Elle est enregistrée sur votre fiche dès maintenant et transmise à l’équipe : une fois validée, les prochains commerçants la retrouveront dans leur liste.'}
          </p>
        </div>

        <div className="flex flex-col gap-2">
          <button
            type="button"
            className="bouton-principal w-full"
            onClick={() =>
              navigate(proposition.id ? `/etablissement/${proposition.id}` : '/', { replace: true })
            }
          >
            Voir ma fiche
          </button>
          <button type="button" className="btn-ghost w-full" onClick={() => navigate('/', { replace: true })}>
            Retour à l’accueil
          </button>
        </div>
      </div>
    );
  }

  return (
    /* L'espace sous le contenu (barre d'action incluse) n'est plus une classe de
       page : le corps de page réserve la hauteur RÉELLE du bloc fixe du bas
       (theme.css + hooks/useMesureBlocBas.js). C'est ce qui met le correctif à
       l'abri du `py-3` ci-dessous, qui écrasait l'ancienne réserve
       `espace-barre-action` dans la feuille compilée. */
    <div className="ecran py-3">
      <h1 className="text-xl font-bold text-ink">
        {question ? 'Créer mon profil' : aEtablissement ? 'Inscrire mon établissement' : 'Mon profil'}
      </h1>
      <p className="mb-3 text-sm text-ink-muted">
        {question
          ? 'Une question pour commencer : elle décide de la suite, et elle reste modifiable plus tard.'
          : aEtablissement
            ? 'Photos facultatives (ajoutables plus tard), vos produits, votre numéro.'
            : 'Votre profil suffit pour être contacté : aucune photo d’établissement.'}
      </p>

      {/* Barre de progression : uniquement pour le parcours « Oui » (3 étapes). */}
      {aEtablissement && (
        <div className="mb-4">
          <div className="mb-1 flex items-center justify-between text-[11px] font-bold uppercase tracking-wide text-ink-muted">
            <span>
              Étape {etape + 1}/{etapes.length} · {etapes[etape]}
            </span>
            <span>{Math.round(((etape + 1) / etapes.length) * 100)} %</span>
          </div>
          <div className="h-2 w-full overflow-hidden rounded-full bg-soft">
            <div
              className="h-full rounded-full bg-primary transition-all duration-300"
              style={{ width: `${((etape + 1) / etapes.length) * 100}%` }}
            />
          </div>
          <div className="mt-2 flex justify-between">
            {etapes.map((libelle, i) => (
              <button
                key={libelle}
                type="button"
                disabled={i > etape}
                onClick={() => i <= etape && setEtape(i)}
                className={`text-[11px] font-bold ${
                  i <= etape ? 'text-primary' : 'text-ink-muted/60'
                } ${i < etape ? 'underline' : ''}`}
              >
                {libelle}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* La question est mise en évidence juste au-dessus des deux réponses. */}
      {question && <h2 className="mb-2 text-base font-bold text-ink">Avez-vous un établissement ?</h2>}

      {estDemo && (
        <InfoBanner variante="demo" titre="Mode démonstration" className="mb-3">
          Le serveur est injoignable : l’inscription ne pourra pas être enregistrée maintenant.
        </InfoBanner>
      )}

      {erreur && (
        <InfoBanner variante="erreur" titre="Vérifiez ce point" className="mb-3">
          {erreur}
        </InfoBanner>
      )}

      {/* Bloc D : une fiche publique importée porte peut-être déjà ce commerce. On le
          propose AVANT la création, pour que le quartier n'affiche pas deux fois le même
          lieu (avis, photos et compteurs séparés). */}
      {reclamationInfo ? (
        <InfoBanner variante="succes" titre="Demande envoyée" className="mb-3" illustration="kiosque">
          {reclamationInfo}
        </InfoBanner>
      ) : null}

      {candidats.length > 0 ? (
        <InfoBanner
          variante="alerte"
          titre="C’est votre établissement ?"
          className="mb-3"
          actions={[
            {
              libelle: reclamationEnvoi ? 'Envoi…' : 'Oui, c’est le mien',
              onClick: () => (reclamationEnvoi ? undefined : reprendreFiche(candidats[0])),
            },
          ]}
        >
          Une fiche existe déjà à {candidats[0].distanceMetres} m : « {candidats[0].nom} »
          {candidats[0].quartier ? ` (${candidats[0].quartier})` : ''}. Si c’est le vôtre, reprenez-la : vos
          informations restent sur cette fiche, et aucune fiche en double n’est créée.
        </InfoBanner>
      ) : null}

      <section className="carte p-4">
        {question && ecranQuestion}
        {aEtablissement === false && etapeProfilSimple}
        {aEtablissement === true && etape === 0 && etapePhotos}
        {aEtablissement === true && etape === 1 && etapeTags}
        {aEtablissement === true && etape === 2 && etapeInfos}
      </section>

      {/* Le compte n'existe pas encore : il se crée ICI, à la fin du parcours. Avant, on
          renvoyait vers /connexion — l'inscripteur perdait ses photos, ses tags et sa
          position, et beaucoup abandonnaient à ce moment-là. */}
      {aEtablissement && !connecte && etape === 2 && (
        <section className="carte mt-3 p-4">
          <p className="mb-1 text-sm font-bold text-ink">Créer mon compte</p>
          <p className="mb-3 text-[11px] leading-snug text-ink-muted">
            Votre numéro sert d’identifiant et vous permettra de modifier votre fiche plus tard. Il n’est jamais
            publié sans votre accord.
          </p>
          <div className="grid grid-cols-2 gap-2">
            <label className="block">
              <span className="mb-1 block text-sm font-bold text-ink">
                Téléphone <span className="text-danger">*</span>
              </span>
              <input
                type="tel"
                value={telephoneCompte}
                onChange={(e) => setTelephoneCompte(e.target.value)}
                placeholder="07 07 12 34 56"
                className="w-full rounded-md border border-line px-3 py-3 text-sm font-semibold outline-none focus:border-primary"
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-sm font-bold text-ink">
                Mot de passe <span className="text-danger">*</span>
              </span>
              <input
                type="password"
                value={motDePasse}
                onChange={(e) => setMotDePasse(e.target.value)}
                placeholder="8 caractères minimum"
                className="w-full rounded-md border border-line px-3 py-3 text-sm outline-none focus:border-primary"
              />
            </label>
          </div>

          {/* Photo de profil du compte, AVANT l'envoi de la fiche : même requête
              d'inscription, donc rien à reprendre après coup. Facultative. */}
          <div className="mt-3">
            <PhotoUploadField
              label="Ma photo de profil (facultatif)"
              indication="Elle apparaît sur vos avis et dans l’annuaire des artisans."
              value={photoProfil}
              onChange={setPhotoProfil}
              requis={false}
              libellePlusTard="Ajouter plus tard"
            />
          </div>
        </section>
      )}

      {/* Barre d'action fixe — absente sur l'écran de question : le choix se fait
          dans la carte, il n'y a rien à valider.
          Elle est POSÉE sur la navigation basse (composant BarreActionFixe) : sa
          position vient de la hauteur RÉELLE de la navigation, mesurée au pixel
          (hooks/useMesureBlocBas.js) — c'était un `bottom-[68px]` écrit en dur, qui
          la faisait flotter avec un interstice sur les vrais téléphones. L'espace
          sous le contenu est, lui aussi, mesuré : le dernier champ se défile
          entièrement au-dessus de la barre. */}
      {!question && (
        <BarreActionFixe className="px-4 py-3">
          <div className="mx-auto flex max-w-[480px] gap-2">
            <button
              type="button"
              className="btn-ghost flex-1"
              disabled={enCours}
              onClick={() => (aEtablissement && etape > 0 ? setEtape(etape - 1) : revenirQuestion())}
            >
              <Icon name="chevronLeft" size={18} />
              Retour
            </button>
            {/* Le halo `bouton-principal--cta-majeur` est réservé au TOUT PREMIER
                CTA de l'onboarding : l'étape 0, juste après la question d'entrée
                (et l'unique bouton du parcours « profil simple »). La consigne
                est explicite : pas de halo sur tous les boutons principaux. */}
            {aEtablissement ? (
              <button
                type="button"
                className={`bouton-principal flex-[2] ${etape === 0 ? 'bouton-principal--cta-majeur' : ''}`}
                onClick={suivant}
                disabled={enCours}
              >
                {enCours ? 'Envoi…' : etape === etapes.length - 1 ? 'Publier ma fiche' : 'Suivant'}
                {!enCours && etape < etapes.length - 1 && <Icon name="chevronRight" size={18} />}
              </button>
            ) : (
              <button
                type="button"
                className={`bouton-principal flex-[2] ${etape === 0 ? 'bouton-principal--cta-majeur' : ''}`}
                onClick={enregistrerProfilSimple}
                disabled={enCours}
              >
                {enCours ? 'Enregistrement…' : 'Enregistrer mon profil'}
                {!enCours && <Icon name="check" size={18} />}
              </button>
            )}
          </div>
        </BarreActionFixe>
      )}
    </div>
  );
}

