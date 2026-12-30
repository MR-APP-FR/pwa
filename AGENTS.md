<!-- BEGIN:nextjs-agent-rules -->
# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` before writing any code. Heed deprecation notices.
<!-- END:nextjs-agent-rules -->

# PWA employés — guide agent

**30/12/2026 · Contrôles et avis Google.** Panneaux, rouleaux CB et ustensiles uniquement le lundi. Musique le lundi et les jours configurés. Le compteur partagé du manège alimente la fermeture. Le CRM affiche les réponses présentes et le bilan mensuel donne aussi le nombre et le taux de non-déclarés. Migration PWA 20261230130000_daily_checks_reviews avant les deux applications.

Next **16** App Router (`src/`), React 19, Tailwind 4, TanStack Query, Zustand. Pas de service role en runtime Vercel.

**Sites staff · 30/12/2026** · La migration PWA `20261230063000_staff_site_authorizations.sql` sépare les autorisations CRM (`user_info_sites`) des souhaits PWA (`user_site_preferences`). Le planning ne modifie plus les autorisations.

## Avant de coder

| Sujet | Lire |
|---|---|
| Carte des routes | [src/app/AGENTS.md](src/app/AGENTS.md) |
| Accueil, météo, badges | [src/components/home/AGENTS.md](src/components/home/AGENTS.md) |
| Interventions (tech) | [src/app/interventions/AGENTS.md](src/app/interventions/AGENTS.md) |
| Annuaire planning (tech) | [src/app/annuaire/AGENTS.md](src/app/annuaire/AGENTS.md) |
| Ouverture | [src/app/opening/AGENTS.md](src/app/opening/AGENTS.md) |
| Fermeture | [src/app/closing/AGENTS.md](src/app/closing/AGENTS.md) |
| Planning / dispos | [src/app/planning/AGENTS.md](src/app/planning/AGENTS.md), [src/app/availability/AGENTS.md](src/app/availability/AGENTS.md) |
| Messages | [src/app/messages/AGENTS.md](src/app/messages/AGENTS.md) |
| Mission / carte sites | [src/app/mission/AGENTS.md](src/app/mission/AGENTS.md), [src/app/sites-map/AGENTS.md](src/app/sites-map/AGENTS.md) |
| Profil / 1re connexion | [src/app/profil/AGENTS.md](src/app/profil/AGENTS.md) |
| Fiches de paie | [src/app/payslips/AGENTS.md](src/app/payslips/AGENTS.md) |
| Boîte à idées | [src/app/suggestions/AGENTS.md](src/app/suggestions/AGENTS.md) |
| Auth / identité RLS | [src/lib/auth/AGENTS.md](src/lib/auth/AGENTS.md) |
| Web Push | [src/lib/push/AGENTS.md](src/lib/push/AGENTS.md) |
| Cutover / version PWA | [src/lib/pwa/AGENTS.md](src/lib/pwa/AGENTS.md) |
| Crons / Edge Functions | [supabase/functions/AGENTS.md](supabase/functions/AGENTS.md) |
| Ops (APIs, pg_cron) | [docs/OPS.md](docs/OPS.md) |
| Architecture transverse | [../AGENTS.md](../AGENTS.md) (workspace) |
| Audit août 2026 | [docs/AUDIT-2026-08.md](docs/AUDIT-2026-08.md) |

## Règles globales (toujours)

1. **`user_id`** : toujours `requireEmployeeSession()` côté server action — jamais depuis le client ([src/lib/auth/employee.ts](src/lib/auth/employee.ts)). Session via `getSession()` (cookie), pas `getUser()` réseau.
2. **Formulaires terrain** : `upsert` sur `(site_id, date)` — une ligne par site × jour, pas par employé.
3. **Dates** : Europe/Paris via [src/lib/parisTime.ts](src/lib/parisTime.ts) (`toIsoDateString`, `parseIsoDateAsLocalDate`).
4. **Offline** : `isBrowserOffline()` bloque les submits — pas de queue offline.
5. **i18n** : clés dans `src/i18n/{fr,en}.json` + `useTranslation()`.
6. **Types DB** : `src/database/types/*.types.ts` — écrits à la main, aligner avec les migrations PWA.
7. **Mutations** : server actions dans `src/app/*/actions.ts` ou `src/lib/actions/`.
8. **Lectures** : TanStack Query dans `src/hooks/api/*`.
9. **Pas de sync Open-Meteo** dans Next — lecture `site_weather` seulement.
10. **Photos / docs** : buckets privés `telecollecte-photos` (terrain), `site-photos` (fiche manège), `staff-documents` (CNI/avatar), `payslips` (fiches de paie, lecture seule PWA) — stocker le **path**, pas une URL publique.
11. **Impact écosystème** : toute modif terrain / DB → proposer aussi CRM (dialogs, types, boards) — voir [../AGENTS.md](../AGENTS.md) § Impact écosystème.
12. **Perf auth (bug sept. 2026 — ne pas réintroduire)** : middleware + `createClient` server = `getSession()` + **lock auth no-op**. Matcher exclut `/api/`. Ne **jamais** remettre `getUser()` / `getClaims()` sur le hot path (latence Auth / Web Locks ~10 s par requête). Même cause/fix que le CRM — voir [admin-desktop-app/AGENTS.md](../admin-desktop-app/AGENTS.md) § Shell CRM.
13. **Région Vercel** : `cdg1` (Paris) dans `vercel.json` — aligné sur Supabase `eu-west-1`. Pas `iad1`.

## Commandes

```bash
cd pwa && npm run dev
cd pwa && npm run build
cd pwa && npm run lint
cd pwa && npm run provision:auth-users  # local, SERVICE_ROLE
# one-shot metro OSM (dry-run défaut ; --apply pour écrire) :
# SUPABASE_SERVICE_ROLE_KEY=... node scripts/fill-site-metro-from-osm.mjs
```

Projet Supabase : `ooirydwzxltdtvlyhqar`. Changement schéma = migration dans `supabase/migrations/` + appliquer via MCP.

## Maintenance doc (obligatoire)

Sans qu’on te le demande, mets à jour la doc **dans le même PR / commit** que le code :

| Changement | Fichiers |
|---|---|
| Route, action, hook, table touchée | `AGENTS.md` du dossier ([index ci-dessus](#avant-de-coder)) + [src/app/AGENTS.md](src/app/AGENTS.md) si nouvelle route |
| Migration / RLS / trigger | Section + [../AGENTS.md](../AGENTS.md) § tables si CRM impacté |
| Edge Function, pg_cron, env secret | [docs/OPS.md](docs/OPS.md), [supabase/functions/AGENTS.md](supabase/functions/AGENTS.md) |
| Feature notable août+ | Une ligne [docs/AUDIT-2026-08.md](docs/AUDIT-2026-08.md) |

Changement aussi côté CRM → rappeler dans le commit que l’autre dépôt doit être aligné (deux repos).

Contrôles du 30/12/2026 · PWA et CRM partagent la migration `20261230060000_equipment_checks`. Le catalogue `equipment_fault` est commun, sans inférence par nom de sujet. Les options exclues sont dans `sujets.disabled_faults`. Historique `equipment_check` par site, jour, auteur et phase. Aucun effet sur les notes.

**Contrôle de caisse · 30/12/2026.** Les feuilles de jour restent disponibles et facultatives. Appliquer la migration PWA `20261230070000_gre_optional_daily_sheets_esp_sumup.sql` avant de construire les deux applications avec `NEXT_PUBLIC_ESP_SUMUP=true`. D’abord le CRM, puis la PWA. Par défaut, les requêtes restent compatibles avec l’ancien schéma. L’activation de SumUp ne supprime pas le papier.

## Interventions du 30 décembre 2026

Migration PWA 20261230080000_intervention_review. Le motif inspect est réservé à la reprise des anciens dossiers. review_reason permet de préciser un ticket ouvert via classify_intervention. archived_reason distingue les archives sans réparation. Les motifs other sont distingués par leur texte normalisé. Les reprises ne créent aucun contrôle terrain et ne modifient aucune note.

## Contre-vérifications du 30 décembre 2026

Migration PWA 20261230100000_equipment_rechecks. Demande par manège et sujet actif depuis Interventions → Contrôles. Le champ recheck de la réponse identifie la demande affichée. Seule une ouverture validée peut y répondre. Un OK doit être examiné par la direction. Les tickets liés restent ouverts et les notes inchangées.

**CA → Enveloppes · version A.** Le pointage et le journal utilisent des RPC réservées aux administrateurs et l’identité de session. Migration PWA `20261230090000_gre_cash_controls.sql` après `20261230070000`. Option CRM `NEXT_PUBLIC_CASH_CONTROL=true` désactivée par défaut, indépendante de l’arrêt du papier. Voir le guide [CA](../admin-desktop-app/components/crm/cr/AGENTS.md).

## Requalification à l’ouverture · 30 décembre 2026

Migration PWA 20261230110000_auto_requalify. Une réponse de panne à une demande active réutilise les tickets ouverts identiques. Pour les motifs inédits, elle requalifie d’abord les tickets liés du même sujet marqués à préciser (inspect puis stopped, sauf motif lui-même coché). Chaque ticket réutilisé conserve son historique et un événement décrit la transition. OK, impossible, annulation et fermeture ne requalifient rien. La réponse distingue les identifiants requalified et created, affichés dans les contrôles du CRM. Vérifier la grille et le sélecteur de semaine de 320 à 1440 px.

## Saisie simplifiée · 30 décembre 2026

Migration PWA 20261230120000_simple_faults. Huit motifs maximum par sujet. Autre impose une précision. À l’ouverture, une absence de saisie (unreported) ne confirme aucun bon fonctionnement et ne répond à aucune demande. Les motifs historiques up et down restent lisibles et sont rapprochés du choix lift. Les cartes CRM affichent le nombre cumulé de signalements (report_count), distinct des signalements de la période. Les demandes ciblées restent facultatives.

La migration `20261230131537_cash_control_start_2027` démarre le pointage et le journal au 1er janvier 2027 inclus, selon la date d’exploitation. Les journées antérieures restent dans les rapports CA et les fiches terrain. Aucune validation rétroactive.

Le 30/12/2026, `useAppDate` actualise la journée à minuit à Paris et au retour au premier plan. Une fermeture manquante ne change pas la mission du jour. Vérification avec `node --test scripts/mission-clock.test.mjs`.
