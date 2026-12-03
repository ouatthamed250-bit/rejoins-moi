// PromptLocalisation.jsx — « Activez la localisation » ET « désignez votre position ».
//
// RÉÉCRITURE DU BLOC B. Ce que faisait l'ancien bandeau : il proposait « Activer »
// et, en cas de refus, renvoyait aux réglages du navigateur — sans jamais dire où.
// Résultat sur le terrain : un utilisateur qui avait refusé la première demande (la
// plus fréquente, car elle tombait sans explication) restait définitivement sans
// distances, et sur iPhone la relance échouait en silence (Safari exige un geste).
//
// Ce que fait le nouveau, selon l'état RÉEL de l'autorisation (lu par le hook) :
//   - mesure REFUSÉE pour imprécision   → « Signal GPS faible » + le chiffre mesuré,
//                                          avec la carte et « Réessayer » (v57) ;
//   - recherche en cours (aucune position) → spinner + « Recherche de votre position
//                                            par satellite… », la carte comme issue ;
//   - recherche en cours (position connue) → aucun bandeau : la distance est déjà
//                                            utilisable, la mesure s'affine en silence ;
//   - GPS muet après 20 s               → « Le GPS n'a pas répondu. Choisir sur la
//                                          carte » (v57) ;
//   - recherche en échec (GPS coupé)       → « Position introuvable », avec
//                                            « Réessayer » et la carte ;
//   - rien à faire (position obtenue)      → aucun bandeau ;
//   - point choisi sur la carte            → bandeau discret qui le dit, et propose
//                                            de revenir au GPS ;
//   - refus enregistré                     → marche à suivre PRÉCISE (Android et
//                                            iPhone), plus un repli immédiat :
//                                            « choisir ma position sur la carte » ;
//   - demande jamais posée / geste requis  → on explique À QUOI ça sert, puis on
//                                            demande (le geste rend la demande
//                                            possible sur tous les navigateurs).
// Le repli par la carte est le vrai apport : sans GPS, l'utilisateur obtient quand
// même des distances, à partir d'un point qu'il a choisi lui-même.

import { Suspense, lazy, useState } from 'react';

import InfoBanner from './InfoBanner.jsx';
import { Icon, IconLoader } from './Icons.jsx';

// Chargement À LA DEMANDE : Leaflet ne descend sur le téléphone que si l'utilisateur
// ouvre la carte (voir ChoisirPosition.jsx). Le reste de l'application ne paie rien.
const ChoisirPosition = lazy(() => import('./ChoisirPosition.jsx'));

export default function PromptLocalisation({ position, className = '' }) {
  const [carteOuverte, setCarteOuverte] = useState(false);

  const obtenue = Boolean(position.position);
  const manuelle = position.source === 'manuel';
  const refusEnregistre = Boolean(position.refuser);
  const gesteRequis = Boolean(position.gesteRequis);
  const demandeRequise = Boolean(position.demandeRequise);
  // v57 : le hook écarte les mesures trop imprécises (plus de 100 m) sans rien
  // enregistrer. Il fournit le texte exact à afficher, et signale séparément un
  // GPS qui n'a rien répondu dans les 20 s.
  const avertissement = position.avertissementPrecision || null;
  const gpsMuet = Boolean(position.gpsMuet);

  function ouvrirCarte() {
    setCarteOuverte(true);
  }

  // Bandeau affiché (ou non) selon l'état. Le nom `actif` évite d'évaluer un cas
  // après l'autre : un seul message à l'écran, jamais deux qui se contredisent.
  let bandeau = null;
  if (avertissement) {
    // v57 — GPS REFUSÉ POUR IMPRÉCISION. La mesure n'a pas été enregistrée : il n'y
    // a rien à utiliser, et le dire est le seul comportement honnête. Le texte vient
    // du hook (il cite le chiffre mesuré) ; on ajoute seulement le spinner quand la
    // recherche continue, pour ne pas faire croire que tout est arrêté.
    bandeau = (
      <InfoBanner
        variante="alerte"
        titre="Signal GPS faible"
        className={className}
        actions={[
          { libelle: 'Choisir sur la carte', onClick: ouvrirCarte },
          { libelle: 'Réessayer', onClick: () => position.relancer?.() },
        ]}
      >
        {avertissement}
        {position.loading ? (
          <span className="mt-1 flex items-center gap-1.5 font-semibold text-ink">
            <IconLoader size={12} className="shrink-0 text-primary" />
            Recherche de votre position par satellite…
          </span>
        ) : null}
      </InfoBanner>
    );
  } else if (position.loading && !obtenue) {
    // La recherche peut durer : 20 s de délai pour le vrai GPS. On le DIT, avec un
    // spinner, au lieu de laisser un écran muet — c'est la plainte « on dirait que
    // c'est bloqué ». L'écoute continue ; la carte reste une issue immédiate.
    bandeau = (
      <InfoBanner
        variante="info"
        titre={
          <span className="flex items-center gap-1.5">
            <IconLoader size={13} className="shrink-0 text-primary" />
            Recherche de votre position par satellite…
          </span>
        }
        className={className}
        actions={[{ libelle: 'Choisir sur la carte', onClick: ouvrirCarte }]}
      >
        {position.rechercheLongue
          ? 'Le GPS satellite peut mettre 20 secondes à accrocher : sortez à l’air libre, ou choisissez votre position sur la carte.'
          : 'Accrochage des satellites en cours : gardez le téléphone à l’extérieur si possible. Vous pouvez aussi choisir votre position sur la carte.'}
      </InfoBanner>
    );
  } else if (position.loading) {
    // Une position (mémorisée) est déjà utilisable : on la garde à l'écran et on
    // l'affine en silence, sans bandeau qui pousserait le contenu.
    bandeau = null;
  } else if (obtenue && !manuelle) {
    bandeau = null; // position GPS : rien à demander, rien à expliquer
  } else if (obtenue && manuelle) {
    bandeau = (
      <InfoBanner
        variante="info"
        titre="Position choisie sur la carte"
        className={className}
        actions={[
          { libelle: 'Changer de point', onClick: ouvrirCarte },
          { libelle: 'Revenir au GPS', onClick: () => position.relancer?.() },
        ]}
      >
        Les distances partent de ce point, jusqu’à ce que vous en changiez. Ce n’est pas une mesure
        GPS.
      </InfoBanner>
    );
  } else if (refusEnregistre) {
    bandeau = (
      <InfoBanner
        variante="alerte"
        titre="Localisation bloquée pour ce site"
        className={className}
        actions={[
          { libelle: 'Choisir sur la carte', onClick: ouvrirCarte },
          { libelle: 'Réessayer', onClick: () => position.relancer?.() },
        ]}
      >
        {position.error || "Aucune distance n'est affichée sans autorisation."}{' '}
        <span className="font-bold">Pour la débloquer :</span> touchez le cadenas (ou les trois
        points) à côté de l’adresse du site, puis « Autorisations » → « Position » → « Autoriser ».
        Sur iPhone : Réglages → Safari → Position → « Demander ». Vous pouvez aussi désigner votre
        position sur la carte tout de suite.
      </InfoBanner>
    );
  } else if (gesteRequis) {
    bandeau = (
      <InfoBanner
        variante="alerte"
        titre="Autorisez la localisation"
        className={className}
        actions={[
          { libelle: 'Activer', onClick: () => position.relancer?.() },
          { libelle: 'Choisir sur la carte', onClick: ouvrirCarte },
        ]}
      >
        {position.error || 'Le navigateur a besoin que vous touchiez « Activer » pour demander la position.'}
      </InfoBanner>
    );
  } else if (gpsMuet) {
    // v57 — les 20 s du délai sont écoulées sans aucune mesure : « Le GPS n'a pas
    // répondu » n'est pas une supposition, c'est le constat du navigateur. Le bouton
    // demandé est posé en pleine largeur (et non dans la colonne d'actions à droite,
    // où un libellé de cette longueur écraserait le texte).
    bandeau = (
      <InfoBanner variante="alerte" titre="Le GPS n'a pas répondu" className={className}>
        Aucune mesure reçue en 20 secondes : le GPS a besoin de voir le ciel, ou de votre doigt sur
        la carte.
        <button
          type="button"
          onClick={ouvrirCarte}
          className="mt-1.5 flex w-full items-center justify-center gap-1.5 rounded-md border border-amber-300 bg-white/80 px-2 py-1.5 text-[11px] font-bold text-amber-900"
        >
          <Icon name="mapPin" size={13} />
          Le GPS n'a pas répondu. Choisir sur la carte
        </button>
        <button
          type="button"
          onClick={() => position.relancer?.()}
          className="mt-1 text-[11px] font-bold text-amber-900 underline"
        >
          Réessayer
        </button>
      </InfoBanner>
    );
  } else if (position.error) {
    // Échec sans refus enregistré : GPS coupé ou délai dépassé. Deux issues
    // concrètes, et le message du hook dit laquelle s'applique.
    bandeau = (
      <InfoBanner
        variante="alerte"
        titre="Position introuvable"
        className={className}
        actions={[
          { libelle: 'Réessayer', onClick: () => position.relancer?.() },
          { libelle: 'Choisir sur la carte', onClick: ouvrirCarte },
        ]}
      >
        {position.error}
      </InfoBanner>
    );
  } else {
    bandeau = (
      <InfoBanner
        variante="alerte"
        titre="Localisation désactivée"
        className={className}
        actions={[
          { libelle: 'Activer', onClick: () => position.relancer?.() },
          { libelle: 'Choisir sur la carte', onClick: ouvrirCarte },
        ]}
      >
        Activez la localisation pour voir les établissements proches de vous.{' '}
        {demandeRequise
          ? 'Le téléphone affichera une demande d’autorisation : acceptez-la pour que les distances apparaissent.'
          : null}
      </InfoBanner>
    );
  }

  return (
    <>
      {bandeau}
      {carteOuverte && (
        <Suspense fallback={null}>
          <ChoisirPosition
            ouvert={carteOuverte}
            onFermer={() => setCarteOuverte(false)}
            centre={position.position}
            onValider={(lat, lng) => {
              position.choisirPosition?.(lat, lng);
              setCarteOuverte(false);
            }}
            onGps={() => position.relancer?.()}
          />
        </Suspense>
      )}
    </>
  );
}
