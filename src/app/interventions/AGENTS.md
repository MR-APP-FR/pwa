# Interventions (mode maintenance)

## Métier

Parcours PWA du **technicien** (`public.user.role = 'maintenance'`). Work order multi-visites : créer / planifier / démarrer / pause / reprise / attente pièces / médias / terminer. Un ticket reste ouvert jusqu’à clôture explicite.

## Route

- Home `/` = board tech ([MaintenanceHomeBoard](../../components/interventions/MaintenanceHomeBoard.tsx)) sous logo + paramètres
- Vue **semaine** sticky (bandeau 7 jours) ; clic jour → liste du jour
- Retards (date prévue passée, non clôturés) : visibles **aujourd’hui** + file **Planifier** (pas de doublon sur le jour d’origine)
- Footer : **Nouveau** / **Planifier** (file zone→site) / **Planning** (`/annuaire`) / **Pièces** (à commander · commandées · reçues)
- Annuaire lecture seule : [../annuaire/AGENTS.md](../annuaire/AGENTS.md) — planning parc + tél teneur (RPC `get_tech_planning_directory`)
- Sheets swipe-to-dismiss (`SwipeSheet`) ; `/interventions` redirige vers `/`
- Actions : [actions.ts](actions.ts)
- Profil tech : identité + notifs + déconnexion (pas CNI / paie / sites)

## Statuts

`signalee` → `planifiee` → `en_cours` ↔ `en_pause` → `en_attente` (pièces/retour) → replanif → `cloturee`

Helpers : [`lib/interventions/fsm.ts`](../../lib/interventions/fsm.ts)

## Tables

| Table | Rôle |
|---|---|
| `intervention` | Ticket (+ `hold_reason`, `active_visit_id`) |
| `intervention_visit` | Présence terrain |
| `intervention_time_segment` | Chrono start/pause |
| `intervention_event` | Timeline |
| `intervention_part` | Pièces à commander / reçues |
| `intervention_media` | Photos / vidéos (bucket `intervention-media`) |

## Actions

Créer, planifier, démarrer, pause, reprendre, hold, terminer, commentaire, pièces, upload média, détail timeline.

Une seule visite `en_cours`/`en_pause` à la fois par tech.

## RLS

- `is_maintenance_employee()` — SELECT / UPDATE / INSERT tickets
- Child tables via `can_access_intervention` / `can_mutate_intervention`

## Transverse

- CRM : timeline + pièces + galerie dans dialog site ([interventions CRM](../../../../admin-desktop-app/components/crm/interventions/AGENTS.md))
- Ancien flux uniquement, trigger `create_intervention_from_panne` : dédup ouvert site×sujet + event `created` ; **SECURITY DEFINER** (sinon RLS `intervention_event` bloque le teneur à l’ouverture)

## Ne pas casser

- Hors maintenance : gate `isMaintenanceRole`
- Offline : submits bloqués (pas de queue)
- Vidéos : hint taille max ~40 Mo

`capture_equipment_check` crée un ticket par site, équipement et motif ouvert. Les répétitions ajoutent un événement. Pas de clôture automatique. Journal CRM Interventions → Contrôles par périodes de sept jours.

## Interventions du 30 décembre 2026

Migration PWA 20261230080000_intervention_review. Le motif inspect est réservé à la reprise des anciens dossiers. review_reason permet de préciser un ticket ouvert via classify_intervention. archived_reason distingue les archives sans réparation. Les motifs other sont distingués par leur texte normalisé. Les reprises ne créent aucun contrôle terrain et ne modifient aucune note.

## Contre-vérifications du 30 décembre 2026

Migration PWA 20261230100000_equipment_rechecks. Demande par manège et sujet actif depuis Interventions → Contrôles. Le champ recheck de la réponse identifie la demande affichée. Seule une ouverture validée peut y répondre. Un OK doit être examiné par la direction. Les tickets liés restent ouverts et les notes inchangées.
