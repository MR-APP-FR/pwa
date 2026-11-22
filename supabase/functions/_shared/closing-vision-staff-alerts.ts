/**
 * DM + push PWA après vision fermeture en échec (seau / parking).
 * Variantes FR tirées au sort (seed date|site|user) pour rester naturelles.
 */
import type { SupabaseClient } from "npm:@supabase/supabase-js@2";
import catalog from "./closing-vision-staff-alerts.fr.json" with { type: "json" };

type AlertPack = {
  title: string;
  pushBodies: string[];
  bodies: string[];
};

const SEAU = catalog.seau as AlertPack;
const PARKING_PRESENT = catalog.parkingPresentMorning as AlertPack;
const PARKING_ABSENT = catalog.parkingAbsentMorning as AlertPack;

const KIND_SEAU = "closing_vision_seau_fail_dm";
const KIND_PARKING = "closing_vision_parking_fail_dm";

function hashSeed(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function pick<T>(items: T[], seedKey: string): T {
  if (items.length === 0) {
    throw new Error("empty_alert_catalog");
  }
  return items[hashSeed(seedKey) % items.length]!;
}

function fillPrenom(template: string, prenom: string): string {
  return template.replaceAll("{{prenom}}", prenom);
}

export function firstNameFromStaff(
  firstName: string | null | undefined,
  fullName: string | null | undefined,
): string {
  const fromInfo = (firstName ?? "").trim();
  if (fromInfo) return fromInfo;
  const raw = (fullName ?? "").trim();
  if (!raw) return "toi";
  if (!/\s/.test(raw) && raw.includes("_")) {
    const part = raw.split(/_+/).filter(Boolean)[0];
    if (!part) return "toi";
    return part.charAt(0).toUpperCase() + part.slice(1).toLowerCase();
  }
  const token = raw.split(/\s+/).filter(Boolean)[0];
  if (!token) return "toi";
  return token.charAt(0).toUpperCase() + token.slice(1).toLowerCase();
}

async function alreadySent(
  supabase: SupabaseClient,
  kind: string,
  siteId: number,
  dateIso: string,
): Promise<boolean> {
  const { data } = await supabase
    .from("staff_message")
    .select("id")
    .eq("channel", "staff")
    .eq("meta->>kind", kind)
    .eq("meta->>date", dateIso)
    .eq("meta->>site_id", String(siteId))
    .limit(1);
  return (data?.length ?? 0) > 0;
}

async function invokeStaffPush(
  pushes: Array<{ userId: number; title: string; body: string; url?: string }>,
): Promise<void> {
  const base = Deno.env.get("SUPABASE_URL");
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!base || !key || pushes.length === 0) return;
  try {
    await fetch(`${base}/functions/v1/staff-push`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${key}`,
        apikey: key,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ pushes }),
    });
  } catch {
    // Non bloquant : le message inbox reste la source de vérité
  }
}

async function resolveRecipient(
  supabase: SupabaseClient,
  userId: number,
): Promise<{ prenom: string } | null> {
  const [{ data: user }, { data: info }] = await Promise.all([
    supabase.from("user").select("id, fullname, actif").eq("id", userId).maybeSingle(),
    supabase.from("user_info").select("first_name").eq("user_id", userId).maybeSingle(),
  ]);
  if (!user || user.actif === false) return null;
  return {
    prenom: firstNameFromStaff(
      info?.first_name as string | null,
      user.fullname as string | null,
    ),
  };
}

async function insertDmAndPush(opts: {
  supabase: SupabaseClient;
  kind: string;
  siteId: number;
  dateIso: string;
  userId: number;
  title: string;
  corps: string;
  pushBody: string;
  extraMeta?: Record<string, unknown>;
}): Promise<"sent" | "skipped" | "error"> {
  if (await alreadySent(opts.supabase, opts.kind, opts.siteId, opts.dateIso)) {
    return "skipped";
  }

  const { error } = await opts.supabase.from("staff_message").insert({
    titre: opts.title,
    corps: opts.corps,
    source: "appli",
    channel: "staff",
    auteur_uuid: null,
    site_ids: [],
    user_ids: [opts.userId],
    require_ack: false,
    meta: {
      kind: opts.kind,
      site_id: opts.siteId,
      date: opts.dateIso,
      user_id: opts.userId,
      ...(opts.extraMeta ?? {}),
    },
  });

  if (error) {
    if (error.code === "23505") return "skipped";
    return "error";
  }

  await invokeStaffPush([
    {
      userId: opts.userId,
      title: opts.title,
      body: opts.pushBody,
      url: "/messages",
    },
  ]);
  return "sent";
}

export async function notifyClosingSeauFail(opts: {
  supabase: SupabaseClient;
  siteId: number;
  dateIso: string;
  userId: number | null;
}): Promise<"sent" | "skipped" | "error"> {
  if (opts.userId == null || !Number.isFinite(opts.userId) || opts.userId <= 0) {
    return "skipped";
  }
  const recipient = await resolveRecipient(opts.supabase, opts.userId);
  if (!recipient) return "skipped";

  const seed = `${opts.dateIso}|${opts.siteId}|${opts.userId}|seau`;
  const corps = fillPrenom(pick(SEAU.bodies, seed), recipient.prenom);
  const pushBody = pick(SEAU.pushBodies, `${seed}|push`);

  return insertDmAndPush({
    supabase: opts.supabase,
    kind: KIND_SEAU,
    siteId: opts.siteId,
    dateIso: opts.dateIso,
    userId: opts.userId,
    title: SEAU.title,
    corps,
    pushBody,
  });
}

export async function notifyClosingParkingFail(opts: {
  supabase: SupabaseClient;
  siteId: number;
  dateIso: string;
  userId: number | null;
  openingCarteParking: boolean | null;
}): Promise<"sent" | "skipped" | "error"> {
  if (opts.userId == null || !Number.isFinite(opts.userId) || opts.userId <= 0) {
    return "skipped";
  }
  const recipient = await resolveRecipient(opts.supabase, opts.userId);
  if (!recipient) return "skipped";

  const presentMorning = opts.openingCarteParking === true;
  const pack = presentMorning ? PARKING_PRESENT : PARKING_ABSENT;
  const branch = presentMorning ? "present" : "absent";
  const seed = `${opts.dateIso}|${opts.siteId}|${opts.userId}|parking|${branch}`;
  const corps = fillPrenom(pick(pack.bodies, seed), recipient.prenom);
  const pushBody = pick(pack.pushBodies, `${seed}|push`);

  return insertDmAndPush({
    supabase: opts.supabase,
    kind: KIND_PARKING,
    siteId: opts.siteId,
    dateIso: opts.dateIso,
    userId: opts.userId,
    title: pack.title,
    corps,
    pushBody,
    extraMeta: {
      opening_carte_parking: opts.openingCarteParking,
      branch,
    },
  });
}

/** Exportés pour tests unitaires Deno. */
export const __test = {
  hashSeed,
  pick,
  fillPrenom,
  KIND_SEAU,
  KIND_PARKING,
  SEAU,
  PARKING_PRESENT,
  PARKING_ABSENT,
};
