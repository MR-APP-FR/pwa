/**
 * Zones d’affichage CA (digests Edge). Ne change pas `site.group_id`.
 * Miroir CRM : `admin-desktop-app/components/crm/shared/ca-display-zones.ts`
 */

export type CaDisplayZoneId = "cc_paris" | "parcs_jardins" | "province";

export const CA_DISPLAY_ZONE_ORDER: readonly CaDisplayZoneId[] = [
  "cc_paris",
  "parcs_jardins",
  "province",
] as const;

export const CA_DISPLAY_ZONE_LABELS: Record<CaDisplayZoneId, string> = {
  cc_paris: "Centres commerciaux Paris",
  parcs_jardins: "Parcs et jardins",
  province: "Centres commerciaux Province",
};

const PARCS_JARDINS_NAMES = [
  "SACRE COEUR",
  "BON MARCHE",
  "BDV CARRE",
  "BDV ROND",
  "NOGENT",
  "ENGHIEN",
  "CHAMP DE MARS",
  "YVETTE CHAUVIRE",
  "PERE CHAILLET",
] as const;

function normalizeCaSiteName(name: string | null | undefined): string {
  return (name ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/['’]/g, " ")
    .replace(/[^a-zA-Z0-9]+/g, " ")
    .trim()
    .replace(/\s+/g, " ")
    .toUpperCase();
}

const PARCS_JARDINS_SET = new Set(
  PARCS_JARDINS_NAMES.map((n) => normalizeCaSiteName(n)),
);

export function isParcEtJardinSiteName(name: string | null | undefined): boolean {
  const key = normalizeCaSiteName(name);
  return key.length > 0 && PARCS_JARDINS_SET.has(key);
}

export function isProvinceGroupName(name: string | null | undefined): boolean {
  return (name ?? "").trim().toLowerCase() === "province";
}

export function resolveCaDisplayZone(args: {
  siteName?: string | null;
  groupName?: string | null;
}): CaDisplayZoneId {
  if (isParcEtJardinSiteName(args.siteName)) return "parcs_jardins";
  if (isProvinceGroupName(args.groupName)) return "province";
  return "cc_paris";
}

export function caDisplayZoneLabel(zoneId: CaDisplayZoneId): string {
  return CA_DISPLAY_ZONE_LABELS[zoneId];
}
