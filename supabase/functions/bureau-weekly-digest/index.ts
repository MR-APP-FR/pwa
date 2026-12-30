import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2";
import { foundryChatCompletion, foundryConfig } from "../_shared/foundry.ts";
import {
  BUREAU_WEEKLY_DECLARATION_SCOPE,
  BUREAU_WEEKLY_DECLARATION_PROMPT_VERSION,
  BUREAU_WEEKLY_DECLARATION_SYSTEM,
  CA_DIGEST_DETAIL_MARKER,
  bureauWeeklyDeclarationUser,
} from "../_shared/ai-prompts.ts";
import {
  findReadyInsight,
  insertInsight,
  sha256Hex,
} from "../_shared/ai-insight.ts";
import { staffShortLabel } from "../_shared/staff-label.ts";

/**
 * Hebdo Bureau « qui déclarer » → `ai_insight` + enrich message `Hebdo`.
 * Recette URSSAF = Staff CRM (`urssaf.ts`) : 8 h / jour ouvert, 8 h / poste On.
 */

const PAGE = 1000;
const HOURS_PER_OPEN_DAY = 8;
/** Alerte rouge seulement sous ce seuil. 90 % et plus : pas d'alerte. */
const ALERT_PCT = 90;
const COMPANY_ORDER = ["SEMA", "SAM LION", "La Belle Histoire", "TIA"];
const MONTHS_FR = [
  "janvier",
  "février",
  "mars",
  "avril",
  "mai",
  "juin",
  "juillet",
  "août",
  "septembre",
  "octobre",
  "novembre",
  "décembre",
];

type Phase = "debut" | "milieu" | "fin";

type PlanningSlotRow = {
  site_id: number;
  year: number;
  month: number;
  day: number;
  user_id: number | null;
  double_id: number | null;
  closed: boolean | null;
};

type DataDayRow = {
  site_id: number;
  year: number;
  month: number;
  day: number;
  total: number | null;
  enfants: number | null;
};

type SiteRow = { id: number; name: string; company_id: number };

type CompanyMonth = {
  companyId: number;
  companyName: string;
  companyShort: string;
  hoursOpen: number;
  hoursDeclared: number;
  hoursMissing: number;
  pct: number;
  undeclaredSlots: number;
};

type CompanyPace = CompanyMonth & {
  projectedPct: number;
  maxReachablePct: number;
  remainingOpenDays: number;
  remainingUndeclaredSlots: number;
  atRisk: boolean;
  history: Array<{ label: string; pct: number; hoursMissing: number }>;
};

type PersonCand = {
  name: string;
  shortName: string;
  companies: string[];
  sites: string[];
  lastWeekDays: number;
  thisWeekDays: number;
  nextWeekDays: number;
  remainingMonthDays: number;
  atRiskCompany: boolean;
  motif: string;
};

function shiftDateIso(dateIso: string, days: number): string {
  const [y, m, d] = dateIso.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days, 12));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, "0")}-${String(dt.getUTCDate()).padStart(2, "0")}`;
}

function mondayOf(dateIso: string): string {
  const [y, m, d] = dateIso.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d, 12));
  const dow = dt.getUTCDay();
  return shiftDateIso(dateIso, dow === 0 ? -6 : 1 - dow);
}

function parisTodayIso(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Paris",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

function weekLabel(weekStart: string): string {
  const end = shiftDateIso(weekStart, 6);
  const fmt = (iso: string) => {
    const [y, m, d] = iso.split("-").map(Number);
    return new Intl.DateTimeFormat("fr-FR", {
      day: "numeric",
      month: "short",
      timeZone: "Europe/Paris",
    }).format(new Date(Date.UTC(y, m - 1, d, 12)));
  };
  return `${fmt(weekStart)} – ${fmt(end)}`;
}

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function addMonths(year: number, month: number, delta: number) {
  const dt = new Date(Date.UTC(year, month - 1 + delta, 1));
  return { year: dt.getUTCFullYear(), month: dt.getUTCMonth() + 1 };
}

function monthLabelFr(year: number, month: number): string {
  return `${MONTHS_FR[month - 1]} ${year}`;
}

function companyShort(name: string): string {
  return name === "La Belle Histoire" ? "LBH" : name;
}

function shortMonth(label: string): string {
  const [month] = label.split(" ");
  return (month ?? label).slice(0, 3).toUpperCase();
}

function withPeriod(shortName: string): string {
  if (/^[A-Za-zÀ-ÖØ-öø-ÿ]$/u.test(shortName.slice(-1)) && !shortName.endsWith(".")) {
    const tokens = shortName.split(/\s+/).filter(Boolean);
    if (tokens[tokens.length - 1]?.length === 1) return `${shortName}.`;
  }
  return shortName;
}

function isoOf(year: number, month: number, day: number): string {
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function dayKey(siteId: number, year: number, month: number, day: number): string {
  return `${siteId}:${year}-${month}-${day}`;
}

function isDayClosed(
  planning: PlanningSlotRow | undefined,
  data: DataDayRow | undefined,
): boolean {
  if (planning?.closed === true) return true;
  if (data != null && (data.total ?? 0) === 0 && (data.enfants ?? 0) === 0) {
    return true;
  }
  return false;
}

function pct(declared: number, open: number): number {
  if (open <= 0) return 0;
  return Math.round((declared / open) * 100);
}

function hoursMissing(hoursOpen: number, hoursDeclared: number): number {
  return Math.max(0, hoursOpen - hoursDeclared);
}

function phaseOf(day: number): Phase {
  if (day <= 10) return "debut";
  if (day <= 20) return "milieu";
  return "fin";
}

function phaseLabel(phase: Phase): string {
  if (phase === "debut") return "début de mois";
  if (phase === "milieu") return "milieu de mois";
  return "fin de mois";
}

async function fetchAll<T>(
  fetchPage: (
    from: number,
    to: number,
  ) => Promise<{ data: T[] | null; error: { message: string } | null }>,
): Promise<T[]> {
  const out: T[] = [];
  let from = 0;
  for (;;) {
    const { data, error } = await fetchPage(from, from + PAGE - 1);
    if (error) throw new Error(error.message);
    const chunk = data ?? [];
    out.push(...chunk);
    if (chunk.length < PAGE) break;
    from += PAGE;
  }
  return out;
}

function sortCompanies<T extends { companyName: string }>(rows: T[]): T[] {
  return [...rows].sort((a, b) => {
    const ia = COMPANY_ORDER.indexOf(a.companyName);
    const ib = COMPANY_ORDER.indexOf(b.companyName);
    const ra = ia === -1 ? 99 : ia;
    const rb = ib === -1 ? 99 : ib;
    if (ra !== rb) return ra - rb;
    return a.companyName.localeCompare(b.companyName, "fr");
  });
}

async function loadSnapshot(supabase: SupabaseClient, weekStart: string) {
  const today = parisTodayIso();
  const [year, month, day] = today.split("-").map(Number);
  const lastDay = daysInMonth(year, month);
  const phase = phaseOf(day);
  const useCurrentPace = day >= 16;
  const prev1 = addMonths(year, month, -1);
  const prev2 = addMonths(year, month, -2);

  const lastWeekStart = shiftDateIso(weekStart, -7);
  const lastWeekEnd = shiftDateIso(weekStart, -1);
  const thisWeekEnd = shiftDateIso(weekStart, 6);
  const nextWeekStart = shiftDateIso(weekStart, 7);
  const nextWeekEnd = shiftDateIso(weekStart, 13);

  const sites = await fetchAll<SiteRow>((from, to) =>
    supabase
      .from("site")
      .select("id, name, company_id")
      .not("company_id", "is", null)
      .range(from, to),
  );
  const siteIds = sites.map((s) => s.id);
  const siteById = new Map(sites.map((s) => [s.id, s]));

  const companiesRaw = await fetchAll<{ id: number; name: string }>((from, to) =>
    supabase.from("company").select("id, name").range(from, to),
  );
  const companyNameById = new Map(companiesRaw.map((c) => [c.id, c.name]));

  const rangeStart = `${prev2.year}-${String(prev2.month).padStart(2, "0")}-01`;
  const rangeEnd = nextWeekEnd > isoOf(year, month, lastDay)
    ? nextWeekEnd
    : isoOf(year, month, lastDay);

  const monthsToLoad: Array<{ year: number; month: number }> = [];
  {
    let cursor = { year: prev2.year, month: prev2.month };
    const endY = Number(rangeEnd.slice(0, 4));
    const endM = Number(rangeEnd.slice(5, 7));
    while (cursor.year < endY || (cursor.year === endY && cursor.month <= endM)) {
      monthsToLoad.push(cursor);
      cursor = addMonths(cursor.year, cursor.month, 1);
    }
  }

  const planning: PlanningSlotRow[] = [];
  const dataRows: DataDayRow[] = [];
  if (siteIds.length > 0) {
    for (const ym of monthsToLoad) {
      planning.push(
        ...await fetchAll<PlanningSlotRow>((from, to) =>
          supabase
            .from("planning")
            .select("site_id, year, month, day, user_id, double_id, closed")
            .in("site_id", siteIds)
            .eq("year", ym.year)
            .eq("month", ym.month)
            .range(from, to)
        ),
      );
      dataRows.push(
        ...await fetchAll<DataDayRow>((from, to) =>
          supabase
            .from("data")
            .select("site_id, year, month, day, total, enfants")
            .in("site_id", siteIds)
            .eq("year", ym.year)
            .eq("month", ym.month)
            .range(from, to)
        ),
      );
    }
  }

  const planningByDay = new Map<string, PlanningSlotRow>();
  for (const row of planning) {
    const iso = isoOf(row.year, row.month, row.day);
    if (iso < rangeStart || iso > rangeEnd) continue;
    planningByDay.set(dayKey(row.site_id, row.year, row.month, row.day), row);
  }
  const dataByDay = new Map<string, DataDayRow>();
  for (const row of dataRows) {
    const iso = isoOf(row.year, row.month, row.day);
    if (iso < rangeStart || iso > rangeEnd) continue;
    dataByDay.set(dayKey(row.site_id, row.year, row.month, row.day), row);
  }

  const staffIds = new Set<number>();
  for (const row of planningByDay.values()) {
    if (row.user_id != null) staffIds.add(row.user_id);
    if (row.double_id != null) staffIds.add(row.double_id);
  }

  const declaredIds = new Set<number>();
  const nameById = new Map<number, string>();
  const ids = [...staffIds];
  for (let i = 0; i < ids.length; i += 200) {
    const chunk = ids.slice(i, i + 200);
    const [{ data: users }, { data: infos }] = await Promise.all([
      supabase.from("user").select("id, fullname, role, actif").in("id", chunk),
      supabase.from("user_info").select("user_id, onoff, declaree").in("user_id", chunk),
    ]);
    for (const u of users ?? []) {
      if (u.role === "maintenance" || u.actif === false) continue;
      nameById.set(Number(u.id), (u.fullname as string)?.trim() || `#${u.id}`);
    }
    for (const info of infos ?? []) {
      const id = Number(info.user_id);
      if (!nameById.has(id)) continue;
      if (info.onoff === true || info.declaree === true) declaredIds.add(id);
    }
  }

  function tallyMonth(
    y: number,
    m: number,
    fromDay: number,
    toDay: number,
    futurePlanningOnly: boolean,
  ): Map<number, CompanyMonth> {
    const byCompany = new Map<number, CompanyMonth>();
    for (const site of sites) {
      const companyName = companyNameById.get(site.company_id) ?? `Société ${site.company_id}`;
      if (!byCompany.has(site.company_id)) {
        byCompany.set(site.company_id, {
          companyId: site.company_id,
          companyName,
          companyShort: companyShort(companyName),
          hoursOpen: 0,
          hoursDeclared: 0,
          hoursMissing: 0,
          pct: 0,
          undeclaredSlots: 0,
        });
      }
    }

    for (const site of sites) {
      const acc = byCompany.get(site.company_id);
      if (!acc) continue;
      for (let d = fromDay; d <= toDay; d++) {
        const key = dayKey(site.id, y, m, d);
        const p = planningByDay.get(key);
        const data = dataByDay.get(key);
        if (futurePlanningOnly && !p) continue;
        if (isDayClosed(p, data)) continue;
        acc.hoursOpen += HOURS_PER_OPEN_DAY;
        for (const uid of [p?.user_id ?? null, p?.double_id ?? null]) {
          if (uid == null) continue;
          if (declaredIds.has(uid)) acc.hoursDeclared += HOURS_PER_OPEN_DAY;
          else acc.undeclaredSlots += 1;
        }
      }
    }

    for (const acc of byCompany.values()) {
      acc.hoursMissing = hoursMissing(acc.hoursOpen, acc.hoursDeclared);
      acc.pct = pct(acc.hoursDeclared, acc.hoursOpen);
    }
    return byCompany;
  }

  const currentMtd = tallyMonth(year, month, 1, Math.min(day, lastDay), false);
  const remaining = day < lastDay
    ? tallyMonth(year, month, day + 1, lastDay, true)
    : new Map<number, CompanyMonth>();
  const hist1 = tallyMonth(prev1.year, prev1.month, 1, daysInMonth(prev1.year, prev1.month), false);
  const hist2 = tallyMonth(prev2.year, prev2.month, 1, daysInMonth(prev2.year, prev2.month), false);

  const companies: CompanyPace[] = sortCompanies(
    [...currentMtd.values()].filter((c) =>
      sites.some((s) => s.company_id === c.companyId)
    ),
  ).map((mtd) => {
    const rest = remaining.get(mtd.companyId);
    const h1 = hist1.get(mtd.companyId);
    const h2 = hist2.get(mtd.companyId);
    const remainingOpen = rest?.hoursOpen ?? 0;
    const remainingDeclared = rest?.hoursDeclared ?? 0;
    const remainingUndeclaredSlots = rest?.undeclaredSlots ?? 0;
    const projectedOpen = mtd.hoursOpen + remainingOpen;
    const projectedDeclared = mtd.hoursDeclared + remainingDeclared;
    const maxDeclared = projectedDeclared + remainingUndeclaredSlots * HOURS_PER_OPEN_DAY;
    const projectedPct = pct(projectedDeclared, projectedOpen);
    const maxReachablePct = pct(maxDeclared, projectedOpen);
    const history = [
      {
        label: monthLabelFr(prev2.year, prev2.month),
        pct: h2?.pct ?? 0,
        hoursMissing: h2?.hoursMissing ?? 0,
      },
      {
        label: monthLabelFr(prev1.year, prev1.month),
        pct: h1?.pct ?? 0,
        hoursMissing: h1?.hoursMissing ?? 0,
      },
    ];
    const historyBehind = history.some((h) => h.pct > 0 && h.pct < ALERT_PCT);
    const paceBehind = useCurrentPace && projectedOpen > 0 && projectedPct < ALERT_PCT;
    return {
      ...mtd,
      projectedPct,
      maxReachablePct,
      remainingOpenDays: remainingOpen / HOURS_PER_OPEN_DAY,
      remainingUndeclaredSlots,
      atRisk: historyBehind || paceBehind,
      history,
    };
  });

  const atRiskIds = new Set(companies.filter((c) => c.atRisk).map((c) => c.companyId));

  type WorkAcc = {
    lastWeekDays: number;
    thisWeekDays: number;
    nextWeekDays: number;
    remainingMonthDays: number;
    sites: Set<string>;
    companies: Set<string>;
    companyIds: Set<number>;
  };
  const work = new Map<number, WorkAcc>();
  const touch = (userId: number | null, iso: string, site: SiteRow, closed: boolean) => {
    if (userId == null || closed) return;
    if (!nameById.has(userId) || declaredIds.has(userId)) return;
    let acc = work.get(userId);
    if (!acc) {
      acc = {
        lastWeekDays: 0,
        thisWeekDays: 0,
        nextWeekDays: 0,
        remainingMonthDays: 0,
        sites: new Set(),
        companies: new Set(),
        companyIds: new Set(),
      };
      work.set(userId, acc);
    }
    const companyName = companyNameById.get(site.company_id) ?? "";
    acc.sites.add(site.name);
    if (companyName) acc.companies.add(companyShort(companyName));
    acc.companyIds.add(site.company_id);
    if (iso >= lastWeekStart && iso <= lastWeekEnd) acc.lastWeekDays += 1;
    if (iso >= weekStart && iso <= thisWeekEnd) acc.thisWeekDays += 1;
    if (iso >= nextWeekStart && iso <= nextWeekEnd) acc.nextWeekDays += 1;
    if (iso > today && iso <= isoOf(year, month, lastDay)) acc.remainingMonthDays += 1;
  };

  for (const row of planningByDay.values()) {
    const site = siteById.get(row.site_id);
    if (!site) continue;
    const iso = isoOf(row.year, row.month, row.day);
    const data = dataByDay.get(dayKey(row.site_id, row.year, row.month, row.day));
    const closed = isDayClosed(row, data);
    touch(row.user_id, iso, site, closed);
    touch(row.double_id, iso, site, closed);
  }

  const candidates: PersonCand[] = [];
  for (const [id, acc] of work) {
    const scheduledAhead = acc.thisWeekDays + acc.nextWeekDays > 0;
    const workedThenScheduled = acc.lastWeekDays > 0 && scheduledAhead;
    const onAtRisk = [...acc.companyIds].some((cid) => atRiskIds.has(cid));
    const riskScheduled = onAtRisk && (scheduledAhead || acc.remainingMonthDays > 0);
    if (!workedThenScheduled && !riskScheduled) continue;

    const bits: string[] = [];
    if (acc.lastWeekDays > 0) {
      bits.push(`${acc.lastWeekDays} j sem. dernière`);
    }
    if (acc.thisWeekDays > 0) bits.push(`${acc.thisWeekDays} j cette semaine`);
    if (acc.nextWeekDays > 0) bits.push(`${acc.nextWeekDays} j sem. prochaine`);
    if (acc.remainingMonthDays > 0 && useCurrentPace) {
      bits.push(`${acc.remainingMonthDays} j encore ce mois`);
    }
    const where = [...acc.companies].join(", ");
    const motif = [where, bits.join(", ")].filter(Boolean).join(" · ");

    candidates.push({
      name: nameById.get(id)!,
      shortName: withPeriod(staffShortLabel(nameById.get(id))),
      companies: [...acc.companies],
      sites: [...acc.sites].sort((a, b) => a.localeCompare(b, "fr")),
      lastWeekDays: acc.lastWeekDays,
      thisWeekDays: acc.thisWeekDays,
      nextWeekDays: acc.nextWeekDays,
      remainingMonthDays: acc.remainingMonthDays,
      atRiskCompany: onAtRisk,
      motif,
    });
  }

  candidates.sort((a, b) => {
    if (a.atRiskCompany !== b.atRiskCompany) return a.atRiskCompany ? -1 : 1;
    const aCore = a.lastWeekDays > 0 && a.thisWeekDays + a.nextWeekDays > 0 ? 1 : 0;
    const bCore = b.lastWeekDays > 0 && b.thisWeekDays + b.nextWeekDays > 0 ? 1 : 0;
    if (aCore !== bCore) return bCore - aCore;
    return (b.thisWeekDays + b.nextWeekDays + b.remainingMonthDays) -
      (a.thisWeekDays + a.nextWeekDays + a.remainingMonthDays);
  });

  const alerts = companies
    .filter((c) => c.atRisk)
    .map((c) => {
      if (useCurrentPace && c.projectedPct < ALERT_PCT) {
        return `${c.companyShort} : ${c.projectedPct} % en fin de mois`;
      }
      const low = c.history.filter((h) => h.pct > 0 && h.pct < ALERT_PCT);
      return `${c.companyShort} : ${
        low.map((h) => `${h.pct} % ${shortMonth(h.label)}`).join(" · ")
      }`;
    });

  return {
    weekStart,
    label: weekLabel(weekStart),
    today,
    month: {
      year,
      month,
      day,
      lastDay,
      label: monthLabelFr(year, month),
      phase,
      phaseLabel: phaseLabel(phase),
      useCurrentPace,
      goalPct: 100,
      alertPct: ALERT_PCT,
    },
    companies: companies.map((c) => ({
      name: c.companyShort,
      fullName: c.companyName,
      pct: c.pct,
      hoursMissing: c.hoursMissing,
      projectedPct: c.projectedPct,
      maxReachablePct: c.maxReachablePct,
      remainingUndeclaredSlots: c.remainingUndeclaredSlots,
      atRisk: c.atRisk,
      history: c.history,
    })),
    alerts,
    candidates: candidates.slice(0, 20).map((c) => ({
      name: c.shortName,
      fullName: c.name,
      companies: c.companies,
      sites: c.sites.slice(0, 4),
      lastWeekDays: c.lastWeekDays,
      thisWeekDays: c.thisWeekDays,
      nextWeekDays: c.nextWeekDays,
      remainingMonthDays: c.remainingMonthDays,
      atRiskCompany: c.atRiskCompany,
      motif: c.motif,
    })),
    counts: {
      candidates: candidates.length,
      atRiskCompanies: alerts.length,
      undeclaredWorking: candidates.length,
    },
  };
}

function digestResume(corps: string): string {
  const idx = corps.indexOf(CA_DIGEST_DETAIL_MARKER);
  const head = (idx >= 0 ? corps.slice(0, idx) : corps).trim();
  return (head.split(/\n+/).map((l) => l.trim()).filter(Boolean)[0] ?? "").slice(
    0,
    320,
  );
}

function digestLooksUseful(
  corps: string,
  snapshot: Awaited<ReturnType<typeof loadSnapshot>>,
): boolean {
  if (!corps.includes(CA_DIGEST_DETAIL_MARKER)) return false;
  if (snapshot.candidates.length === 0) return true;
  return snapshot.candidates.some((c) =>
    corps.includes(c.name) || corps.includes(c.fullName)
  );
}

function shortResume(snapshot: Awaited<ReturnType<typeof loadSnapshot>>): string {
  const names = snapshot.candidates.slice(0, 2).map((c) => c.name);
  const alert = snapshot.alerts[0];
  if (names.length && alert) {
    return `Déclarer ${names.join(" et ")} · ${alert}`;
  }
  if (names.length) return `Déclarer ${names.join(" et ")} cette semaine`;
  if (alert) return alert;
  return "Rien à déclarer cette semaine";
}

function buildFactualDigest(snapshot: Awaited<ReturnType<typeof loadSnapshot>>): string {
  const m = snapshot.month;
  const first = snapshot.candidates[0];
  const companyLines = snapshot.companies.map((c) => {
    const hist = c.history.map((h) => `${shortMonth(h.label)}. ${h.pct} %`).join(" · ");
    const now = m.useCurrentPace
      ? `${c.pct} % → ${c.projectedPct} %`
      : `${c.pct} %`;
    return `${c.name} : ${now} · ${hist}`;
  });
  const people = snapshot.candidates.slice(0, 6).map((c) => {
    const site = c.sites[0] ? ` · ${c.sites[0]}` : "";
    const co = c.companies[0] ? ` · ${c.companies[0]}` : "";
    return `${c.name}${co}${site}`;
  });

  return [
    shortResume(snapshot),
    CA_DIGEST_DETAIL_MARKER,
    "**Sociétés**",
    ...companyLines,
    "",
    "**Alertes**",
    ...(snapshot.alerts.length ? snapshot.alerts : ["RAS"]),
    "",
    "**Priorité**",
    ...(people.length ? people : ["RAS"]),
    "",
    "**Message**",
    first
      ? `${first.name.split(/\s+/)[0]}, peux-tu confirmer ta déclaration pour ${snapshot.label} ?`
      : "Pas de relance nominative cette semaine.",
  ].join("\n");
}

function formatFrDate(iso: string): string {
  const [y, m, d] = iso.split("-");
  return `${d}/${m}/${y}`;
}

function pctLabel(n: number): string {
  return `${String(n).padStart(3, " ")} %`;
}

function buildHebdoCorps(
  snapshot: Awaited<ReturnType<typeof loadSnapshot>>,
  dateIso: string,
  _resume: string,
): string {
  const m = snapshot.month;
  const lines = [
    "📋 Qui peut-on déclarer ?",
    `📅 Date : ${formatFrDate(dateIso)}`,
    "",
  ];

  for (const c of snapshot.companies) {
    const pct = m.useCurrentPace ? c.projectedPct : c.pct;
    const mark = pct < ALERT_PCT ? "🚨" : "📊";
    lines.push(`${mark} ${c.name} : ${pctLabel(pct)}`);
  }

  if (!m.useCurrentPace) {
    const histLines: string[] = [];
    for (const c of snapshot.companies) {
      const low = c.history.filter((h) => h.pct > 0 && h.pct < ALERT_PCT);
      if (!low.length) continue;
      histLines.push(
        `🕘 ${c.name} : ${
          low.map((h) => `${pctLabel(h.pct)} ${shortMonth(h.label)}`).join(" · ")
        }`,
      );
    }
    if (histLines.length) {
      lines.push("");
      lines.push(...histLines);
    }
  }

  const people = snapshot.candidates.slice(0, 6);
  const total = snapshot.counts.candidates;
  lines.push("");
  if (people.length) {
    lines.push(`👤 À déclarer : ${total}`);
    for (const p of people) {
      const co = p.companies[0] ?? "";
      const site = p.sites[0] ?? "";
      const where = [co, site].filter(Boolean).join(" · ");
      lines.push(`👤 ${p.name} : ${where || "Off"}`);
    }
    if (total > people.length) {
      lines.push(`👤 Autres : ${total - people.length}`);
    }
  } else {
    lines.push("👤 À déclarer : 0");
  }

  return lines.join("\n");
}

async function buildDigest(
  supabase: SupabaseClient,
  snapshot: Awaited<ReturnType<typeof loadSnapshot>>,
  forceRegen: boolean,
) {
  const inputHash = await sha256Hex(JSON.stringify(snapshot));
  const factual = buildFactualDigest(snapshot);
  if (!forceRegen) {
    const cached = await findReadyInsight(supabase, {
      scope: BUREAU_WEEKLY_DECLARATION_SCOPE,
      scopeKey: snapshot.weekStart,
      inputHash,
      promptVersion: BUREAU_WEEKLY_DECLARATION_PROMPT_VERSION,
    });
    if (cached) {
      return {
        corps: cached.content,
        model: cached.model,
        error: null as string | null,
        insightId: cached.id as number | null,
        cached: true,
      };
    }
  }
  if (!foundryConfig()) {
    const row = await insertInsight(supabase, {
      scope: BUREAU_WEEKLY_DECLARATION_SCOPE,
      scopeKey: snapshot.weekStart,
      inputHash,
      promptVersion: BUREAU_WEEKLY_DECLARATION_PROMPT_VERSION,
      content: factual,
      model: null,
      status: "error",
      payload: { counts: snapshot.counts, phase: snapshot.month.phase },
      error: "llm_not_configured",
    }).catch(() => null);
    return {
      corps: factual,
      model: null,
      error: "llm_not_configured",
      insightId: row?.id ?? null,
      cached: false,
    };
  }
  try {
    const slim = {
      ...snapshot,
      candidates: snapshot.candidates.slice(0, 12),
    };
    const result = await foundryChatCompletion({
      job: "haiku",
      messages: [
        { role: "system", content: BUREAU_WEEKLY_DECLARATION_SYSTEM },
        {
          role: "user",
          content: bureauWeeklyDeclarationUser(
            slim.label,
            slim.weekStart,
            JSON.stringify(slim),
          ),
        },
      ],
      maxTokens: 1400,
      reasoningEffort: "low",
    });
    const content = digestLooksUseful(result.content, snapshot)
      ? result.content
      : factual;
    const row = await insertInsight(supabase, {
      scope: BUREAU_WEEKLY_DECLARATION_SCOPE,
      scopeKey: snapshot.weekStart,
      inputHash,
      promptVersion: BUREAU_WEEKLY_DECLARATION_PROMPT_VERSION,
      content,
      model: result.model,
      status: "ready",
      payload: { counts: snapshot.counts, phase: snapshot.month.phase },
      promptTokens: result.usage?.prompt_tokens ?? null,
      completionTokens: result.usage?.completion_tokens ?? null,
    });
    return {
      corps: content,
      model: result.model,
      error: content === factual ? "digest_fallback" : null,
      insightId: row.id,
      cached: false,
    };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    try {
      const row = await insertInsight(supabase, {
        scope: BUREAU_WEEKLY_DECLARATION_SCOPE,
        scopeKey: snapshot.weekStart,
        inputHash,
        promptVersion: BUREAU_WEEKLY_DECLARATION_PROMPT_VERSION,
        content: factual,
        model: null,
        status: "error",
        payload: { counts: snapshot.counts, phase: snapshot.month.phase },
        error: msg.slice(0, 500),
      });
      return {
        corps: factual,
        model: null,
        error: msg.slice(0, 300),
        insightId: row.id,
        cached: false,
      };
    } catch {
      return {
        corps: factual,
        model: null,
        error: msg.slice(0, 300),
        insightId: null,
        cached: false,
      };
    }
  }
}

async function enrichHebdoMessage(
  supabase: SupabaseClient,
  weekStart: string,
  snapshot: Awaited<ReturnType<typeof loadSnapshot>>,
  digestCorps: string,
  insightId: number | null,
  force: boolean,
) {
  const resume = digestResume(digestCorps);
  const weekEnd = shiftDateIso(weekStart, 7);
  const { data: rows } = await supabase
    .from("staff_message")
    .select("id, corps, meta, publie_at")
    .eq("channel", "bureau")
    .eq("source", "appli")
    .in("titre", ["Hebdo", "⚠️ Hebdo"])
    .gte("publie_at", `${weekStart}T00:00:00+01:00`)
    .lt("publie_at", `${weekEnd}T00:00:00+01:00`)
    .limit(1);
  const msg = rows?.[0];
  if (!msg?.id) return { messageId: null as number | null, enriched: false };

  const meta = (msg.meta ?? {}) as Record<string, unknown>;
  if (
    meta.ai_enriched === true &&
    meta.prompt_version === BUREAU_WEEKLY_DECLARATION_PROMPT_VERSION &&
    meta.as_of === snapshot.today &&
    meta.insight_id === insightId &&
    !force
  ) {
    return { messageId: msg.id as number, enriched: false };
  }

  const corps = buildHebdoCorps(snapshot, snapshot.today, resume);
  await supabase
    .from("staff_message")
    .update({
      corps,
      meta: {
        ...meta,
        kind: "weekly_declaration",
        week_start: weekStart,
        insight_id: insightId,
        ai_enriched: true,
        prompt_version: BUREAU_WEEKLY_DECLARATION_PROMPT_VERSION,
        as_of: snapshot.today,
      },
    })
    .eq("id", msg.id);
  return { messageId: msg.id as number, enriched: true };
}

Deno.serve(async (req) => {
  const url = new URL(req.url);
  const ensure = url.searchParams.get("ensure") === "1";
  const regen = url.searchParams.get("regen") === "1";
  const weekOverride = url.searchParams.get("week");
  const weekStart =
    weekOverride && /^\d{4}-\d{2}-\d{2}$/.test(weekOverride)
      ? mondayOf(weekOverride)
      : mondayOf(parisTodayIso());

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!supabaseUrl || !serviceKey) {
    return Response.json({ ok: false, error: "Missing Supabase env" }, { status: 500 });
  }
  const supabase = createClient(supabaseUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  try {
    const snapshot = await loadSnapshot(supabase, weekStart);
    const digest = await buildDigest(supabase, snapshot, regen);
    let enrich = { messageId: null as number | null, enriched: false };
    if (digest.corps) {
      try {
        enrich = await enrichHebdoMessage(
          supabase,
          weekStart,
          snapshot,
          digest.corps,
          digest.insightId,
          regen,
        );
      } catch { /* ignore */ }
    }
    return Response.json({
      ok: true,
      weekStart,
      aiModel: digest.model,
      aiError: digest.error,
      insightId: digest.insightId,
      cached: digest.cached && !regen && ensure,
      corpsLength: digest.corps.length,
      counts: snapshot.counts,
      phase: snapshot.month.phase,
      messageId: enrich.messageId,
      messageEnriched: enrich.enriched,
    });
  } catch (e) {
    return Response.json(
      {
        ok: false,
        weekStart,
        error: e instanceof Error ? e.message : String(e),
      },
      { status: 500 },
    );
  }
});
