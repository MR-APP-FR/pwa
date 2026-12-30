# Ouverture terrain

Omettre le stock ne bloque jamais l’ouverture et ne déclenche aucune alerte feuilles. Préserver la différence entre vide et zéro (stock épuisé). L’alerte tickets reste indépendante. Avant activation, la colonne texte historique reçoit une chaîne vide si le champ est omis. Après migration et activation, elle reçoit NULL.

## Métier

Le teneur (ou le double) valide l’ouverture du manège : stock de feuilles de jour facultatif, tickets, fond caisse (**montant par site** via `site_infos.fond_caisse`, défaut 100 €), observations, GPS **vs GPS habituel du manège** (`site.latitude/longitude`, seuil 200 m), chrono **lundi** (2 min 25–35, sinon retry puis alerte Bureau + intervention urgente), option carte parking si configurée sur le site. Trop loin ou GPS absent → **ouverture forcée** (Remarque obligatoire) + alerte Bureau. Seuils stock : feuilles renseignées < 10 ou tickets < 500 → alerte Bureau (idempotent site × jour × type). **Lundi uniquement** : panneaux, rouleaux CB, ustensiles, fournitures et entretien. Musique le lundi et les autres jours si configurée. Données (`opening_form.panneaux` / `affaires`) ; manquants → Bureau `monday_opening_issues` ; **pompons** si `site_infos.pompon` → `daily_info.pompon`.

## Écran

- Route : `/opening` (souvent `?id=` mission planning)
- Page : [page.tsx](page.tsx) — mission via `usePlanningById` (pas le triplet 3 mois)
- **Déjà soumis** : `useExistingOpeningForm(site, date)` → lecture seule (banner, champs `readOnly`/`disabled`, footer Retour seul, photo nettoyage via `LockedPhotoThumb` + URL signée). Même pattern que fermeture.

## Technique

| Élément | Détail |
|---|---|
| Action | [actions.ts](actions.ts) → `submitOpeningForm` |
| Prefill lock | [useExistingOpeningForm](../../hooks/api/useExistingOpeningForm.ts) — `opening_form` + `daily_info` ; hydrate une fois via `useRef` |
| Chrono | [chrono.ts](chrono.ts) — lundi uniquement, bornes 145–155 s ; section juste avant remarques ; roulette min/s (`FormDurationInput` `readOnly` si lock) |
| Stock | [OpeningChecks](../../components/forms/OpeningChecks.tsx) — panneaux collés/volants + affaires (reste si absent) ; prop `disabled` si lock |
| Retard | [late-opening-actions.ts](late-opening-actions.ts) → RPC `report_late_opening_to_bureau` (titre `Ouverture`, corps `⏰ Ouverture en retard` + Site/Teneur/Date/Raison/`🕒 Heure d'ouverture`) ; enrichi au submit `opening_form` |
| Table | `opening_form` — upsert `onConflict: site_id,date` ; colonnes JSON `panneaux`, `affaires` |
| Geo | [../../lib/geo.ts](../../lib/geo.ts) `evaluateOpeningForce` vs GPS habituel du site ; fix [../../lib/geolocation.ts](../../lib/geolocation.ts) |
| Forçage UX | Remarque modifiable dans la modale (1 à 500 caractères après trim), partagée avec le formulaire ; trop loin / GPS KO |
| Colonnes récentes | `client_lat`, `client_lng`, `client_accuracy_m`, `client_geo_error`, `force_reason` / `force_distance_m` / `force_geo_failed`, `chrono_seconds`, parking, `panneaux`, `affaires` |
| RPC forçage | `report_forced_opening_to_bureau` — Bureau titre `Ouverture` / corps `🔒 Ouverture forcée` |
| RPC | `report_chrono_out_of_range` — message canal `bureau` + `intervention` urgente |
| RPC stock | `report_opening_low_stock_to_bureau` — Bureau si feuilles/FDJ < 10 (`opening_low_feuilles`, corps `📄 Feuilles niveau bas`) ou tickets < 500 (`opening_low_tickets`, `🎟️ Tickets niveau bas`) |
| RPC du lundi | `report_monday_opening_issues_to_bureau` — kind `monday_opening_issues` si panneau/affaire manquant |
| Config site | `site_infos` / hook `useSiteTerrainConfig` (`fond_caisse`, `stand_confiserie`, `carte_parking`, `pompon`) |
| Carte parking | Non à l’ouverture → RPC `report_parking_card_missing` (Bureau absente / toujours absente + message zone). Si le dernier état connu était présente : DM + push à cette personne. Oui après une absence → RPC `report_parking_card_present` (Bureau retrouvée). Dès qu’elle est retrouvée, plus de relance. |
| RLS | Binôme planifié (`planning.user_id` / `double_id`) |

`user_id` = dernier soumetteur via `requireEmployeeSession()`.

## Transverse

- CRM : day-board [ouverture](../../../admin-desktop-app/app/(dashboard)/crm/ouverture/) + historique forms ; icône ⚠️ si ouverture forcée / GPS hors zone vs manège ; preview PWA affiche les contrôles renseignés ; alerte « Parking absent » si Non ; alertes stock bas sur canal Bureau (lecture seule).
- Cron Edge `opening-late` : push + Bureau si créneau matin/après-midi sans ouverture ; à 16h Paris, second message Bureau si toujours pas ouvert. Skip si `planning.closed`. Heure attendue = `site_day_hours.ouvre` du jour sinon fiche. Le prompt retard accueil utilise la même heure.
- `EquipmentControl` et `useEquipment` imposent une réponse par sujet actif + manège. OK, panne(s), impossible justifié. Aucune clôture depuis la nouvelle ouverture.
- Ancien client uniquement, signalement panne via `daily_info` : trigger `create_intervention_from_panne` en **SECURITY DEFINER** (écrit `intervention` + `intervention_event` sans bloquer le teneur — fix `gre_fix_panne_trigger_security_definer`).

## Ne pas casser

- Toujours upsert, jamais insert seul.
- Coords GPS : validation serveur dans `actions.ts`.
- Chrono : **lundi** seulement ; secondes entières ; 1er hors borne = retry UI ; 2e = Bureau + ticket « chrono mal calibré à XminYsec ».
- Stock bas : un message Bureau par site × jour × seuil (`opening_low_feuilles` / `opening_low_tickets`), pas de spam au re-submit.
- Date mission = ISO Paris, pas `new Date()` brut côté serveur.

## Saisie simplifiée · 30 décembre 2026

Migration PWA 20261230120000_simple_faults. Huit motifs maximum par sujet. Autre impose une précision. À l’ouverture, une absence de saisie (unreported) ne confirme aucun bon fonctionnement et ne répond à aucune demande. Les motifs historiques up et down restent lisibles et sont rapprochés du choix lift. Les cartes CRM affichent le nombre cumulé de signalements (report_count), distinct des signalements de la période. Les demandes ciblées restent facultatives.

Le formulaire est remonté au changement d’identifiant de planning pour isoler les saisies de chaque mission.
