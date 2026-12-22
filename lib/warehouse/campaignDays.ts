import { warehouse, selectAll } from "./read";
import { resolveScope } from "./accounts";
import { mskDay } from "@/lib/day";
import type { Profile } from "@/lib/auth/types";

// Кампании по дням из склада — общая для автопаузы (окна «за N дней») и get_campaigns (просьба Артёма 28.11, п. 6).
// Цифры — как кампания в Live Manager (loadReportTree): спенд — wh_ad_days по campaign_id (день + объявление от двух
// ключей считается один раз), подписки, диалоги, депы и доход — Torro по имени кампании (wh_crm_campaign_periods,
// только дневные периоды; доход и депы — dep + redep, как toCrm). Видимость — resolveScope: баеру и джуну (me — место)
// только свои кабинеты, владельцу и тимлиду — все. День — по Москве, YYYY-MM-DD.

export interface CampaignDay { date: string; spend: number; subs: number; dialogs: number; deps: number; revenue: number }
export interface CampaignDays {
  id: string;
  name: string;
  accountId: string | null;
  status: string | null;            // как поставили (ACTIVE / PAUSED / …)
  effectiveStatus: string | null;   // что на деле
  statusAsOf: string | null;        // когда склад последний раз читал статус (wh_entities.seen_at), ISO
  accountStatus: string | null;     // статус кабинета (wh_cabinet_states): забаненный — DISABLED и т. п.
  created: string | null;           // день создания в Meta по Москве
  createdAt: string | null;         // момент создания, ISO
  firstSpend: string | null;        // первый день спенда за всё время
  topAd: string | null;             // объявление с наибольшим спендом за период — по нему код текста tN
  days: CampaignDay[];              // по возрастанию, только дни с цифрами
}

const num = (v: unknown) => { const n = typeof v === "number" ? v : parseFloat(String(v ?? "0")); return Number.isFinite(n) ? n : 0; };
const chunks = <T>(a: T[], n: number) => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, i * n + n));

// У каких кампаний хоть раз были показы или расход — по всей истории склада.
export async function everRan(campaignIds: string[]): Promise<Set<string>> {
  const db = warehouse();
  const rows = await Promise.all(chunks(campaignIds, 300).map((part) => selectAll<{ campaign_id: string }>((from, to) => db.from("wh_campaign_days")
    .select("campaign_id").in("campaign_id", part).or("impressions.gt.0,spend.gt.0").order("campaign_id").order("date").order("user_id").range(from, to))));
  return new Set(rows.flat().map((r) => r.campaign_id));
}

export async function loadCampaignDays(me: Profile, campaignIds: string[], since: string, until: string): Promise<CampaignDays[]> {
  const ids = [...new Set(campaignIds.filter(Boolean))];
  if (!ids.length) return [];
  const db = warehouse();
  const { userIds, accountIds } = await resolveScope(db, me);
  const allowed = accountIds === null ? null : new Set(accountIds);

  type Ent = { entity_id: string; name: string | null; account_id: string | null; status: string | null; effective_status: string | null; seen_at: string | null; created_time: string | null };
  const ents: Ent[] = [];
  for (const part of chunks(ids, 300)) {
    const { data, error } = await db.from("wh_entities").select("entity_id, name, account_id, status, effective_status, seen_at, created_time")
      .eq("level", "campaign").in("entity_id", part);
    if (error) throw new Error(error.message);
    ents.push(...((data ?? []) as Ent[]).filter((e) => !allowed || (e.account_id && allowed.has(e.account_id))));
  }
  if (!ents.length) return [];
  const seen = ents.map((e) => e.entity_id);
  const accounts = [...new Set(ents.map((e) => e.account_id).filter(Boolean))] as string[];

  type AdDay = { date: string; ad_id: string; ad_name: string; campaign_id: string; spend: number | string };
  type Crm = { period_start: string; period_end: string; campaign_name: string; subscribers: number | null; dialogs: number | null;
    dep_count: number | null; redep_count: number | null; dep_sum: number | string | null; redep_sum: number | string | null };
  const names = [...new Set(ents.flatMap((e) => (e.name ? [e.name, e.name.trim()] : [])))];
  const [adDays, crm, first, cabs] = await Promise.all([
    Promise.all(chunks(seen, 150).map((part) => selectAll<AdDay>((from, to) => db.from("wh_ad_days").select("date, ad_id, ad_name, campaign_id, spend")
      .in("campaign_id", part).gte("date", since).lte("date", until).order("date").order("ad_id").range(from, to)))).then((x) => x.flat()),
    userIds.length && names.length
      ? Promise.all(chunks(names, 100).map((part) => selectAll<Crm>((from, to) => db.from("wh_crm_campaign_periods")
        .select("period_start, period_end, campaign_name, subscribers, dialogs, dep_count, redep_count, dep_sum, redep_sum")
        .in("user_id", userIds).in("campaign_name", part).gte("period_start", since).lte("period_start", until)
        .order("period_start").order("campaign_name").range(from, to)))).then((x) => x.flat())
      : Promise.resolve([] as Crm[]),
    // Первый день спенда за всё время — по дневным строкам кампаний (строка на кампанию и день, их мало).
    Promise.all(chunks(seen, 150).map((part) => selectAll<{ campaign_id: string; date: string }>((from, to) => db.from("wh_campaign_days")
      .select("campaign_id, date").in("campaign_id", part).gt("spend", 0).order("date").range(from, to)))).then((x) => x.flat()),
    accounts.length ? db.from("wh_cabinet_states").select("account_id, status").in("account_id", accounts).then((r) => r.data ?? []) : Promise.resolve([]),
  ]);

  const byDay = new Map<string, Map<string, CampaignDay>>();
  const day = (id: string, date: string) => {
    const m = byDay.get(id) ?? new Map<string, CampaignDay>();
    byDay.set(id, m);
    const d = m.get(date) ?? { date, spend: 0, subs: 0, dialogs: 0, deps: 0, revenue: 0 };
    m.set(date, d);
    return d;
  };
  const adSpend = new Map<string, Map<string, number>>();
  const once = new Set<string>();
  for (const r of adDays) {
    if (once.has(`${r.date}|${r.ad_id}`)) continue;
    once.add(`${r.date}|${r.ad_id}`);
    day(r.campaign_id, r.date).spend += num(r.spend);
    const ads = adSpend.get(r.campaign_id) ?? new Map<string, number>();
    ads.set(r.ad_name, (ads.get(r.ad_name) ?? 0) + num(r.spend));
    adSpend.set(r.campaign_id, ads);
  }
  const idByName = new Map(ents.filter((e) => e.name).map((e) => [e.name!.trim(), e.entity_id]));
  for (const r of crm) {
    if (r.period_start !== r.period_end) continue;
    const id = idByName.get(r.campaign_name.trim());
    if (!id) continue;
    const d = day(id, r.period_start);
    d.subs += num(r.subscribers);
    d.dialogs += num(r.dialogs);
    d.deps += num(r.dep_count) + num(r.redep_count);
    d.revenue += num(r.dep_sum) + num(r.redep_sum);
  }
  const firstOf = new Map<string, string>();
  for (const r of first) if (!firstOf.has(r.campaign_id)) firstOf.set(r.campaign_id, r.date);
  const cabOf = new Map((cabs as { account_id: string; status: string }[]).map((c) => [c.account_id, c.status]));

  return ents.map((e) => ({
    id: e.entity_id, name: e.name ?? e.entity_id, accountId: e.account_id,
    status: e.status, effectiveStatus: e.effective_status, statusAsOf: e.seen_at,
    accountStatus: e.account_id ? cabOf.get(e.account_id) ?? null : null,
    created: e.created_time ? mskDay(new Date(e.created_time)) : null, createdAt: e.created_time,
    firstSpend: firstOf.get(e.entity_id) ?? null,
    topAd: [...(adSpend.get(e.entity_id) ?? new Map<string, number>()).entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null,
    days: [...(byDay.get(e.entity_id) ?? new Map<string, CampaignDay>()).values()].sort((a, b) => a.date.localeCompare(b.date)),
  }));
}
