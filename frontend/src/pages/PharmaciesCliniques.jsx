// PharmaciesCliniques.jsx — Section séparée (voir maquette "4. Pharmacies & Cliniques")
//
// IMPORTANT — traitement volontairement différent du reste de l'app (§6) :
// - Design vert/blanc (couleurs --color-health-*, PAS les couleurs orange)
// - PAS de notes, PAS d'avis, PAS de commentaires ici (déontologie médicale)
// - Affichage minimal : nom, type (avec icône distincte), badge De garde / Non de garde,
//   distance, boutons Appeler / Itinéraire
// - Bascule Liste / Carte
// - Mention discrète en bas : « Statut mis à jour par l'établissement, à confirmer
//   par téléphone en cas d'urgence. »
//
// DÉCISIONS À SIGNALER :
//  - Le « mode Carte » affiche une carte schématique (positionnement relatif sur un
//    canevas), PAS un fond de plan cartographique : aucune librairie de cartographie
//    n'est installée (la stack du README n'en prévoit pas) et le chargement de tuiles
//    Google/OSM coûte cher en données mobiles. Le bouton « Itinéraire » ouvre
//    Google Maps, ce qui est l'usage réel sur le terrain.
//  - Aucun compteur de visites/utilisateurs, aucun classement par popularité :
//    l'ordre est « de garde d'abord », puis distance croissante (cf. backend).
//  - Le statut de garde est auto-déclaré par l'établissement : d'où l'avertissement
//    de responsabilité, obligatoire.
//  - AUCUN JEU DE DÉMONSTRATION ICI (bloc H du 12/10) : la page a longtemps comblé une
//    liste vide avec SANTE_DEMO. Afficher des exemples revenait à faire passer des
//    données inventées pour un annuaire réel — inacceptable sur une page de santé.
//    Désormais :
//      • serveur injoignable -> on le dit, et on n'affiche rien ;
//      • serveur joignable et 0 fiche -> « Cette liste arrive bientôt ».
//
// DEUX SOURCES, UNE SEULE LISTE (27/11) : la page affichait « Aucune pharmacie » alors
// que 2 277 fiches de catégorie `sante` étaient en base depuis l'import OpenStreetMap.
// L'API fusionne maintenant les fiches créées par les établissements (collection
// `HealthFacility`, avec statut de garde) et les fiches importées (`Establishment` de
// catégorie `sante`). Le filtrage par type et par statut se fait CÔTÉ SERVEUR : la page
// ne reçoit que les 60 fiches à afficher, mais elle connaît le total exact (`total`) et
// le nombre de fiches de garde (`totalDeGarde`) — le compteur annoncé est donc le vrai,
// pas le nombre de lignes reçues.

import { useCallback, useEffect, useMemo, useState } from 'react';

import HealthListItem from '../components/HealthListItem.jsx';
import EmptyState from '../components/EmptyState.jsx';
import InfoBanner from '../components/InfoBanner.jsx';
import PromptLocalisation from '../components/PromptLocalisation.jsx';
import { Icon, IconLoader } from '../components/Icons.jsx';
import { api } from '../utils/api/client.js';
import { urlItineraire, distanceDepuis } from '../utils/distance.js';
import { AVERTISSEMENT_GARDE } from '../data/demoData.js';
import { useGeolocation } from '../hooks/useGeolocation.js';

const FILTRES_TYPE = [
  { cle: 'tous', libelle: 'Tout' },
  { cle: 'pharmacie', libelle: 'Pharmacies' },
  { cle: 'clinique', libelle: 'Cliniques' },
];

const LIMITE_AFFICHEE = 60;

export default function PharmaciesCliniques() {
  const position = useGeolocation();
  const [type, setType] = useState('tous');
  const [deGardeSeulement, setDeGardeSeulement] = useState(false);
  const [affichage, setAffichage] = useState('liste'); // 'liste' | 'carte'
  const [bruts, setBruts] = useState([]);
  const [total, setTotal] = useState(0);
  const [totalDeGarde, setTotalDeGarde] = useState(0);
  const [chargement, setChargement] = useState(true);
  const [horsLigne, setHorsLigne] = useState(false);
  const [avertissement, setAvertissement] = useState(AVERTISSEMENT_GARDE);
  // Numéros déjà révélés dans cette visite (id -> numéro). Rien n'est persisté :
  // fermer la page efface tout, et aucune liste ne contient de numéro.
  const [contacts, setContacts] = useState({});
  const [erreurAppel, setErreurAppel] = useState('');

  // Les filtres partent AU SERVEUR : c'est lui qui voit les 2 277 fiches, pas la page.
  // Filtrer ici sur les 60 lignes reçues ferait croire, par exemple, qu'il n'y a aucune
  // clinique alors que 1 310 existent.
  const charger = useCallback(async () => {
    setChargement(true);
    try {
      const requete = new URLSearchParams({ limit: String(LIMITE_AFFICHEE) });
      if (type !== 'tous') requete.set('type', type);
      if (deGardeSeulement) requete.set('deGarde', 'true');
      if (position.position) {
        requete.set('lat', position.position.lat);
        requete.set('lng', position.position.lng);
      }
      const reponse = await api.get(`/health-facilities?${requete.toString()}`, { auth: false });
      const items = reponse.items || [];
      setBruts(items);
      // `total` : total exact renvoyé par l'API ; à défaut, ce qui est affiché.
      setTotal(Number.isFinite(Number(reponse.total)) ? Number(reponse.total) : items.length);
      setTotalDeGarde(Number(reponse.totalDeGarde) || 0);
      if (reponse.avertissement) setAvertissement(reponse.avertissement);
      setHorsLigne(false);
    } catch {
      // Serveur injoignable : on n'affiche AUCUN exemple (bloc H). Une liste vide et
      // un message honnête valent mieux qu'un annuaire inventé sur une page de santé.
      setBruts([]);
      setTotal(0);
      setTotalDeGarde(0);
      setHorsLigne(true);
    } finally {
      setChargement(false);
    }
  }, [position.position, type, deGardeSeulement]);

  useEffect(() => {
    charger();
  }, [charger]);

  // Le serveur a déjà filtré et trié ; on ne recalcule ici que la distance, qui dépend de
  // la position du téléphone (elle peut arriver APRÈS la réponse de l'API).
  const liste = useMemo(() => {
    const avecDistance = bruts.map((s) => ({
      ...s,
      distanceKm: s.distanceKm ?? (position.position ? distanceDepuis(position.position, s) : null),
    }));
    return avecDistance.sort((a, b) => {
      if (a.deGarde !== b.deGarde) return a.deGarde ? -1 : 1;
      return (a.distanceKm ?? Number.POSITIVE_INFINITY) - (b.distanceKm ?? Number.POSITIVE_INFINITY);
    });
  }, [bruts, position.position]);

  // Aucun filtre actif : la liste vide signifie alors « répertoire vide », seule
  // situation où l'on annonce que la liste arrive bientôt.
  const sansFiltre = type === 'tous' && !deGardeSeulement;

  /**
   * « Appeler » : le numéro n'est PAS dans la liste publique (correctif P0).
   * On le demande au clic, une fois, puis on garde la réponse en mémoire pour la
   * durée de la visite — inutile de consommer deux fois le plafond de 30/heure.
   */
  async function appeler(s) {
    setErreurAppel('');
    let telephone = contacts[s.id];

    if (!telephone) {
      try {
        const reponse = await api.get(`/establishments/${s.id}/contact`, { auth: false });
        telephone = String(reponse?.telephone || '').replace(/\s/g, '');
        if (!telephone) throw new Error('Numéro non publié pour cette fiche.');
        setContacts((prec) => ({ ...prec, [s.id]: telephone }));
      } catch (err) {
        setErreurAppel(
          err?.message ||
            'Le numéro est momentanément indisponible. Réessayez dans un instant.'
        );
        return;
      }
    }

    window.location.href = `tel:${telephone}`;
  }
  function itineraire(s) {
    const loc = s.localisation;
    if (!loc) return;
    window.open(urlItineraire(loc.lat, loc.lng), '_blank', 'noopener,noreferrer');
  }

  /** Carte schématique : les points sont placés selon leurs coordonnées relatives. */
  function CarteSchematique() {
    const points = liste.filter((s) => s.localisation);
    if (points.length === 0) {
      return <EmptyState icone="mapPin" titre="Aucune coordonnée disponible" />;
    }
    const lats = points.map((p) => p.localisation.lat);
    const lngs = points.map((p) => p.localisation.lng);
    const minLat = Math.min(...lats);
    const maxLat = Math.max(...lats);
    const minLng = Math.min(...lngs);
    const maxLng = Math.max(...lngs);
    const etendueLat = maxLat - minLat || 0.01;
    const etendueLng = maxLng - minLng || 0.01;

    return (
      <div
        className="relative h-80 w-full overflow-hidden rounded-lg border border-health/30 bg-health-light"
        aria-label="Carte schématique des pharmacies et cliniques"
        role="img"
      >
        {points.map((s) => {
          const x = 6 + (1 - (s.localisation.lng - minLng) / etendueLng) * 88;
          const y = 6 + (1 - (s.localisation.lat - minLat) / etendueLat) * 88;
          return (
            <button
              key={s.id}
              type="button"
              title={`${s.nom}${s.distanceKm != null ? ` · ${s.distanceKm.toFixed(1)} km` : ''}`}
              onClick={() => itineraire(s)}
              style={{ left: `${x}%`, top: `${y}%` }}
              className="absolute -translate-x-1/2 -translate-y-1/2"
            >
              <span
                className={`flex h-8 w-8 items-center justify-center rounded-full border-2 border-white shadow ${
                  s.deGarde ? 'bg-health text-white' : 'bg-white text-health-dark'
                }`}
              >
                <Icon name={s.type === 'pharmacie' ? 'pharmacy' : 'hospital'} size={16} />
              </span>
            </button>
          );
        })}

        {/* Position de l'utilisateur */}
        {position.position && (
          <span
            className="absolute -translate-x-1/2 -translate-y-1/2"
            style={{
              left: `${6 + (1 - (position.lng - minLng) / etendueLng) * 88}%`,
              top: `${6 + (1 - (position.lat - minLat) / etendueLat) * 88}%`,
            }}
            title="Votre position"
          >
            <span className="block h-3 w-3 animate-breathe rounded-full bg-primary ring-4 ring-primary/25" />
          </span>
        )}

        <p className="absolute bottom-1 left-2 text-[10px] font-semibold text-health-dark/70">
          Vue schématique — touchez un repère pour l’itinéraire
        </p>
      </div>
    );
  }

  return (
    <div className="ecran py-3">
      {/* En-tête vert (§6) — aucune note, aucun avis, aucune étoile sur cette page */}
      <section className="mb-3">
        <h1 className="text-xl font-bold text-health-dark">Pharmacies & Cliniques</h1>
        <p className="text-sm text-ink-muted">
          {chargement && bruts.length === 0
            ? 'Recherche des établissements autour de vous…'
            : horsLigne
              ? 'Liste momentanément indisponible.'
              : total === 0 && sansFiltre
                ? 'Aucune pharmacie ni clinique enregistrée pour l’instant.'
                : `${total} établissement${total > 1 ? 's' : ''}, dont ${totalDeGarde} de garde.`}
        </p>
        {!chargement && !horsLigne && total > bruts.length && (
          <p className="text-[11px] text-ink-muted">
            {bruts.length} fiches affichées sur {total}
            {position.position ? ' : les plus proches de vous d’abord.' : '.'}
          </p>
        )}
      </section>

      {/* Filtres : type + statut de garde + bascule liste/carte */}
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <div className="flex gap-1 rounded-md bg-health-light p-1">
          {FILTRES_TYPE.map((f) => (
            <button
              key={f.cle}
              type="button"
              onClick={() => setType(f.cle)}
              className={`rounded-sm px-3 py-1.5 text-xs font-bold transition ${
                type === f.cle ? 'bg-health text-white' : 'text-health-dark'
              }`}
            >
              {f.libelle}
            </button>
          ))}
        </div>

        <button
          type="button"
          onClick={() => setDeGardeSeulement((v) => !v)}
          aria-pressed={deGardeSeulement}
          className={`rounded-full border px-3 py-1.5 text-xs font-bold transition ${
            deGardeSeulement ? 'border-health bg-health text-white' : 'border-health/40 text-health-dark'
          }`}
        >
          De garde uniquement
        </button>

        <div className="ml-auto flex gap-1 rounded-md bg-health-light p-1">
          {[
            { cle: 'liste', libelle: 'Liste', icone: 'grid' },
            { cle: 'carte', libelle: 'Carte', icone: 'mapPin' },
          ].map((v) => (
            <button
              key={v.cle}
              type="button"
              onClick={() => setAffichage(v.cle)}
              className={`flex items-center gap-1 rounded-sm px-2.5 py-1.5 text-xs font-bold transition ${
                affichage === v.cle ? 'bg-white text-health-dark shadow-card-health' : 'text-health-dark'
              }`}
            >
              <Icon name={v.icone} size={14} />
              {v.libelle}
            </button>
          ))}
        </div>
      </div>

      {horsLigne && (
        <InfoBanner
          variante="alerte"
          titre="Liste momentanément indisponible"
          className="mb-3"
          illustration="horsLigne"
        >
          Le serveur Rejoins’Moi est injoignable : aucune pharmacie ni clinique ne peut être
          affichée pour l’instant. Aucune liste d’exemple n’est présentée ici — vous ne verriez
          pas de vrais établissements.
        </InfoBanner>
      )}

      <PromptLocalisation position={position} className="mb-3" />

      {erreurAppel && (
        <InfoBanner variante="alerte" titre="Numéro indisponible" className="mb-3">
          {erreurAppel}
        </InfoBanner>
      )}

      {position.depuisCache && position.position && !chargement && (
        <InfoBanner variante="info" className="mb-3">
          Distances basées sur votre dernière position enregistrée.
        </InfoBanner>
      )}

      {/* Bouton d'actualisation de la position GPS : force une nouvelle mesure et relance la recherche par proximité. */}
      <button
        type="button"
        onClick={() => position.actualiser?.()}
        className="btn-health-ghost w-full flex items-center justify-center gap-1.5 py-2 text-xs font-bold text-health-dark border border-health/40 rounded-md mb-3"
        disabled={position.loading}
      >
        {position.loading ? (
          <>
            <IconLoader size={14} className="animate-spin shrink-0" /> Actualisation…
          </>
        ) : (
          <>
            <Icon name="mapPin" size={15} className="shrink-0" />
            Actualiser ma position
          </>
        )}
      </button>

      {chargement && bruts.length === 0 ? (
        <EmptyState chargement titre="Recherche des établissements de santé…" />
      ) : horsLigne ? (
        /* Serveur injoignable (bloc H) : AUCUNE fiche, exemples compris. */
        <EmptyState
          icone="pharmacy"
          titre="Liste momentanément indisponible"
          description="Le serveur ne répond pas pour le moment. Réessayez dans un instant : aucun établissement d’exemple n’est affiché ici."
          action={{ libelle: 'Réessayer', onClick: charger }}
          illustration="horsLigne"
        />
      ) : bruts.length === 0 && total === 0 && sansFiltre ? (
        /* Serveur joignable, mais ZÉRO fiche enregistrée : on l'annonce honnêtement
           plutôt que de meubler. */
        <EmptyState
          icone="pharmacy"
          titre="Cette liste arrive bientôt"
          description="Aucune pharmacie ni clinique n’est encore enregistrée dans Rejoins’Moi. Les fiches seront ajoutées par les établissements eux-mêmes : cette page ne contiendra jamais de fiche d’exemple."
          illustration="pharmacie"
          classeIllustration="text-health"
        />
      ) : bruts.length === 0 ? (
        <EmptyState
          icone="pharmacy"
          titre="Aucun établissement trouvé"
          description={
            deGardeSeulement
              ? 'Aucune fiche n’a déclaré être de garde pour le moment. Le statut de garde est renseigné par l’établissement lui-même, et se confirme par téléphone : désactivez « De garde uniquement » pour voir toutes les fiches.'
              : 'Aucune fiche ne correspond à ce type pour l’instant. Essayez « Tout » pour afficher les pharmacies et les cliniques.'
          }
          illustration="pharmacie"
          classeIllustration="text-health"
        />
      ) : affichage === 'carte' ? (
        <CarteSchematique />
      ) : (
        <div className="flex flex-col gap-2">
          {liste.map((s) => (
            <HealthListItem
              key={s.id}
              etablissement={s}
              onAppeler={() => appeler(s)}
              onItineraire={() => itineraire(s)}
            />
          ))}
        </div>
      )}

      {/* Mention de responsabilité obligatoire (§6) */}
      <p className="mt-4 rounded-md bg-health-light px-3 py-2 text-center text-[11px] leading-snug text-health-dark">
        {avertissement}
      </p>
    </div>
  );
}

