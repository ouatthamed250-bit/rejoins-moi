// nettoyer-abonnements-push.js — Supprime les abonnements Web Push qui ne
// correspondent plus à un compte actif.
//
// Usage :
//   node scripts/nettoyer-abonnements-push.js             -> mode DRY-RUN (aucune écriture)
//   node scripts/nettoyer-abonnements-push.js --apply     -> supprime réellement
//
// POURQUOI CE SCRIPT
// Un abonnement push (`AbonnementPush`, un document par utilisateur) contient
// l'endpoint du service de push du navigateur : c'est un identifiant d'appareil,
// pas une donnée anodine. Il reste utile tant que le compte vit — mais il devient
// un déchet (et une fuite potentielle : l'appareil reçoit encore des notifications
// pour un compte qui n'existe plus) dès que le compte disparaît.
//
// DEUX CAS SONT TRAITÉS, séparément dans le rapport :
//   1. ORPHELIN DUR — le document `users` référencé n'existe plus (comptes
//      réellement supprimés par scripts/supprimer-comptes.js, import, nettoyage
//      manuel…). C'est le cas historique.
//   2. COMPTE SUPPRIMÉ — `User.supprimeAt` est renseigné : la suppression depuis
//      l'application ANONYMISE le compte au lieu de le détruire (voir
//      services/suppressionCompte.js), l'abonnement survit donc au lien.
//
// CE QU'IL NE FAIT PAS : il ne touche ni aux comptes, ni aux abonnements payés,
// ni aux abonnements push d'un compte actif — même suspendu ou inactif, un compte
// dont `supprimeAt` est vide garde son abonnement.
//
// REJOUABLE : relancer le script ne supprime plus rien une fois la base propre.

import 'dotenv/config';
import mongoose from 'mongoose';
import { connectDB, getMongoDbName } from '../src/config/db.js';
import User from '../src/models/User.js';
import AbonnementPush from '../src/models/AbonnementPush.js';

const APPLY = process.argv.includes('--apply');

async function connect() {
  const ok = await connectDB({ reessais: false, silencieux: true });
  if (!ok) {
    console.error('MongoDB indisponible : renseignez MONGODB_URI dans backend/.env.');
    process.exit(1);
  }
  console.log(`Base : ${getMongoDbName()} | hôte : ${mongoose.connection.host}`);
  console.log(APPLY ? 'MODE APPLY (suppression réelle)' : 'MODE DRY-RUN (aucune écriture)');
  console.log('');
}

/**
 * Classe chaque abonnement selon l'état du compte qu'il référence.
 * Un seul aller-retour : $lookup joint la collection `users`.
 */
async function classer() {
  const lignes = await AbonnementPush.aggregate([
    {
      $lookup: {
        from: User.collection.name,
        localField: 'user',
        foreignField: '_id',
        as: 'compte',
      },
    },
    {
      $project: {
        user: 1,
        createdAt: 1,
        compteTrouve: { $gt: [{ $size: '$compte' }, 0] },
        supprimeAt: { $arrayElemAt: ['$compte.supprimeAt', 0] },
      },
    },
    { $sort: { createdAt: 1 } },
  ]);

  const orphelins = []; // le compte n'existe plus du tout
  const comptesSupprimes = []; // le compte existe mais a été supprimé (anonymisé)
  const actifs = []; // compte vivant : on n'y touche pas

  for (const ligne of lignes) {
    if (!ligne.user) orphelins.push(ligne);
    else if (!ligne.compteTrouve) orphelins.push(ligne);
    else if (ligne.supprimeAt) comptesSupprimes.push(ligne);
    else actifs.push(ligne);
  }

  return { total: lignes.length, orphelins, comptesSupprimes, actifs };
}

/** Affiche une liste bornée : un rapport lisible plutôt qu'un mur de lignes. */
function lister(titre, lignes, limite = 20) {
  console.log(`${titre} : ${lignes.length}`);
  for (const ligne of lignes.slice(0, limite)) {
    const date = ligne.createdAt ? new Date(ligne.createdAt).toISOString().slice(0, 10) : 'date inconnue';
    console.log(`  · abonnement ${String(ligne._id)} -> compte ${ligne.user || '(absent)'} (créé le ${date})`);
  }
  if (lignes.length > limite) console.log(`  … et ${lignes.length - limite} autre(s)`);
}

async function main() {
  await connect();

  const avant = await classer();
  const cibles = [...avant.orphelins, ...avant.comptesSupprimes];

  lister('Orphelins (document users introuvable)', avant.orphelins);
  lister('Comptes supprimés (supprimeAt renseigné)', avant.comptesSupprimes);
  console.log(`Comptes actifs (conservés) : ${avant.actifs.length}`);
  console.log(`Total abonnements : ${avant.total}`);
  console.log('');

  if (!cibles.length) {
    console.log('Rien à nettoyer : aucun abonnement orphelin.');
  } else if (!APPLY) {
    console.log(`DRY-RUN : ${cibles.length} abonnement(s) seraient supprimés.`);
    console.log('Relancez avec --apply pour écrire réellement.');
  } else {
    // Suppression par identifiants EXACTS : aucune requête de type « tout ce qui
    // ne correspond pas » ne peut déborder sur un compte actif.
    const ids = cibles.map((ligne) => ligne._id);
    const { deletedCount } = await AbonnementPush.deleteMany({ _id: { $in: ids } });
    console.log(`APPLY : ${deletedCount} abonnement(s) supprimés.`);

    const apres = await classer();
    console.log('');
    console.log(
      `Contrôle après nettoyage : total ${apres.total}, orphelins ${apres.orphelins.length}, ` +
        `comptes supprimés ${apres.comptesSupprimes.length}, actifs ${apres.actifs.length}.`
    );
  }

  await mongoose.connection.close();
}

main().catch(async (err) => {
  console.error('Échec du nettoyage :', err.message);
  try {
    await mongoose.connection.close();
  } catch {
    /* rien à fermer */
  }
  process.exit(1);
});
