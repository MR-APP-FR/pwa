# Fermeture terrain

La case papier reste facultative si configurée. Avec `NEXT_PUBLIC_ESP_SUMUP=true`, saisir les espèces enregistrées sur SumUp après la CB, y compris 0. Montant positif ou nul, au centime. La validation de l’enveloppe est réinitialisée si ce chiffre change. Cette ventilation est déjà incluse dans la recette et ne modifie pas l’enveloppe. Les anciennes fermetures sans montant restent lisibles. Vérifier la saisie avec `node --test scripts/esp-sumup.test.mjs` (Node 22.18+).

Avis Google · Le total est prérempli depuis le compteur partagé de l’ouverture. Sans correction, le serveur relit le compteur. Une correction explicite à zéro est conservée. Aucun minimum requis.

## Métier

Fin de journée : chiffres caisse, checklist, photo télécollecte, enveloppe, GPS ancré sur le **GPS habituel du manège** (`site.latitude/longitude`, pas l’ouverture du jour). Ordre UI : **Remarques** (seule case libre-texte, en tête) → **Rémunération** (recette / CB / confiserie si site / enfants / payes / frais) → **Points caisse** → **Tickets** → … → **Nettoyage & photo** (seau + télécollecte). Pas de sous-champs « raison » : frais > 0, parking soir = Non, nettoyage = non, et forçage réutilisent `observations` (copié en `frais_raison` / `photo_parking_raison` / `nettoyage_raison` / `force_reason` à la soumission). Nettoyage : `nettoyage_fait` + photo seau si oui. Frais déduits du calcul enveloppe. Fermeture forcée alerte Bureau ; bannières PWA pour **chaque** motif actif. Heure effective = `site_day_hours.ferme` du jour sinon `heures_semaine.ferme`.

## Écran

- Route : `/closing` (`?id=` mission planning)
- Page : [page.tsx](page.tsx) — mission via `usePlanningById`
- **Déjà soumis** : `useExistingClosingForm(site, date)` → lecture seule (banner, champs figés, photos via `LockedPhotoThumb` + URL signée, footer Retour).

## Technique

| Élément | Détail |
|---|---|
| Action | [actions.ts](actions.ts) → `submitClosingForm` |
| Prefill lock | [useExistingClosingForm](../../hooks/api/useExistingClosingForm.ts) ; hydrate une fois |
| Table | `closing_form` — upsert `onConflict: site_id,date` |
| Enveloppe | `recette − CB − payes − frais` (null → 0) ; confirmation UI avant Valider |
| Frais | `frais` numeric + `frais_raison` (= Remarque si frais > 0) |
| Nettoyage | `nettoyage_fait`, `photo_seau_*` si oui ; `nettoyage_raison` (= Remarque) si non |
| Geo | [../../lib/geo.ts](../../lib/geo.ts) `evaluateClosingForce` : distance vs GPS habituel du site (200 m) ; GPS client absent ne force que si l’ouverture du jour avait une position ; fix via [../../lib/geolocation.ts](../../lib/geolocation.ts) → `client_lat/lng` + `client_accuracy_m` (`coords.accuracy`) ou `client_geo_error` (`denied`/`timeout`/`unavailable`/`unsupported`) |
| Forçage UX | Remarque modifiable dans la modale, partagée avec le formulaire et transmise aussi pour une perte de carte seule ; titres / hints distincts (i18n `forceReason*`) |
| Deadline | [../../lib/parisTime.ts](../../lib/parisTime.ts) `getExpectedClosingDeadline` (`ferme`), minuteur stable et recalcul à la reprise. Le forçage anticipé cesse à l’échéance si aucun autre motif ne subsiste. |
| Photo | Storage `telecollecte-photos` — path en DB (`photo_url`, `photo_parking_url`, `photo_seau_url`) |
| Parking | Si `site_infos.carte_parking` : question soir `closing_form.carte_parking` ; Oui → photo ; Non → Remarque → `photo_parking_raison`. Présente le matin + absente le soir → fermeture forcée `force_parking_lost` |
| Confiserie | Si `site_infos.stand_confiserie` : champ `closing_form.confiserie` → sync `data.confiserie` |
| Partenaire | `partner_user_id` depuis `planning.double_id` |
| Trigger aval | `sync_closing_form_to_data` → table `data` (CA + confiserie CRM) |

## Transverse

- CRM lit fermeture + CA agrégé + frais dans preview PWA ; même formule enveloppe [`closing-enveloppe.ts`](../../../admin-desktop-app/lib/utils/closing-enveloppe.ts).
- Message Bureau auto si fermeture forcée (RPC) : titre `Fermeture`, corps `🔒 Fermeture forcée` + Site/Teneur/Date/Raison/`🕒 Heure de fermeture`. Motifs techniques (early / distance / GPS / carte parking) dans `meta` — la card CRM affiche **tous** les motifs actifs. Pas de notif à la teneuse.
- Nettoyage Non → RPC `report_closing_nettoyage_skipped` (Bureau).
- Parking soir → RPC `report_closing_parking_card` : Bureau selon matin/soir ; perdue dans la journée → DM à qui a ouvert ; retrouvée → Bureau. Dès qu’elle est retrouvée, plus de relance.
- Vision `fail` (Edge `closing-vision`) : DM + push à l’auteur **et** Bureau. Skip vision parking si carte soir = Non.
- Cron Edge `closing-late` : 30 min après `ferme`, sans `closing_form` et hors `planning.closed` → push + Bureau.

## Ne pas casser

- Ne pas plafonner enfants/recette côté client (fix août 2026).
- Champs numériques + frais alimentent le CRM — ne pas renommer sans migration + CRM.
- Photo = upload puis path ; bucket privé (URLs signées côté CRM et PWA lock).
- Distance fermeture vs **GPS habituel du manège** (`site.latitude/longitude`), pas vs l’ouverture du jour.

`EquipmentControl` demande les nouvelles pannes. Non enregistre [] dans `equipment_report`, Oui nécessite un motif par équipement signalé. Aucun écrasement du matin.

Le formulaire est remonté au changement d’identifiant de planning pour isoler les saisies de chaque mission.
