# Fermeture terrain

## Métier

Fin de journée : chiffres caisse, checklist, photo télécollecte, enveloppe, GPS ancré sur le **GPS habituel du manège** (`site.latitude/longitude`, pas l’ouverture du jour). Ordre UI : **Remarques** (seule case libre-texte, en tête) → **Rémunération** (recette / CB / confiserie si site / enfants / payes / frais) → **Points caisse** → **Tickets** → … → **Nettoyage & photo** (seau + télécollecte). Pas de sous-champs « raison » : frais > 0, parking sans photo, nettoyage = non, et forçage réutilisent `observations` (copié en `frais_raison` / `photo_parking_raison` / `nettoyage_raison` / `force_reason` à la soumission). Nettoyage : `nettoyage_fait` + photo seau si oui. Frais déduits du calcul enveloppe. Fermeture forcée alerte Bureau ; bannières PWA pour **chaque** motif actif. Heure effective = `site_day_hours.ferme` du jour sinon `heures_semaine.ferme`.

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
| Forçage UX | Modale confirme ; motif = Remarque en tête (pas de 2ᵉ textarea) ; titres / hints distincts (i18n `forceReason*`) |
| Deadline | [../../lib/parisTime.ts](../../lib/parisTime.ts) `getExpectedClosingDeadline` (`ferme`) |
| Photo | Storage `telecollecte-photos` — path en DB (`photo_url`, `photo_parking_url`, `photo_seau_url`) |
| Parking | Si `site_infos.carte_parking` : photo carte **ou** Remarque → `photo_parking_raison` |
| Confiserie | Si `site_infos.stand_confiserie` : champ `closing_form.confiserie` → sync `data.confiserie` |
| Partenaire | `partner_user_id` depuis `planning.double_id` |
| Trigger aval | `sync_closing_form_to_data` → table `data` (CA + confiserie CRM) |

## Transverse

- CRM lit fermeture + CA agrégé + frais dans preview PWA ; même formule enveloppe [`closing-enveloppe.ts`](../../../admin-desktop-app/lib/utils/closing-enveloppe.ts).
- Message Bureau auto si fermeture forcée (RPC) : titre `⚠️ Fermeture`, corps `🔒 Fermeture forcée` + Site/Teneur/Date/Raison/`🕒 Heure de fermeture`. Motifs techniques (early / distance / GPS) dans `meta` — la card CRM affiche **tous** les motifs actifs (pas un seul).
- Vision `fail` (Edge `closing-vision`) : DM + push à l’auteur de la fermeture — seau (variantes globales, 1re = wording Kevin « seau d’eau sale / y a-t-il eu un souci ») ; parking (texte selon `daily_info.carte_parking` ce matin). Idempotent `meta.kind` site × jour.

## Ne pas casser

- Ne pas plafonner enfants/recette côté client (fix août 2026).
- Champs numériques + frais alimentent le CRM — ne pas renommer sans migration + CRM.
- Photo = upload puis path ; bucket privé (URLs signées côté CRM et PWA lock).
- Distance fermeture vs **GPS habituel du manège** (`site.latitude/longitude`), pas vs l’ouverture du jour.
