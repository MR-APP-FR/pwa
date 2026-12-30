/** `public.sujets` — audit 2026-08-19 (Lot 5) : déplacé depuis `useSujets.ts` (doublon local du type `Sujet` déjà déclaré côté CRM). */
export interface Sujet {
  id: number;
  site_id: number;
  name: string;
  state: boolean;
  disabled_faults: string[];
}
