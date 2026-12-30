# Web Push (abonnement PWA)

À 14 h Paris, internal.google_review_reminders appelle internal.post_staff_dm_push (staff-push) pour chaque membre du binôme planifié sur un manège ouvert sans avis, hors fermeture et maintenance. Déduplication par personne, date et site.

## Métier

Notifications navigateur pour messages staff, relances ouverture / fermeture tardives, rappel dispos mardi 10h.

## Fichiers

| Fichier | Rôle |
|---|---|
| [client.ts](client.ts) | `subscribeAndSave`, `canUseWebPush` |
| [../../app/push/actions.ts](../../app/push/actions.ts) | Persist `push_subscription` |
| [../../components/pwa/PushEnableBanner.tsx](../../components/pwa/PushEnableBanner.tsx) | UI accueil |
| [../../components/pwa/PwaCutover.tsx](../../components/pwa/PwaCutover.tsx) | Cutover SW + re-subscribe si permission déjà `granted` |
| [../../components/pwa/PwaVersionWatcher.tsx](../../components/pwa/PwaVersionWatcher.tsx) | Reload auto si nouveau deploy (voir [../pwa/AGENTS.md](../pwa/AGENTS.md)) |
| Service worker | [`../../../public/sw.js`](../../../public/sw.js) (`manege-v4`) |

## Env

- `NEXT_PUBLIC_VAPID_PUBLIC_KEY` (PWA + CRM public)
- Edge Functions : `VAPID_*` secrets Supabase
- CRM envoi : [../../../admin-desktop-app/lib/push/send-staff-message-push.ts](../../../admin-desktop-app/lib/push/send-staff-message-push.ts)

## Technique

- Table : `push_subscription` (endpoint par employé/appareil).
- iOS : push **uniquement** PWA installée (`canUseWebPush`).
- Protocole W3C via lib `web-push` — pas FCM serveur dédié.
- Après cutover DNS (même domaine) : `PwaCutoverBootstrap` purge SW/caches une fois (`pwa-cutover-v2-login-fix`) ; `PushResubscribeOnAuth` réécrit l’abonnement si permission déjà accordée.

## Ne pas casser

- Ne pas demander permission push avant interaction utilisateur (UX + policies).
- Clé VAPID absente = bannière masquée, pas d’erreur runtime.
- Edge et CRM doivent partager la même paire VAPID.
