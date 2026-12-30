# Ops : crons, automatisations, APIs externes

État au **2026-12-30**. Source de vérité des jobs : `supabase/migrations/20260827220000_gre_supabase_cron_jobs.sql`, `20260828120000_gre_week_staff_dispatch.sql`, `20260906184500_gre_messages_ca_inter_channels.sql`, `20260906164900_gre_weather_brief_cron.sql`, `20261008190000_gre_staff_pool_score_weekly_cron.sql`, `20261025190000_gre_ca_monthly_compare.sql`, `20261116110749_gre_availability_reminder_tuesday.sql`, `20261230050000_gre_terrain_alerts_bureau_parking.sql`.

Pastilles CRM (admin) : RPC `get_crm_badge_counts` — compteurs ouverture en retard + fermeture absente 30 min après `ferme` + bureau non lu ; consommée par `CrmBadgesProvider` (poll 30s). Sites `planning.closed` exclus.

Hygiène RLS/index (`20260920100000_gre_crm_perf_rls_indexes.sql`) : initplan `auth.uid()` / `is_admin()`, drop SELECT admin redondants, drop indexes planning dupliqués.

Les horaires `pg_cron` sont en **UTC**. En été (CEST) : UTC+2.

## Ce qui n’est plus en production

Les crons **Vercel** du CRM sont **désactivés** (`admin-desktop-app/vercel.json` → `"crons": []`, commit CRM `074a420` du 2026-08-27). Les routes `GET /api/cron/*` existent encore pour un appel manuel avec `CRON_SECRET`, mais **rien ne les déclenche** automatiquement (sauf tests manuels). Le stub PDF CA 21h est posté par Edge `ca-daily-pdf`.

## pg_cron (Supabase)

| Job | Cron UTC | Paris (été) | Action |
|---|---|---|---|
| `bureau-birthdays-utc4` | `0 4 * * *` | 06:00 | SQL `internal.post_bureau_birthdays()` — Bureau titre `Anniversaire` (🎂 Anniversaire de X + date) |
| `bureau-birthdays-utc5` | `0 5 * * *` | 07:00 | Idem (2e passage si le 1er a loupé / fuseau) |
| `bureau-weekly-utc7` | `0 7 * * 1` | lundi 09:00 | SQL `internal.post_bureau_weekly()` — stub hebdo Bureau ; enrichissement URSSAF Edge `bureau-weekly-digest` à l’ouverture Messages CRM |
| `google-review-reminder-paris` | `0 12,13 * * *` | 14 h Paris | À 14 h Paris, internal.google_review_reminders appelle internal.post_staff_dm_push (staff-push) pour chaque membre du binôme planifié sur un manège ouvert sans avis, hors fermeture et maintenance. Déduplication par personne, date et site. |
| `cr-auto-monthly-utc7` | `0 7 1 * *` | 1er du mois 09:00 | SQL `internal.post_cr_auto_monthly()` — canal `bureau`, taux de déclaration, nombre et part des non-déclarés (`onoff` On **ou** `declaree`) |
| `ca-monthly-compare-utc7` | `0 7 1 * *` | 1er du mois 09:00 | SQL `internal.post_ca_monthly_compare()` — canal `ca`, CA mois clos vs N-1 / N-2 |
| `ca-monthly-compare-utc8` | `0 8 1 * *` | 1er du mois 10:00 | Idem (2e passage DST ; fenêtre Paris 8–10) |
| `ca-daily-pdf-utc19` | `0 19 * * *` | 21:00 | Edge `ca-daily-pdf` : stub canal CA (`📈 CA du jour`, corps vide, PDF au clic) |
| `ca-daily-pdf-utc20` | `0 20 * * *` | 22:00 été / 21:00 hiver | Idem (2e passage fuseau) |
| `weather-sync-utc4` | `0 4 * * *` | 06:00 | Edge Function `weather-sync` via `internal.invoke_edge` |
| `weather-brief-utc7` | `0 7 * * *` | 09:00 | Edge Function `weather-brief` — message + push par employé planifié |
| `weather-brief-utc8` | `0 8 * * *` | 10:00 | Idem (2e passage DST ; gate Paris hour = 9) |
| `opening-late-every-15m` | `*/15 * * * *` | toutes les 15 min | Edge Function `opening-late` (push + Bureau ; 16h toujours pas ouvert) |
| `closing-late-every-15m` | `*/15 * * * *` | toutes les 15 min | Edge Function `closing-late` (push + Bureau, 30 min après `ferme`) |
| `availability-reminder-utc8` | `0 8 * * 2` | mardi 10:00 | Edge Function `availability-reminder` (message + push teneurs sans dispos N+1) |
| `availability-reminder-utc9` | `0 9 * * 2` | mardi 11:00 été / 10:00 hiver | Idem (2e passage DST ; gate Paris hour = 10) |
| `staff-pool-score-utc7` | `0 7 * * 1` | lundi 09:00 | SQL `internal.compute_staff_pool_scores()` — catégories staff + soft-hide inactifs ; sites accessibles : purge manèges hors `actif` seulement (plus de prune 122 j) |
| `staff-pool-score-utc8` | `0 8 * * 1` | lundi 10:00 | Idem (2e passage DST ; fenêtre Paris 8–10) |

`internal.invoke_edge(name)` : `pg_net` POST vers  
`https://ooirydwzxltdtvlyhqar.supabase.co/functions/v1/<name>`  
avec le secret Vault **`supabase_anon_key`** (jamais dans git). Sans ce secret, les jobs Edge échouent.

Secrets Edge (dashboard Supabase, pas git) : `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` (défaut `mailto:noreply@maneges-ravoire.fr`).  
`ca-daily-pdf` n’a **pas** besoin de `CRM_APP_URL` / `CRON_SECRET` : message + digest IA (`ai_insight`) ; le PDF est généré au clic dans le CRM. Sans `FOUNDRY_*`, insert quand même (corps vide ou fallback chiffré).  
`?ensure=1&date=` : génération on-demand CRM (bandeau CA) si insight absent — hors hour-gate, n’écrase pas un `staff_message` existant.  
`closing-vision` : `FOUNDRY_*` ; submit PWA, ensure CRM dialog fermeture, ou POST `{ site_id, date }` / batch `{ date }`.  
`opening-vision` : idem pour photo nettoyage veille (`daily_info`, nettoyage = Non).  
`bureau-weekly-digest` / `terrain-forms-week-digest` / `suggestions-cluster-digest` : ensure CRM (Messages / boards O/F / Suggestions Lancer).

## Edge Functions (`pwa/supabase/functions/`)

| Fonction | Rôle | APIs |
|---|---|---|
| `weather-sync` | Open-Meteo forecast + archive ERA5, upsert `site_weather`, calendrier FR, `crowd_level` | Open-Meteo (sans clé) |
| `weather-brief` | 9h Paris : 1 `staff_message` + Web Push par employé planifié (catalogue encourage) | Web Push (VAPID) |
| `opening-late` | Créneaux matin / après-midi Paris : relance si ouverture manquante (heure = `site_day_hours` sinon fiche) + Web Push + Bureau ; 16h–22h : toujours pas ouvert | Web Push (VAPID) |
| `closing-late` | 30 min après `ferme` : relance si fermeture manquante + Web Push + Bureau ; skip `planning.closed` | Web Push (VAPID) |
| `availability-reminder` | Mardi 10h Paris : rappel dispos N+1 (message staff + Web Push) | Web Push (VAPID) |
| `claim-login` | Login terrain par `public.user.login` **ou** `email` (**sans filtre `actif`**) : claim MDP 1re fois ou `signInWithPassword` ; MDP trop court → `weak_password` ; `verify_jwt: false` | Auth Admin (service role) |
| `admin-pwa-view` | Vue admin CRM sur PWA : `mint` (JWT admin → view_token) / `list` / `impersonate` (magic-link employé) ; `verify_jwt: false` | Auth Admin (service role) |
| `ca-daily-pdf` | 21h Paris : message canal CA + **brief IA** → `ai_insight` + `staff_message` ; PDF au clic CRM | Azure AI Foundry (`FOUNDRY_*`) |
| `ca-monthly-digest` | Brief IA CA mois → `ai_insight` (`ca_monthly_digest`) ; enrichit message `ca_monthly_compare` (résumé) ; CRM ensure on view | Azure AI Foundry (`FOUNDRY_*`) |
| `ca-yearly-digest` | Brief IA CA année (cumuls / mois / manèges) → `ai_insight` (`ca_yearly_digest`) | Azure AI Foundry (`FOUNDRY_*`) |
| `ca-site-digest` | Brief IA CA manège × mois ou année → `ai_insight` (`ca_monthly_site_digest` / `ca_yearly_site_digest`) ; CRM ensure on view site | Azure AI Foundry (`FOUNDRY_*`) |
| `ca-staff-digest` | Analyse personne CA/retards/seau → `ai_insight` (`ca_staff_person_digest`) ; CRM Lancer / Relancer | Azure AI Foundry (`FOUNDRY_*`) |
| `bureau-digest` | Digest Bureau « depuis hier » → `ai_insight` (`bureau_since_yesterday`) + `staff_message` (`bureau_digest`) ; CRM ensure Messages | Azure AI Foundry (`FOUNDRY_*`) |
| `staff-vivier-digest` | Alertes vivier → `ai_insight` (`staff_vivier_digest`, clé `YYYY-MM`) ; CRM ensure Users | Azure AI Foundry (`FOUNDRY_*`) |
| `bureau-declaration-digest` | Qui relancer déclaration → `ai_insight` (`bureau_declaration_monthly`) + enrich message Bureau | Azure AI Foundry (`FOUNDRY_*`) |
| `terrain-day-anomalies` | Anomalies jour → `ai_insight` (`…_opening` / `…_closing`) ; ensure ≥14h / ≥21h Paris | Azure AI Foundry (`FOUNDRY_*`) |
| `planning-week-digest` | Trous planning semaine → `ai_insight` (`planning_week_summary`) | Azure AI Foundry (`FOUNDRY_*`) |
| `intervention-edt-digest` | Brief EDT interventions → `ai_insight` (`intervention_edt_week`) ; CRM Lancer | Azure AI Foundry (`FOUNDRY_*`) |
| `bureau-weekly-digest` | Hebdo URSSAF : titre `Qui peut-on déclarer ?`, Date, 1 % par société (projection dès le 16), Off prévus. Alerte sous 90 % seulement → `ai_insight` + message Bureau | Azure AI Foundry (`FOUNDRY_*`) |
| `terrain-forms-week-digest` | Synthèse formulaires semaine → `ai_insight` (`terrain_forms_week`) ; bandeaux O/F | Azure AI Foundry (`FOUNDRY_*`) |
| `suggestions-cluster-digest` | Clustering suggestions → `ai_insight` (`suggestions_cluster_digest`) ; CRM Lancer | Azure AI Foundry (`FOUNDRY_*`) |
| `closing-vision` | Après submit fermeture (ou batch) : vision seau + parking → `ai_insight` ; si `fail` → DM + push PWA + Bureau (idempotent site × jour) | Azure AI Foundry (`FOUNDRY_*`) + Web Push (`staff-push`) |
| `opening-vision` | Après submit info-jour (nettoyage veille = Non) : vision photo → `ai_insight` | Azure AI Foundry (`FOUNDRY_*`) |

## Realtime

`public.availability` est dans la publication `supabase_realtime` (`REPLICA IDENTITY FULL`). Le planning CRM s’abonne aux insert / update / delete de la semaine affichée. Migration `20261217140000_gre_availability_realtime.sql`.

## Déclenché par un humain (pas un cron)

| Action | Où | Effet |
|---|---|---|
| Envoi planning semaine courante ou N+1 | CRM | Messages + Web Push + `planning_week_ack` (`week_staff_dispatch`) — **uniquement** agents avec jours (pas de notif non retenus) ; re-notif manuelle si modif post-envoi (re-validation = ajouts seulement, flags confirm reset sur ces créneaux ; retraits = notif détail jour/site) |
| Création / envoi message staff | CRM | Web Push immédiat |
| Submit ouverture / fermeture / info-jour | PWA | upsert + triggers Postgres |
| Chrono lundi hors borne (2e essai) | PWA | RPC `report_chrono_out_of_range` → Bureau (sans « Attendu », noms courts) + intervention urgente |
| Carte parking matin | PWA | Non → RPC `report_parking_card_missing` (Bureau + zone ; DM au dernier déclarant « présente »). Oui après absence → RPC `report_parking_card_present` (Bureau retrouvée, plus de relance) |
| Carte parking soir | PWA | RPC `report_closing_parking_card` → Bureau (perdue / toujours absente / retrouvée) |
| Nettoyage Non à la fermeture | PWA | RPC `report_closing_nettoyage_skipped` → Bureau |
| Stock bas à l’ouverture | PWA | RPC `report_opening_low_stock_to_bureau` → Bureau (feuilles renseignées < 10 ou tickets < 500) |
| Manques à l’ouverture du lundi (panneaux / affaires Non) | PWA | RPC `report_monday_opening_issues_to_bureau` → Bureau (`monday_opening_issues`) |
| Rafraîchir catégories staff | CRM Filtres Staff → Rafraîchir | RPC `compute_staff_pool_scores` (force) — aussi cron lundi auto |
| Création employé | CRM | `public.user` + login (pas d’Auth) ; claim PWA à la 1re connexion |
| Login / claim MDP terrain | PWA → Edge `claim-login` | crée Auth si absent, sinon vérifie MDP |
| Vue admin terrain | PWA login email `admin_emails` → Edge `admin-pwa-view` | cookie vue admin + switcher employé (`/profil`) |
| `npm run provision:auth-users` | PWA local | sync Auth ← `public.user` (dev uniquement) |
| `npm run weather:sync` / `backfill` / `enrich` | CRM local | même recette météo, service role |

## Triggers Postgres (réaction immédiate)

| Trigger / fonction | Sur | Effet |
|---|---|---|
| `create_intervention_from_panne` | `daily_info` INSERT/UPDATE | ticket `intervention` (dédup `daily_info_id, sujet`) |
| `notify_inter_panne_created` | `intervention` INSERT | message canal Inter |
| `sync_closing_form_to_data` | `closing_form` | alimente `data` (CA) |
| fermeture forcée → Bureau | `closing_form` | message canal Bureau |
| `report_chrono_out_of_range` | ouverture lundi (RPC) | message Bureau + intervention urgente |
| `report_parking_card_missing` | ouverture (RPC) | Bureau + zone ; DM au dernier déclarant « présente » |
| `report_parking_card_present` | ouverture (RPC) | Bureau retrouvée si le dernier état était absente |
| `report_closing_parking_card` | fermeture (RPC) | Bureau matin/soir ; DM ouvreur si perdue dans la journée ; retrouvée → plus de relance |
| `report_closing_nettoyage_skipped` | fermeture (RPC) | message Bureau nettoyage Non |
| `notify_opening_missing` / `notify_closing_missing` | Edge cron | message Bureau relance |
| `report_opening_low_stock_to_bureau` | ouverture (RPC) | message Bureau stock feuilles / tickets bas |
| `report_monday_opening_issues_to_bureau` | ouverture du lundi (RPC) | message Bureau panneaux / affaires manquants |
| `resolve_pannes_from_opening` | RPC ouverture | cloture tickets + message Inter |
| `staff_message_site_ids_one_zone` | `staff_message` | un message = Tous ou une zone |
| `set_updated_at` | plusieurs tables | `updated_at` |

## APIs et services externes

| Service | Usage | Clé | Apps |
|---|---|---|---|
| **Open-Meteo** `api.open-meteo.com/v1/forecast` | prévision J proche | aucune | Edge `weather-sync` (+ scripts CRM `lib/weather/open-meteo.ts` en manuel) |
| **Open-Meteo Archive** `archive-api.open-meteo.com/v1/archive` | ERA5, ~5 j de décalage | aucune | idem |
| **Google Maps JavaScript API** | cartes sites / manèges | `NEXT_PUBLIC_GOOGLE_MAPS_API_KEY` | PWA + CRM |
| **Google Maps** liens `maps.google.com/?q=` | itinéraire mission | aucune | PWA |
| **Web Push** (protocole W3C, via `web-push`) | notifs messages, relances | VAPID public/private | CRM envoi, PWA abonnement, Edge relances |
| **Google Fonts** | Inter / Sora | aucune | PWA layout |
| **Supabase** Auth, Postgres, Storage, Edge, pg_cron, pg_net, Vault | backend | anon + service role | les deux |
| **Storage `intervention-media`** (privé) | photos/vidéos tickets maintenance | path en DB `intervention_media` | PWA tech + CRM lecture signée |
| **Vercel** | hébergement Next | — | les deux ; **plus de cron Vercel** |
| **Azure AI Foundry** (sub `Ravoire-AI`) | Digest CA jour (`ca-daily-pdf`) ; vision à venir | Edge secrets `FOUNDRY_ENDPOINT`, `FOUNDRY_API_KEY`, `FOUNDRY_DEPLOYMENT_HAIKU`, `FOUNDRY_DEPLOYMENT_SONNET` (intérim tous = `gpt5-mini`) | Edge PWA + [AZURE-FOUNDRY.md](../../admin-desktop-app/docs/AZURE-FOUNDRY.md) |

Pas d’autre API météo, pas de Nominatim, pas de FCM serveur dédié (les push passent par les endpoints du navigateur).

## Recette météo (rappel)

Ciel journée manège (`rain` / `normal` / `sun` / `snow`), pas le pire code WMO. `crowd_level` : moyenne d’enfants des jours comparables — `< 50` quiet, `50–149` typical, `≥ 150` busy. Détail dans `CLAUDE.md` parent, section « Météo et passage attendu ». **Production** : Edge `weather-sync`, plus le cron Vercel.

## Évolutions août 2026 (commits, pas un changelog git tagué)

Non exhaustif ; les messages de commit sont la trace fine.

**Infra / ops**
- pg_cron + Edge Functions (PWA `d850c71`, CRM `074a420`)
- Web Push messages bureau (PWA `30b3af5`, CRM `6d670d6`)
- Audit sécurité, photos Storage privées, upsert terrain (site, jour), dates Paris (PWA `98dd559`, CRM `c3d32f3`)
- Auth CRM email+password (CRM `6eeac95`) ; mot de passe temporaire forcé (PWA `414376c`) ; provision Auth à la création employé (CRM `58874a7`)

**Terrain PWA**
- Météo bandeau, messages (`1126ada`)
- Carte Google Maps, headers (`fff0caa`)
- GPS ouverture/fermeture, ouverture tardive, fiche staff (`b9d6a42`, `09b7a36`)
- Zone unique messages (`fe3babc`)
- Rappel dispos mercredi, badges (`0dd3765`)
- Carte parking selon `site_infos` (`685ecb4`)
- Badge profil, notifs, relance ouverture (`5a372a1`)

**CRM**
- Dashboard, météo, scoring, export CA (`f5e4d3a`)
- Messages chat, fiche staff (`8079943`)
- Canaux Bureau, crons d’alerte (`bb0ba35`)
- Envoi planning N+1 + push (`2600d13`)
- Chrono mercredi ouvertures (`52ccda1`) ; passé au lundi + alerte hors borne (août 2026)
- Toolbars, badge fermetures tardives (`667a574`)

## Pointage CRM des enveloppes

Les RPC `get_cash_controls`, `save_cash_control` et `read_cash_control_events` vérifient la session admin. Le test [cash_controls.sql](../supabase/tests/cash_controls.sql) s’exécute uniquement sur une base locale vide. Il crée ses propres rôles et données dans une transaction annulée. La migration 20261230090000 dépend de 20261230070000. La PWA continue à écrire dans `closing_form`. Le pointage ne déclenche aucun nouveau message, cron ou arrêt des feuilles de jour.

Après les deux migrations, activer `NEXT_PUBLIC_CASH_CONTROL=true` et `NEXT_PUBLIC_ESP_SUMUP=true` côté CRM puis `NEXT_PUBLIC_ESP_SUMUP=true` côté PWA. Un retour à la version précédente des applications conserve les montants et le journal en base.

La migration `20261230131537_cash_control_start_2027` démarre le pointage et le journal au 1er janvier 2027 inclus, selon la date d’exploitation. Les journées antérieures restent dans les rapports CA et les fiches terrain. Aucune validation rétroactive.
